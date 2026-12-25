import { serializeBridgeError } from '@kano-agent-bridge/protocol'
import { createCanvasCommandDispatcher } from './graph-ops.js'
import { captureCanvasScreenshot } from './screenshot.js'
import {
  collectOpenWorkflowTabs,
  createSerialTaskQueue,
  resolveStableCanvasId,
  switchToWorkflowTab,
  type ComfyWorkflowTabLike
} from './workflow-tabs.js'
import type { ComfyAppAdapter, LiteGraphGraph, LiteGraphNode, ViewportState } from './types.js'

interface ComfyGlobalApp {
  graph: LiteGraphGraph
  canvas?: {
    canvas?: HTMLCanvasElement
    ds?: { scale: number; offset: [number, number] }
    setDirty?: (fg?: boolean, bg?: boolean) => void
    centerOnNode?: (node: LiteGraphNode) => void
    openSubgraph?: (subgraph: unknown, node?: LiteGraphNode) => void
    closeSubgraph?: () => void
  }
  registerExtension?: (ext: { name: string; setup?: () => void | Promise<void> }) => void
  queuePrompt?: (number?: number, batchCount?: number) => Promise<unknown>
  loadGraphData?: (data: unknown) => Promise<void>
  extensionManager?: {
    workflow?: {
      activeWorkflow?: ComfyWorkflowTabLike
      openWorkflows?: ComfyWorkflowTabLike[]
      isActive?: (wf: ComfyWorkflowTabLike) => boolean
      workflows?: Array<{ filename?: string; path?: string }>
      openWorkflow?: (wf: unknown) => Promise<void>
      saveWorkflow?: (wf?: unknown) => Promise<void>
      createBlankWorkflow?: () => Promise<void>
    }
    command?: {
      execute?: (commandId: string) => Promise<unknown> | unknown
    }
  }
}

interface ComfyGlobalApi {
  interrupt?: () => Promise<void>
  addEventListener?: (event: string, cb: (ev: { detail?: unknown }) => void) => void
  fetchApi?: (path: string, init?: RequestInit) => Promise<Response>
}

interface BridgeConfigResponse {
  configured?: boolean
  bridgeUrl?: string
  canvasToken?: string
  version?: string
}

declare global {
  interface Window {
    LiteGraph?: { createNode?: (type: string) => LiteGraphNode | null }
    comfyAPI?: { app?: { app?: ComfyGlobalApp }; api?: { api?: ComfyGlobalApi } }
    app?: ComfyGlobalApp
  }
}

async function resolveComfyGlobals(): Promise<{ app: ComfyGlobalApp | null; api: ComfyGlobalApi | null }> {
  let app: ComfyGlobalApp | null = window.comfyAPI?.app?.app ?? window.app ?? null
  let api: ComfyGlobalApi | null = window.comfyAPI?.api?.api ?? null

  if (!app) {
    try {
      const appSpec = '../../scripts/app.js'
      const mod = (await import(/* @vite-ignore */ appSpec)) as { app?: ComfyGlobalApp }
      app = mod.app ?? null
    } catch {
      // Fallback already attempted
    }
  }
  if (!api) {
    try {
      const apiSpec = '../../scripts/api.js'
      const mod = (await import(/* @vite-ignore */ apiSpec)) as { api?: ComfyGlobalApi }
      api = mod.api ?? null
    } catch {
      // Optional
    }
  }
  return { app, api }
}

