import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  BridgeError,
  CORE_TOOL_CATALOG,
  DEFAULT_CANVAS_SELECTION,
  PROTOCOL_VERSION,
  getCoreToolDefinition,
  serializeBridgeError,
  type ActivityLogEntry,
  type CallerInfo,
  type ConnectedAgentInfo,
  type ToolDefinition
} from 'kano-agent-bridge-protocol'
import type { SecurityGuard } from './security.js'
import type { KanoHub } from './kano-hub.js'
import type { CanvasHub } from './canvas-hub.js'
import type { ComfyApiClient } from './comfy-client.js'
import type { MarketSearchClient } from './market-client.js'

const MAX_ACTIVITY_LOG = 500

export interface ToolRouterDeps {
  guard: SecurityGuard
  kanoHub: KanoHub
  canvasHub: CanvasHub
  comfyClient: ComfyApiClient
  marketClient: MarketSearchClient
  allowedUploadRoots?: string[]
}

export class ToolRouter {
  private readonly guard: SecurityGuard
  private readonly kanoHub: KanoHub
  private readonly canvasHub: CanvasHub
  private readonly comfyClient: ComfyApiClient
  private readonly marketClient: MarketSearchClient
  private readonly allowedUploadRoots: string[]
  private readonly activityLog: ActivityLogEntry[] = []
  private readonly agents = new Map<string, ConnectedAgentInfo>()

  constructor(deps: ToolRouterDeps) {
    this.guard = deps.guard
    this.kanoHub = deps.kanoHub
    this.canvasHub = deps.canvasHub
    this.comfyClient = deps.comfyClient
    this.marketClient = deps.marketClient
    this.allowedUploadRoots = deps.allowedUploadRoots ?? []
  }

  listCoreTools(): readonly ToolDefinition[] {
    return CORE_TOOL_CATALOG
  }

  getActivityLog(limit = 100): ActivityLogEntry[] {
    const safeLimit = Math.min(MAX_ACTIVITY_LOG, Math.max(1, limit))
    return this.activityLog.slice(-safeLimit)
  }

  getConnectedAgents(): ConnectedAgentInfo[] {
    return Array.from(this.agents.values())
  }

  /** Minimal unauthenticated liveness snapshot (no paths, tokens, or app info). */
  getHealthSnapshot(): { ok: true; version: string; paired: boolean } {
    return {
      ok: true,
      version: PROTOCOL_VERSION,
      paired: this.guard.isPaired()
    }
  }

  /** Authenticated rich status snapshot for /api/v1/status and kano_get_status. */
  getDetailedStatusSnapshot(): Record<string, unknown> {
    const kanoState = this.kanoHub.getState()
    return {
      version: PROTOCOL_VERSION,
      paired: this.guard.isPaired(),
      allowNoAuth: this.guard.isAllowNoAuth(),
      autoReconnect: kanoState?.autoReconnect ?? true,
      allowHeadlessWithoutKano: this.guard.isAllowHeadlessWithoutKano(),
      kanoConnected: this.kanoHub.isConnected(),
      kanoPaused: this.kanoHub.isPaused(),
      kanoVersion: kanoState?.kanoVersion ?? null,
      pluginVersion: kanoState?.pluginVersion ?? null,
      policy: kanoState?.policy ?? null,
      apps: kanoState?.apps ?? [],
      launchOverrides: kanoState?.launchOverrides ?? {},
      customToolsCount: kanoState?.customTools?.length ?? 0,
      canvasSelection: kanoState?.canvasSelection ?? DEFAULT_CANVAS_SELECTION,
      canvases: this.canvasHub.listAuthorizedCanvases(),
      connectedAgents: this.getConnectedAgents()
    }
  }

