import type { PluginApi } from '@syncshio/kano-plugin-sdk'
import {
  expandSelectableCanvases,
  serializeBridgeError,
  type ActivityLogEntry,
  type CanvasRegistration,
  type ConnectedAgentInfo,
  type InvokeRequest,
  type KanoStateSnapshot,
  type SelectableCanvasInfo
} from 'kano-agent-bridge-protocol'
import type { BridgeStore } from '../state/bridge-store.js'
import { collectKanoAppsWithPaths, executeKanoTool } from './kano-executors.js'
import { syncCanvasBridgeConfig } from './canvas-installer.js'

export interface RotateTokensResult {
  revokedOnDaemon: boolean
  syncedCanvases: number
  warning?: string
}

export interface KanoBridgeClientHandle {
  stop(): void
  reconnectNow(): void
  pushStateNow(): Promise<void>
  probeHealth(): Promise<{ ok: boolean; paired?: boolean }>
  rotateTokensAndSync(): Promise<RotateTokensResult>
}

export function startKanoBridgeClient(api: PluginApi, store: BridgeStore): KanoBridgeClientHandle {
  let stopped = false
  let rotating = false
  let currentAbort: AbortController | null = null
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null
  let stateTimer: ReturnType<typeof setInterval> | null = null
  let backoffMs = 1000

  function baseUrl(): string {
    return `http://127.0.0.1:${store.state.port}`
  }

  function wsUrl(): string {
    return `ws://127.0.0.1:${store.state.port}/bridge/kano`
  }

  function authHeaders(token = store.state.masterToken): Record<string, string> {
    return { Authorization: `Bearer ${token}` }
  }

  async function buildStateSnapshot(): Promise<KanoStateSnapshot> {
    return {
      kanoVersion: api.meta.getKanoVersion(),
      pluginVersion: api.meta.getPluginVersion(),
      paused: store.state.paused,
      allowNoAuth: store.state.allowNoAuth,
      autoReconnect: store.state.autoReconnect,
      policy: { ...store.state.policy },
      apps: await collectKanoAppsWithPaths(api),
      launchOverrides: { ...store.state.launchOverrides },
      customTools: store.listCustomTools(),
      canvasSelection: {
        mode: store.state.canvasSelection.mode,
        allowedTargetIds: [...store.state.canvasSelection.allowedTargetIds]
      },
      updatedAt: new Date().toISOString()
    }
  }

  async function pushStateNow(): Promise<void> {
    if (stopped || rotating || !store.state.masterToken) return
    try {
      const resp = await api.http.postJson(`${baseUrl()}/bridge/kano/state`, await buildStateSnapshot(), {
        headers: authHeaders(),
        timeout: 5
      })
      if (resp.status_code >= 200 && resp.status_code < 300 && resp.body) {
        const data = JSON.parse(resp.body) as {
          canvases?: CanvasRegistration[]
          selectableCanvases?: SelectableCanvasInfo[]
          connectedAgents?: ConnectedAgentInfo[]
          recentActivity?: ActivityLogEntry[]
        }
        if (Array.isArray(data.canvases)) store.state.canvases = data.canvases
        if (Array.isArray(data.selectableCanvases)) {
          store.reconcileSelectableCanvases(data.selectableCanvases)
        } else if (Array.isArray(data.canvases)) {
          store.reconcileSelectableCanvases(
            expandSelectableCanvases(data.canvases, store.state.canvasSelection)
          )
        }
        if (Array.isArray(data.connectedAgents)) store.state.connectedAgents = data.connectedAgents
        if (Array.isArray(data.recentActivity) && data.recentActivity.length > 0) {
          store.state.activityLog = data.recentActivity
        }
      }
    } catch {
      // Non-fatal; reconnect loop handles offline daemon
    }
  }

  async function handleIncomingCommand(rawText: string): Promise<void> {
    let msg: InvokeRequest
    try {
      msg = JSON.parse(rawText) as InvokeRequest
    } catch {
      return
    }
    if (msg.type !== 'invoke' || !msg.requestId || !msg.tool) return

    const started = Date.now()
    store.state.workingCount += 1
    try {
      const result = await executeKanoTool(api, store, msg.tool, msg.params ?? {}, msg.caller)
      store.recordActivity({
        id: msg.requestId,
        timestamp: new Date().toISOString(),
        caller: msg.caller,
        tool: msg.tool,
        summary: msg.tool,
        ok: true,
        durationMs: Date.now() - started
      })
      await api.http.postJson(
        `${baseUrl()}/bridge/kano/reply`,
        { type: 'reply', requestId: msg.requestId, ok: true, result },
        { headers: authHeaders(), timeout: 10 }
      )
    } catch (err) {
      const serialized = serializeBridgeError(err)
      store.recordActivity({
        id: msg.requestId,
        timestamp: new Date().toISOString(),
        caller: msg.caller,
        tool: msg.tool,
        summary: msg.tool,
        ok: false,
        durationMs: Date.now() - started,
        errorCode: serialized.code,
        errorMessage: serialized.message
      })
      await api.http
        .postJson(
          `${baseUrl()}/bridge/kano/reply`,
          { type: 'reply', requestId: msg.requestId, ok: false, error: serialized },
          { headers: authHeaders(), timeout: 10 }
        )
        .catch(() => {})
    } finally {
      store.state.workingCount = Math.max(0, store.state.workingCount - 1)
    }
  }

  function scheduleReconnect(): void {
    if (stopped || reconnectTimer || !store.state.autoReconnect) return
    const wait = backoffMs
    backoffMs = Math.min(15000, Math.round(backoffMs * 1.6))
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null
      if (!stopped && store.state.autoReconnect) {
        void connectLoop()
      }
    }, wait)
  }

  async function connectLoop(): Promise<void> {
    if (stopped || !store.state.masterToken) return
    currentAbort?.abort()
    const abort = new AbortController()
    currentAbort = abort

    try {
      await api.http.websocket(
        {
          url: wsUrl(),
          headers: authHeaders(),
          timeout: 10
        },
        {
          onOpen: () => {
            backoffMs = 1000
            store.state.bridgeConnected = true
            store.state.lastError = null
            void pushStateNow()
          },
          onText: (data) => {
            void handleIncomingCommand(data)
          },
          onClose: () => {
            store.state.bridgeConnected = false
          },
          onError: (err) => {
            store.state.bridgeConnected = false
            store.state.lastError = err.message
          }
        },
        abort.signal
      )
    } catch (err) {
      store.state.bridgeConnected = false
      if (!abort.signal.aborted) {
        store.state.lastError = err instanceof Error ? err.message : String(err)
      }
    }

    store.state.bridgeConnected = false
    if (!stopped && !abort.signal.aborted) {
      scheduleReconnect()
    }
  }

  async function probeHealth(): Promise<{ ok: boolean; paired?: boolean }> {
    try {
      const resp = await api.http.get(`${baseUrl()}/api/v1/health`, { timeout: 3 })
      if (resp.status_code >= 200 && resp.status_code < 300) {
        const parsed = JSON.parse(resp.body) as { ok?: boolean; paired?: boolean }
        return { ok: Boolean(parsed.ok), paired: parsed.paired }
      }
      return { ok: false }
    } catch {
      return { ok: false }
    }
  }

  async function rotateTokensAndSync(): Promise<RotateTokensResult> {
    rotating = true
    const wasConnected = store.state.bridgeConnected
    try {
      const { oldMasterToken, masterToken, canvasToken } = await store.rotateTokens()
      let revokedOnDaemon = false
      let warning: string | undefined

      try {
        const resp = await api.http.postJson(
          `${baseUrl()}/bridge/kano/rotate-tokens`,
          { masterToken, canvasToken },
          { headers: authHeaders(oldMasterToken), timeout: 5 }
        )
        if (resp.status_code >= 200 && resp.status_code < 300) {
          revokedOnDaemon = true
        } else {
          warning = `本地桥接服务返回 HTTP ${resp.status_code}，旧 Token 可能仍被当前运行中的守护进程接受，请重启本地桥接服务以立即作废旧 Token。`
        }
      } catch (err) {
        if (wasConnected) {
          warning = `通知本地桥接服务作废旧 Token 失败（${err instanceof Error ? err.message : String(err)}），请重启本地桥接服务以立即生效。`
        }
      }

      const syncedCanvases = await syncCanvasBridgeConfig(api, store)
      reconnectNow()
      return { revokedOnDaemon, syncedCanvases, ...(warning ? { warning } : {}) }
    } finally {
      rotating = false
    }
  }

  function reconnectNow(): void {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    backoffMs = 1000
    currentAbort?.abort()
    if (!stopped) {
      void connectLoop()
    }
  }

  function stop(): void {
    stopped = true
    if (reconnectTimer) {
      clearTimeout(reconnectTimer)
      reconnectTimer = null
    }
    if (stateTimer) {
      clearInterval(stateTimer)
      stateTimer = null
    }
    currentAbort?.abort()
    currentAbort = null
    store.state.bridgeConnected = false
  }

  stateTimer = setInterval(() => {
    if (store.state.bridgeConnected) {
      void pushStateNow()
    }
  }, 5000)

  api.onDispose(() => stop())
  void connectLoop()

  return {
    stop,
    reconnectNow,
    pushStateNow,
    probeHealth,
    rotateTokensAndSync
  }
}
