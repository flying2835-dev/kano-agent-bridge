import crypto from 'node:crypto'
import type { WebSocket } from 'ws'
import {
  BridgeError,
  type CanvasRegistration,
  type SerializedBridgeError
} from '@kano-agent-bridge/protocol'

interface CanvasSession {
  ws: WebSocket
  registration: CanvasRegistration
  lastHeartbeatMs: number
  pending: Map<
    string,
    {
      resolve: (value: unknown) => void
      reject: (err: unknown) => void
      timer: NodeJS.Timeout
    }
  >
}

export interface CanvasHubOptions {
  verifyCanvasToken: (token: string) => boolean
  authTimeoutMs?: number
  heartbeatIntervalMs?: number
  heartbeatTtlMs?: number
}

export class CanvasHub {
  private sessions = new Map<string, CanvasSession>()
  private verifyCanvasToken: (token: string) => boolean
  private authTimeoutMs: number
  private heartbeatTtlMs: number
  private heartbeatTimer: NodeJS.Timeout

  constructor(options: CanvasHubOptions) {
    this.verifyCanvasToken = options.verifyCanvasToken
    this.authTimeoutMs = options.authTimeoutMs ?? 5000
    this.heartbeatTtlMs = options.heartbeatTtlMs ?? 65000
    const interval = options.heartbeatIntervalMs ?? 30000

    this.heartbeatTimer = setInterval(() => this.sweepAndPing(), interval)
    this.heartbeatTimer.unref?.()
  }

  dispose(): void {
    clearInterval(this.heartbeatTimer)
    this.disconnectAll('Bridge shutting down')
  }

  listCanvases(): CanvasRegistration[] {
    return Array.from(this.sessions.values()).map((s) => ({ ...s.registration }))
  }

  attachSocket(ws: WebSocket): void {
    let authenticatedId: string | null = null

    const authTimer = setTimeout(() => {
      if (!authenticatedId) {
        try {
          ws.close(4001, 'Canvas auth timeout')
        } catch {
          // ignore
        }
      }
    }, this.authTimeoutMs)

    ws.on('message', (raw) => {
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(raw.toString('utf-8')) as Record<string, unknown>
      } catch {
        if (!authenticatedId) ws.close(4002, 'Invalid JSON')
        return
      }

      if (!authenticatedId) {
        clearTimeout(authTimer)
        if (msg.type !== 'auth' || typeof msg.canvasToken !== 'string') {
          ws.close(4001, 'First frame must be auth')
          return
        }
        if (!this.verifyCanvasToken(msg.canvasToken)) {
          ws.close(4003, 'Invalid canvas token')
          return
        }
        const reg = (msg.registration ?? {}) as Partial<CanvasRegistration>
        const canvasId =
          typeof reg.canvasId === 'string' && reg.canvasId.trim()
            ? reg.canvasId.trim()
            : `canvas-${crypto.randomUUID().slice(0, 8)}`
        const nowIso = new Date().toISOString()

        const existing = this.sessions.get(canvasId)
        if (existing) {
          this.teardownSession(canvasId, 'Replaced by reconnecting canvas')
        }

        const session: CanvasSession = {
          ws,
          registration: {
            canvasId,
            comfyUrl: typeof reg.comfyUrl === 'string' ? reg.comfyUrl : 'http://127.0.0.1:8188',
            workflowName: typeof reg.workflowName === 'string' ? reg.workflowName : 'Untitled Workflow',
            nodeCount: typeof reg.nodeCount === 'number' ? reg.nodeCount : 0,
            title: typeof reg.title === 'string' ? reg.title : undefined,
            connectedAt: nowIso,
            lastSeenAt: nowIso
          },
          lastHeartbeatMs: Date.now(),
          pending: new Map()
        }
        authenticatedId = canvasId
        this.sessions.set(canvasId, session)
        try {
          ws.send(JSON.stringify({ type: 'auth_ok', canvasId }))
        } catch {
          // ignore
        }
        return
      }

      const session = this.sessions.get(authenticatedId)
      if (!session) return
      session.lastHeartbeatMs = Date.now()
      session.registration.lastSeenAt = new Date().toISOString()

      if (msg.type === 'pong') {
        const reg = msg.registration as Partial<CanvasRegistration> | undefined
        if (reg) {
          if (typeof reg.workflowName === 'string') session.registration.workflowName = reg.workflowName
          if (typeof reg.nodeCount === 'number') session.registration.nodeCount = reg.nodeCount
        }
        return
      }

      if (msg.type === 'reply' && typeof msg.requestId === 'string') {
        const pending = session.pending.get(msg.requestId)
        if (!pending) return
        clearTimeout(pending.timer)
        session.pending.delete(msg.requestId)
        if (msg.ok) {
          pending.resolve(msg.result)
        } else {
          const errObj = msg.error as SerializedBridgeError | undefined
          pending.reject(
            new BridgeError(
              errObj?.code ?? 'EXECUTION_ERROR',
              errObj?.message ?? 'Canvas execution failed',
              errObj?.details
            )
          )
        }
      }
    })