  private trackAgent(caller: CallerInfo): void {
    const key = `${caller.transport}:${caller.clientName}`
    const now = new Date().toISOString()
    const existing = this.agents.get(key)
    if (existing) {
      existing.lastSeenAt = now
      existing.callCount += 1
    } else {
      this.agents.set(key, {
        id: key,
        clientName: caller.clientName,
        transport: caller.transport,
        connectedAt: now,
        lastSeenAt: now,
        callCount: 1
      })
    }
  }

  private recordActivity(entry: ActivityLogEntry): void {
    this.activityLog.push(entry)
    if (this.activityLog.length > MAX_ACTIVITY_LOG) {
      this.activityLog.splice(0, this.activityLog.length - MAX_ACTIVITY_LOG)
    }
  }

  private resolveComfyBaseUrl(explicit?: unknown): string {
    if (typeof explicit === 'string' && explicit.trim()) {
      this.guard.assertAllowedComfyUrl(explicit.trim())
      return explicit.trim()
    }
    const canvases = this.canvasHub.listAuthorizedCanvases()
    if (canvases.length > 0 && canvases[0]?.comfyUrl) {
      this.guard.assertAllowedComfyUrl(canvases[0].comfyUrl)
      return canvases[0].comfyUrl
    }
    const apps = this.kanoHub.getState()?.apps ?? []
    const comfy = apps.find((a) => a.pluginId === 'comfyui' && a.webUrl) ?? apps.find((a) => a.webUrl)
    if (comfy?.webUrl) {
      this.guard.assertAllowedComfyUrl(comfy.webUrl)
      return comfy.webUrl
    }
    return 'http://127.0.0.1:8188'
  }

  private resolvePrimaryComfyAppPath(): string | undefined {
    const apps = this.kanoHub.getState()?.apps ?? []
    return apps.find((a) => a.pluginId === 'comfyui')?.path
  }

  async invokeTool(
    name: string,
    rawParams: Record<string, unknown> | undefined,
    caller: CallerInfo
  ): Promise<unknown> {
    const startMs = Date.now()
    const params = rawParams && typeof rawParams === 'object' ? rawParams : {}
    this.trackAgent(caller)

    const toolDef = getCoreToolDefinition(name)
    if (!toolDef) {
      throw new BridgeError('TOOL_NOT_FOUND', `Unknown tool "${name}"`)
    }

    try {
      this.guard.assertExecutionAllowed(name, params, {
        kanoConnected: this.kanoHub.isConnected(),
        kanoPaused: this.kanoHub.isPaused()
      })

      const result = await this.dispatchTool(name, params, caller)
      this.recordActivity({
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        caller,
        tool: name,
        summary: this.summarizeParams(name, params),
        ok: true,
        durationMs: Date.now() - startMs
      })
      return result
    } catch (err) {
      const serialized = serializeBridgeError(err)
      this.recordActivity({
        id: crypto.randomUUID(),
        timestamp: new Date().toISOString(),
        caller,
        tool: name,
        summary: this.summarizeParams(name, params),
        ok: false,
        durationMs: Date.now() - startMs,
        errorCode: serialized.code,
        errorMessage: serialized.message
      })
      throw err
    }
  }

  private summarizeParams(tool: string, params: Record<string, unknown>): string {
    const action = typeof params.action === 'string' ? `:${params.action}` : ''
    const keys = Object.keys(params).filter((k) => k !== 'workflow_json' && k !== 'workflow')
    return keys.length > 0 ? `${tool}${action} (${keys.slice(0, 4).join(', ')})` : `${tool}${action}`
  }