function buildComfyAdapter(app: ComfyGlobalApp, api: ComfyGlobalApi | null): {
  adapter: ComfyAppAdapter
  setLastError: (err: Record<string, unknown> | null) => void
} {
  let lastError: Record<string, unknown> | null = null

  const adapter: ComfyAppAdapter = {
    getGraph: () => app.graph,
    getWorkflowName: () =>
      app.extensionManager?.workflow?.activeWorkflow?.filename ||
      app.extensionManager?.workflow?.activeWorkflow?.path ||
      document.title ||
      'Untitled Workflow',
    getLastError: () => lastError,
    createNode: (classType: string) => window.LiteGraph?.createNode?.(classType) ?? null,
    queuePrompt: async (batchCount = 1) => {
      lastError = null
      if (typeof app.queuePrompt !== 'function') {
        throw new Error('ComfyUI app.queuePrompt is unavailable')
      }
      // Capture prompt_id even when ComfyUI's frontend app.queuePrompt() returns boolean/void
      let capturedPromptId: string | undefined
      const captureHandler = (ev: { detail?: unknown }) => {
        const d = ev.detail as { prompt_id?: string } | undefined
        if (d?.prompt_id) capturedPromptId = d.prompt_id
      }
      api?.addEventListener?.('promptQueued', captureHandler)
      api?.addEventListener?.('execution_start', captureHandler)
      const res = (await app.queuePrompt(0, batchCount)) as { prompt_id?: string; error?: unknown } | boolean | undefined
      if (typeof res === 'object' && res !== null && res.prompt_id) {
        capturedPromptId = res.prompt_id
      }
      if (!capturedPromptId) {
        // Fallback: inspect /queue for the most recently queued prompt_id
        try {
          const qResp = await fetch('/queue', { cache: 'no-store' })
          if (qResp.ok) {
            const qJson = (await qResp.json()) as { queue_running?: unknown[][]; queue_pending?: unknown[][] }
            const latest =
              qJson.queue_pending?.[qJson.queue_pending.length - 1] ??
              qJson.queue_running?.[qJson.queue_running.length - 1]
            if (Array.isArray(latest) && typeof latest[1] === 'string') {
              capturedPromptId = latest[1]
            }
          }
        } catch {
          // ignore
        }
      }
      return {
        promptId: capturedPromptId,
        error: typeof res === 'object' && res !== null ? res.error : undefined
      }
    },
    interrupt: async () => {
      if (api?.interrupt) {
        await api.interrupt()
      } else {
        await fetch('/interrupt', { method: 'POST' })
      }
      return { interrupted: true }
    },
    loadGraphData: async (data: unknown) => {
      if (typeof app.loadGraphData !== 'function') {
        throw new Error('ComfyUI app.loadGraphData is unavailable')
      }
      await app.loadGraphData(data)
    },
    listWorkflows: async () => {
      const wfApi = app.extensionManager?.workflow
      if (Array.isArray(wfApi?.workflows)) {
        return wfApi.workflows.map((w) => w.path || w.filename || '').filter(Boolean)
      }
      const resp = await fetch('/api/userdata?dir=workflows')
      if (!resp.ok) return []
      const data = await resp.json()
      return Array.isArray(data) ? data.map(String) : []
    },
    openWorkflow: async (name: string) => {
      const wfApi = app.extensionManager?.workflow
      const existing = wfApi?.workflows?.find((w) => w.path === name || w.filename === name)
      if (existing && wfApi?.openWorkflow) {
        await wfApi.openWorkflow(existing)
        return
      }
      const resp = await fetch(`/api/userdata/${encodeURIComponent(`workflows/${name}`)}`)
      if (!resp.ok) throw new Error(`Workflow "${name}" could not be loaded (HTTP ${resp.status})`)
      const json = await resp.json()
      await app.loadGraphData?.(json)
    },
    saveWorkflow: async (name?: string) => {
      const wfApi = app.extensionManager?.workflow
      if (!name && wfApi?.saveWorkflow && wfApi.activeWorkflow) {
        await wfApi.saveWorkflow(wfApi.activeWorkflow)
        return { saved: true, name: adapter.getWorkflowName() }
      }
      const targetName = name || adapter.getWorkflowName()
      const fileName = targetName.endsWith('.json') ? targetName : `${targetName}.json`
      const payload = JSON.stringify(app.graph.serialize?.() ?? {}, null, 2)
      const resp = await fetch(`/api/userdata/${encodeURIComponent(`workflows/${fileName}`)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: payload
      })
      if (!resp.ok) throw new Error(`Failed to save workflow "${fileName}" (HTTP ${resp.status})`)
      return { saved: true, name: fileName }
    },
    newWorkflow: async () => {
      if (app.extensionManager?.workflow?.createBlankWorkflow) {
        await app.extensionManager.workflow.createBlankWorkflow()
      } else {
        app.graph.clear?.()
      }
    },
    getViewport: (): ViewportState => ({
      scale: app.canvas?.ds?.scale ?? 1,
      offset: app.canvas?.ds?.offset ? [app.canvas.ds.offset[0], app.canvas.ds.offset[1]] : [0, 0]
    }),
    setViewport: ({ action, node, scale }) => {
      const canvas = app.canvas
      if (!canvas?.ds) return { scale: 1, offset: [0, 0] }
      if (action === 'center_node' && node) {
        if (typeof canvas.centerOnNode === 'function') {
          canvas.centerOnNode(node)
        } else if (canvas.canvas) {
          const rect = canvas.canvas.getBoundingClientRect()
          if (typeof scale === 'number') canvas.ds.scale = scale
          canvas.ds.offset[0] = (rect.width * 0.5) / canvas.ds.scale - node.pos[0] - node.size[0] / 2
          canvas.ds.offset[1] = (rect.height * 0.5) / canvas.ds.scale - node.pos[1] - node.size[1] / 2
        }
      } else if (action === 'zoom' && typeof scale === 'number') {
        canvas.ds.scale = scale
      } else if (action === 'fit') {
        const nodes = app.graph._nodes ?? []
        if (nodes.length > 0 && canvas.canvas) {
          let minX = Infinity
          let minY = Infinity
          let maxX = -Infinity
          let maxY = -Infinity
          for (const n of nodes) {
            minX = Math.min(minX, n.pos[0])
            minY = Math.min(minY, n.pos[1])
            maxX = Math.max(maxX, n.pos[0] + n.size[0])
            maxY = Math.max(maxY, n.pos[1] + n.size[1])
          }
          const rect = canvas.canvas.getBoundingClientRect()
          const bw = Math.max(1, maxX - minX)
          const bh = Math.max(1, maxY - minY)
          canvas.ds.scale = Math.max(0.1, Math.min(1.5, Math.min((rect.width * 0.85) / bw, (rect.height * 0.85) / bh)))
          canvas.ds.offset[0] = (rect.width * 0.5) / canvas.ds.scale - (minX + bw / 2)
          canvas.ds.offset[1] = (rect.height * 0.5) / canvas.ds.scale - (minY + bh / 2)
        }
      }
      canvas.setDirty?.(true, true)
      return adapter.getViewport()
    },
    captureScreenshot: async ({ node } = {}) => {
      if (node) {
        adapter.setViewport({ action: 'center_node', node })
        await new Promise((r) => setTimeout(r, 80))
      }
      const canvasEl = app.canvas?.canvas ?? (document.querySelector('canvas.litegraph') as HTMLCanvasElement | null)
      const container =
        (document.querySelector('.graph-canvas-container') as HTMLElement | null) ??
        canvasEl?.parentElement ??
        document.body
      return await captureCanvasScreenshot(container, canvasEl)
    },
    listSubgraphs: () =>
      (app.graph._nodes ?? [])
        .filter((n) => Boolean(n.subgraph))
        .map((n) => ({
          nodeId: n.id,
          title: n.title ?? n.type,
          type: n.comfyClass ?? n.type,
          innerNodeCount: n.subgraph?._nodes?.length ?? 0
        })),
    enterSubgraph: (nodeId) => {
      const node =
        app.graph.getNodeById?.(nodeId) ??
        (app.graph._nodes ?? []).find((n) => String(n.id) === String(nodeId))
      if (!node?.subgraph || !app.canvas?.openSubgraph) return false
      app.canvas.openSubgraph(node.subgraph, node)
      return true
    },
    exitSubgraph: () => {
      if (!app.canvas?.closeSubgraph) return false
      app.canvas.closeSubgraph()
      return true
    }
  }

  return {
    adapter,
    setLastError: (err) => {
      lastError = err
    }
  }
}

async function fetchBridgeConfig(): Promise<BridgeConfigResponse | null> {
  try {
    const resp = await fetch('/kano-agent-bridge/config', { cache: 'no-store' })
    if (!resp.ok) return null
    return (await resp.json()) as BridgeConfigResponse
  } catch {
    return null
  }
}

async function bootCanvasBridge(): Promise<void> {
  const { app, api } = await resolveComfyGlobals()
  if (!app?.registerExtension) return

  const canvasId = resolveStableCanvasId(typeof window !== 'undefined' ? window.sessionStorage : null)

  app.registerExtension({
    name: 'Kano.AgentCanvasBridge',
    async setup() {
      const { adapter, setLastError } = buildComfyAdapter(app, api)
      const dispatch = createCanvasCommandDispatcher(adapter)
      const runSerial = createSerialTaskQueue()

      api?.addEventListener?.('execution_error', (ev) => {
        setLastError((ev.detail as Record<string, unknown>) ?? { message: 'Execution error' })
      })

      let backoffMs = 1500
      let ws: WebSocket | null = null
      let lastSignature = ''

      const buildRegistration = () => {
        const { openWorkflows, activeWorkflowPath } = collectOpenWorkflowTabs(app)
        return {
          canvasId,
          comfyUrl: window.location.origin,
          workflowName: adapter.getWorkflowName(),
          nodeCount: (app.graph?._nodes ?? []).length,
          title: document.title,
          ...(openWorkflows.length > 0 ? { openWorkflows } : {}),
          ...(activeWorkflowPath ? { activeWorkflowPath } : {})
        }
      }

      const pushStateIfChanged = () => {
        if (!ws || ws.readyState !== 1) return
        const reg = buildRegistration()
        const sig = JSON.stringify({
          workflowName: reg.workflowName,
          nodeCount: reg.nodeCount,
          activeWorkflowPath: reg.activeWorkflowPath,
          openWorkflows: reg.openWorkflows
        })
        if (sig !== lastSignature) {
          lastSignature = sig
          try {
            ws.send(JSON.stringify({ type: 'state', registration: reg }))
          } catch {
            // ignore
          }
        }
      }

      setInterval(pushStateIfChanged, 2500)

      const connectLoop = async () => {
        const cfg = await fetchBridgeConfig()
        if (!cfg?.configured || !cfg.bridgeUrl || !cfg.canvasToken) {
          setTimeout(connectLoop, Math.min(15000, backoffMs))
          backoffMs = Math.min(15000, backoffMs * 1.5)
          return
        }

        try {
          ws = new WebSocket(cfg.bridgeUrl)
        } catch {
          setTimeout(connectLoop, Math.min(15000, backoffMs))
          backoffMs = Math.min(15000, backoffMs * 1.5)
          return
        }

        ws.addEventListener('open', () => {
          backoffMs = 1500
          const reg = buildRegistration()
          lastSignature = JSON.stringify({
            workflowName: reg.workflowName,
            nodeCount: reg.nodeCount,
            activeWorkflowPath: reg.activeWorkflowPath,
            openWorkflows: reg.openWorkflows
          })
          // First-frame authentication (no token in query URL).
          ws?.send(
            JSON.stringify({
              type: 'auth',
              canvasToken: cfg.canvasToken,
              registration: reg
            })
          )
        })

        ws.addEventListener('message', async (event) => {
          let msg: Record<string, unknown>
          try {
            msg = JSON.parse(String(event.data)) as Record<string, unknown>
          } catch {
            return
          }

          if (msg.type === 'ping') {
            ws?.send(JSON.stringify({ type: 'pong', registration: buildRegistration() }))
            return
          }

          if (msg.type === 'invoke' && typeof msg.requestId === 'string' && typeof msg.tool === 'string') {
            const requestId = msg.requestId
            const tool = msg.tool
            const params = (msg.params as Record<string, unknown>) ?? {}
            const targetWorkflowPath =
              typeof msg.workflowPath === 'string' && msg.workflowPath.trim() ? msg.workflowPath.trim() : undefined

            void runSerial(async () => {
              try {
                if (targetWorkflowPath) {
                  await switchToWorkflowTab(app, targetWorkflowPath)
                }
                const result = await dispatch(tool, params)
                ws?.send(JSON.stringify({ type: 'reply', requestId, ok: true, result }))
                pushStateIfChanged()
              } catch (err) {
                ws?.send(
                  JSON.stringify({
                    type: 'reply',
                    requestId,
                    ok: false,
                    error: serializeBridgeError(err)
                  })
                )
              }
            })
          }
        })

        ws.addEventListener('close', () => {
          ws = null
          setTimeout(connectLoop, Math.min(15000, backoffMs))
          backoffMs = Math.min(15000, backoffMs * 1.5)
        })

        ws.addEventListener('error', () => {
          ws?.close()
        })
      }

      void connectLoop()
    }
  })
}

if (typeof window !== 'undefined') {
  void bootCanvasBridge()
}