    ws.on('close', () => {
      clearTimeout(authTimer)
      if (authenticatedId && this.sessions.get(authenticatedId)?.ws === ws) {
        this.teardownSession(authenticatedId, 'ComfyUI canvas disconnected', ws)
      }
    })

    ws.on('error', () => {
      // handled in close
    })
  }

  disconnectAll(reason = 'Canvas connection reset'): void {
    for (const id of Array.from(this.sessions.keys())) {
      this.teardownSession(id, reason)
    }
  }

  resolveTargetSession(target?: { canvasId?: string; comfyUrl?: string }): CanvasSession {
    if (this.sessions.size === 0) {
      throw new BridgeError(
        'CANVAS_DISCONNECTED',
        'No live ComfyUI WebUI canvas is connected. Open ComfyUI WebUI tab inside Kano (and ensure kano-agent-canvas is installed).'
      )
    }

    if (target?.canvasId) {
      const exact = this.sessions.get(target.canvasId)
      if (!exact) {
        throw new BridgeError('VALIDATION_ERROR', `Canvas "${target.canvasId}" is not connected`, {
          availableCanvases: this.listCanvases()
        })
      }
      return exact
    }

    if (target?.comfyUrl) {
      const matches = Array.from(this.sessions.values()).filter(
        (s) => s.registration.comfyUrl === target.comfyUrl
      )
      if (matches.length === 1) return matches[0]!
      if (matches.length === 0) {
        throw new BridgeError(
          'VALIDATION_ERROR',
          `No connected canvas matches comfy_url "${target.comfyUrl}"`,
          { availableCanvases: this.listCanvases() }
        )
      }
      throw new BridgeError(
        'VALIDATION_ERROR',
        `Multiple canvases are connected for "${target.comfyUrl}"; specify canvas_id explicitly`,
        { availableCanvases: matches.map((m) => m.registration) }
      )
    }

    if (this.sessions.size === 1) {
      return Array.from(this.sessions.values())[0]!
    }

    throw new BridgeError(
      'VALIDATION_ERROR',
      `Multiple (${this.sessions.size}) ComfyUI canvases are connected; specify canvas_id explicitly to avoid editing the wrong tab`,
      { availableCanvases: this.listCanvases() }
    )
  }

  invoke(
    tool: string,
    params: Record<string, unknown>,
    target?: { canvasId?: string; comfyUrl?: string },
    timeoutMs = 30000
  ): Promise<unknown> {
    let session: CanvasSession
    try {
      session = this.resolveTargetSession(target)
    } catch (err) {
      return Promise.reject(err)
    }

    const requestId = `canvas-${crypto.randomUUID()}`
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        session.pending.delete(requestId)
        reject(new BridgeError('TIMEOUT', `Canvas timed out executing "${tool}" after ${timeoutMs}ms`))
      }, timeoutMs)

      session.pending.set(requestId, { resolve, reject, timer })
      try {
        session.ws.send(JSON.stringify({ type: 'invoke', requestId, tool, params }))
      } catch (err) {
        clearTimeout(timer)
        session.pending.delete(requestId)
        reject(
          new BridgeError(
            'CANVAS_DISCONNECTED',
            `Failed to send command to ComfyUI canvas: ${err instanceof Error ? err.message : String(err)}`
          )
        )
      }
    })
  }

  private sweepAndPing(): void {
    const now = Date.now()
    for (const [id, session] of Array.from(this.sessions.entries())) {
      if (now - session.lastHeartbeatMs > this.heartbeatTtlMs) {
        this.teardownSession(id, 'Canvas heartbeat TTL expired')
        continue
      }
      if (session.ws.readyState === 1) {
        try {
          session.ws.send(JSON.stringify({ type: 'ping' }))
        } catch {
          this.teardownSession(id, 'Canvas ping send failed')
        }
      }
    }
  }

  private teardownSession(canvasId: string, reason: string, expectedWs?: WebSocket): void {
    const session = this.sessions.get(canvasId)
    if (!session) return
    if (expectedWs && session.ws !== expectedWs) return
    this.sessions.delete(canvasId)
    const err = new BridgeError('CANVAS_DISCONNECTED', reason)
    for (const [reqId, entry] of session.pending.entries()) {
      clearTimeout(entry.timer)
      session.pending.delete(reqId)
      entry.reject(err)
    }
    try {
      if (session.ws.readyState === 1) session.ws.close(1000, reason)
    } catch {
      // ignore
    }
  }
}