  private async dispatchTool(
    name: string,
    params: Record<string, unknown>,
    caller: CallerInfo
  ): Promise<unknown> {
    // 1. Unified status (works even if Kano or Canvas is disconnected)
    if (name === 'kano_get_status') {
      const base = this.getDetailedStatusSnapshot()
      if (this.kanoHub.isConnected()) {
        try {
          const hw = await this.kanoHub.invoke('kano_get_hardware', {}, caller, 5000)
          return { ...base, hardware: hw }
        } catch {
          return base
        }
      }
      return base
    }

    // 2. Market searches (handled directly by Bridge daemon; optional open_market_ui via Kano)
    if (name === 'kano_search_models') {
      const query = typeof params.query === 'string' ? params.query : ''
      if (!query.trim()) throw new BridgeError('VALIDATION_ERROR', 'query is required')
      const res = await this.marketClient.searchModels({
        query,
        source: (params.source as 'huggingface' | 'civitai' | 'all' | undefined) ?? 'all',
        modelType: typeof params.model_type === 'string' ? params.model_type : undefined,
        limit: typeof params.limit === 'number' ? params.limit : 10
      })
      if (params.open_market_ui && this.kanoHub.isConnected()) {
        await this.kanoHub
          .invoke('kano_open_model_market', { query, model_type: params.model_type }, caller, 10000)
          .catch(() => {})
      }
      return res
    }

    if (name === 'kano_extensions' && params.action === 'search_market') {
      const query = typeof params.query === 'string' ? params.query : ''
      return await this.marketClient.searchCustomNodes({
        query,
        limit: typeof params.limit === 'number' ? params.limit : 15
      })
    }

    // 3. Kano plugin delegated tools
    if (name.startsWith('kano_') || name === 'bridge_custom_tools') {
      const timeoutMs =
        name === 'kano_control_app' || (name === 'kano_extensions' && params.action === 'install')
          ? 180000
          : 90000
      return await this.kanoHub.invoke(name, params, caller, timeoutMs)
    }

    // 4. Canvas live WebUI tools
    if (name.startsWith('canvas_')) {
      const canvasId = typeof params.canvas_id === 'string' ? params.canvas_id : undefined
      const comfyUrl = typeof params.comfy_url === 'string' ? params.comfy_url : undefined

      if (name === 'canvas_status') {
        const canvases = this.canvasHub.listAuthorizedCanvases()
        const selectionMode =
          this.kanoHub.getState()?.canvasSelection?.mode ?? DEFAULT_CANVAS_SELECTION.mode
        if (canvases.length === 0) {
          return { connected: false, selectionMode, canvases: [] }
        }
        if (canvasId || canvases.length === 1) {
          const detail = await this.canvasHub.invoke('canvas_status', {}, { canvasId, comfyUrl }, 15000)
          return { connected: true, selectionMode, canvases, active: detail }
        }
        return { connected: true, selectionMode, canvases }
      }

      // High-impact destructive clear must be confirmed by Kano plugin before reaching canvas,
      // then re-checked against pause/disconnect immediately before dispatch (anti-TOCTOU).
      if (name === 'canvas_workflow' && params.action === 'clear' && this.kanoHub.isConnected()) {
        await this.kanoHub.invoke(
          'kano_confirm_external_action',
          { tool: 'canvas_workflow', params, summary: '清空当前 ComfyUI 活画布所有节点' },
          caller,
          65000
        )
        this.guard.assertExecutionAllowed(name, params, {
          kanoConnected: this.kanoHub.isConnected(),
          kanoPaused: this.kanoHub.isPaused()
        })
      }

      if (name === 'canvas_interrupt') {
        if (this.canvasHub.listAuthorizedCanvases().length > 0) {
          return await this.canvasHub.invoke('canvas_interrupt', {}, { canvasId, comfyUrl }, 15000)
        }
        return await this.comfyClient.interrupt(this.resolveComfyBaseUrl(comfyUrl))
      }

      if (name === 'canvas_screenshot') {
        const rawShot = (await this.canvasHub.invoke('canvas_screenshot', params, { canvasId, comfyUrl }, 20000)) as {
          dataUrl: string
          width: number
          height: number
          mode: string
        }
        const match = /^data:image\/png;base64,(.+)$/.exec(rawShot.dataUrl || '')
        if (!match?.[1]) {
          throw new BridgeError('EXECUTION_ERROR', 'Canvas returned invalid PNG screenshot payload')
        }
        const shotDir = path.join(os.tmpdir(), 'kano-agent-bridge-screenshots')
        fs.mkdirSync(shotDir, { recursive: true })
        const filePath = path.join(shotDir, `canvas-${Date.now()}-${crypto.randomUUID().slice(0, 6)}.png`)
        fs.writeFileSync(filePath, Buffer.from(match[1], 'base64'))
        return {
          path: filePath,
          width: rawShot.width,
          height: rawShot.height,
          mode: rawShot.mode,
          ...(params.include_base64 ? { base64: match[1] } : {})
        }
      }

      if (name === 'canvas_run') {
        const resolved = this.canvasHub.resolveTargetSession({ canvasId, comfyUrl })
        const targetComfyUrl = resolved.target.comfyUrl
        const queued = (await this.canvasHub.invoke('canvas_run', params, { canvasId: resolved.target.targetId }, 30000)) as {
          promptId?: string
          error?: unknown
        }
        const shouldWait = params.wait !== false
        if (shouldWait && queued?.promptId) {
          const baseUrl = this.resolveComfyBaseUrl(comfyUrl ?? targetComfyUrl)
          const timeoutMs = typeof params.timeout_ms === 'number' && Number.isFinite(params.timeout_ms) ? params.timeout_ms : 300000
          const done = await this.comfyClient.waitForPromptCompletion(baseUrl, queued.promptId, timeoutMs)
          return { promptId: queued.promptId, ...done }
        }
        return queued
      }

      return await this.canvasHub.invoke(name, params, { canvasId, comfyUrl }, 30000)
    }

    // 5. ComfyUI headless API tools
    const baseUrl = this.resolveComfyBaseUrl(params.comfy_url)
    switch (name) {
      case 'comfy_node_info':
        return await this.comfyClient.getNodeInfo(baseUrl, {
          classNames: Array.isArray(params.class_names) ? params.class_names.map(String) : undefined,
          search: typeof params.search === 'string' ? params.search : undefined,
          limit: typeof params.limit === 'number' ? params.limit : undefined
        })
      case 'comfy_upload_image': {
        const comfyAppPath = this.resolvePrimaryComfyAppPath()
        const roots = [
          ...(comfyAppPath ? [comfyAppPath] : []),
          path.join(os.tmpdir(), 'kano-agent-bridge-screenshots'),
          ...this.allowedUploadRoots
        ]
        return await this.comfyClient.uploadImage(baseUrl, String(params.file_path ?? ''), {
          subfolder: typeof params.subfolder === 'string' ? params.subfolder : undefined,
          overwrite: typeof params.overwrite === 'boolean' ? params.overwrite : undefined,
          imageType: params.image_type === 'temp' ? 'temp' : 'input',
          allowedRoots: roots
        })
      }
      case 'comfy_queue_status':
        return await this.comfyClient.getQueueStatus(baseUrl)
      case 'comfy_get_history':
        return await this.comfyClient.getHistory(
          baseUrl,
          typeof params.prompt_id === 'string' ? params.prompt_id : undefined,
          typeof params.limit === 'number' ? params.limit : 10
        )
      case 'comfy_run_api_workflow':
        if (!params.workflow || typeof params.workflow !== 'object') {
          throw new BridgeError('VALIDATION_ERROR', 'workflow object is required')
        }
        return await this.comfyClient.runApiWorkflow(
          baseUrl,
          params.workflow as Record<string, unknown>,
          params.wait !== false,
          typeof params.timeout_ms === 'number' ? params.timeout_ms : 300000
        )
      case 'comfy_get_output':
        return this.comfyClient.resolveOutput(
          baseUrl,
          this.resolvePrimaryComfyAppPath(),
          String(params.filename ?? ''),
          typeof params.subfolder === 'string' ? params.subfolder : '',
          (params.output_type as 'output' | 'temp' | 'input' | undefined) ?? 'output'
        )
      default:
        throw new BridgeError('TOOL_NOT_FOUND', `Unhandled tool "${name}"`)
    }
  }
}
