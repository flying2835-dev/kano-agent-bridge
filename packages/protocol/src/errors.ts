export type BridgeErrorCode =
  | 'BRIDGE_PAUSED'
  | 'BRIDGE_UNPAIRED'
  | 'KANO_DISCONNECTED'
  | 'CANVAS_DISCONNECTED'
  | 'USER_DENIED'
  | 'UNAUTHORIZED'
  | 'ORIGIN_FORBIDDEN'
  | 'HOST_FORBIDDEN'
  | 'SSRF_BLOCKED'
  | 'PATH_FORBIDDEN'
  | 'VALIDATION_ERROR'
  | 'TIMEOUT'
  | 'TOOL_NOT_FOUND'
  | 'EXECUTION_ERROR'

export interface SerializedBridgeError {
  code: BridgeErrorCode
  message: string
  details?: Record<string, unknown>
}

export class BridgeError extends Error {
  readonly code: BridgeErrorCode
  readonly details?: Record<string, unknown>

  constructor(code: BridgeErrorCode, message: string, details?: Record<string, unknown>) {
    super(message)
    this.name = 'BridgeError'
    this.code = code
    this.details = details
  }

  toJSON(): SerializedBridgeError {
    return this.details !== undefined
      ? { code: this.code, message: this.message, details: this.details }
      : { code: this.code, message: this.message }
  }
}

export function isBridgeError(err: unknown): err is BridgeError {
  return err instanceof BridgeError
}

export function serializeBridgeError(err: unknown): SerializedBridgeError {
  if (err instanceof BridgeError) {
    return err.toJSON()
  }
  if (err && typeof err === 'object' && 'code' in err && 'message' in err) {
    const candidate = err as { code: unknown; message: unknown; details?: unknown }
    if (typeof candidate.code === 'string' && typeof candidate.message === 'string') {
      const out: SerializedBridgeError = {
        code: candidate.code as BridgeErrorCode,
        message: candidate.message
      }
      if (candidate.details && typeof candidate.details === 'object') {
        out.details = candidate.details as Record<string, unknown>
      }
      return out
    }
  }
  if (err instanceof Error) {
    return { code: 'EXECUTION_ERROR', message: err.message }
  }
  return { code: 'EXECUTION_ERROR', message: String(err) }
}
