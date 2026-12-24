import crypto from 'node:crypto'
import type { WebSocket } from 'ws'
import {
  BridgeError,
  type CallerInfo,
  type InvokeReply,
  type InvokeRequest,
  type KanoStateSnapshot
} from '@kano-agent-bridge/protocol'

interface PendingCall {
  resolve: (value: unknown) => void
  reject: (err: unknown) => void
  timer: NodeJS.Timeout
}

export class KanoHub {
  private socket: WebSocket | null = null
  private state: KanoStateSnapshot | null = null
  private pending = new Map<string, PendingCall>()
  private onStateChanged?: (snapshot: KanoStateSnapshot) => void

  constructor(options: { onStateChanged?: (snapshot: KanoStateSnapshot) => void } = {}) {
    this.onStateChanged = options.onStateChanged
  }

  isConnected(): boolean {
    return this.socket !== null && this.socket.readyState === 1
  }

  getState(): KanoStateSnapshot | null {
    return this.state
  }

  isPaused(): boolean {
    // Fail-closed until first Kano state snapshot arrives after WS connect
    if (this.state === null) return true
    return Boolean(this.state.paused)
  }

  attachSocket(ws: WebSocket): void {
    if (this.socket && this.socket !== ws) {
      const prev = this.socket
      this.socket = null
      this.rejectAllPending(
        new BridgeError('KANO_DISCONNECTED', 'Kano plugin WebSocket replaced while request was in flight')
      )
      try {
        prev.close(1000, 'Replaced by newer Kano plugin connection')
      } catch {
        // ignore
      }
    }
    this.socket = ws
    ws.on('close', () => {
      if (this.socket === ws) {
        this.socket = null
        this.rejectAllPending(
          new BridgeError('KANO_DISCONNECTED', 'Kano plugin WebSocket disconnected while request was in flight')
        )
      }
    })
    ws.on('error', () => {
      // close event handles cleanup
    })
  }

  disconnectAll(reason = 'Kano connection reset'): void {
    const current = this.socket
    this.socket = null
    this.rejectAllPending(new BridgeError('KANO_DISCONNECTED', reason))
    if (current) {
      try {
        current.close(1000, reason)
      } catch {
        // ignore
      }
    }
  }

  updateState(snapshot: KanoStateSnapshot): void {
    this.state = snapshot
    this.onStateChanged?.(snapshot)
  }

  handleReply(reply: InvokeReply): boolean {
    const entry = this.pending.get(reply.requestId)
    if (!entry) return false
    clearTimeout(entry.timer)
    this.pending.delete(reply.requestId)
    if (reply.ok) {
      entry.resolve(reply.result)
    } else {
      const code = reply.error?.code ?? 'EXECUTION_ERROR'
      const message = reply.error?.message ?? 'Kano plugin execution failed'
      entry.reject(new BridgeError(code, message, reply.error?.details))
    }
    return true
  }

  invoke(
    tool: string,
    params: Record<string, unknown>,
    caller: CallerInfo,
    timeoutMs = 90000
  ): Promise<unknown> {
    if (!this.isConnected() || !this.socket) {
      return Promise.reject(new BridgeError('KANO_DISCONNECTED', 'Kano plugin is not connected'))
    }

    const requestId = `kano-${crypto.randomUUID()}`
    const payload: InvokeRequest = {
      type: 'invoke',
      requestId,
      tool,
      params,
      caller,
      timeoutMs
    }

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(requestId)
        reject(new BridgeError('TIMEOUT', `Kano plugin timed out executing "${tool}" after ${timeoutMs}ms`))
      }, timeoutMs)

      this.pending.set(requestId, { resolve, reject, timer })
      try {
        this.socket!.send(JSON.stringify(payload))
      } catch (err) {
        clearTimeout(timer)
        this.pending.delete(requestId)
        reject(
          new BridgeError(
            'KANO_DISCONNECTED',
            `Failed to send command to Kano plugin: ${err instanceof Error ? err.message : String(err)}`
          )
        )
      }
    })
  }

  private rejectAllPending(err: BridgeError): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer)
      this.pending.delete(id)
      entry.reject(err)
    }
  }
}
