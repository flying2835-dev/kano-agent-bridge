import crypto from 'node:crypto'
import path from 'node:path'
import {
  BridgeError,
  getToolPolicyCategory,
  isToolMutating
} from '@kano-agent-bridge/protocol'

export interface SecurityGuardOptions {
  port: number
  masterToken: string
  canvasToken: string
  paired: boolean
  allowNoAuth?: boolean
  allowHeadlessWithoutKano?: boolean
  trustedComfyHosts?: string[]
}

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])

function safeTokenEqual(a: string, b: string): boolean {
  if (!a || !b) return false
  const bufA = Buffer.from(a, 'utf-8')
  const bufB = Buffer.from(b, 'utf-8')
  if (bufA.length !== bufB.length) return false
  return crypto.timingSafeEqual(bufA, bufB)
}

function parseHostHeader(rawHost: string): { hostname: string; port?: number } | null {
  const trimmed = rawHost.trim().toLowerCase()
  if (!trimmed) return null
  if (trimmed.startsWith('[')) {
    const close = trimmed.indexOf(']')
    if (close === -1) return null
    const hostname = trimmed.slice(1, close)
    const rest = trimmed.slice(close + 1)
    if (!rest) return { hostname }
    if (!rest.startsWith(':')) return null
    const port = Number(rest.slice(1))
    return Number.isInteger(port) ? { hostname, port } : null
  }
  const parts = trimmed.split(':')
  if (parts.length > 2) return null
  const hostname = parts[0] ?? ''
  if (parts.length === 1) return { hostname }
  const port = Number(parts[1])
  return Number.isInteger(port) ? { hostname, port } : null
}

function normalizeForComparison(p: string): string {
  const resolved = path.resolve(p)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export class SecurityGuard {
  private port: number
  private masterToken: string
  private canvasToken: string
  private paired: boolean
  private allowNoAuth: boolean
  private allowHeadlessWithoutKano: boolean
  private trustedComfyHosts: Set<string>

  constructor(options: SecurityGuardOptions) {
    this.port = options.port
    this.masterToken = options.masterToken
    this.canvasToken = options.canvasToken
    this.paired = options.paired
    this.allowNoAuth = Boolean(options.allowNoAuth)
    this.allowHeadlessWithoutKano = Boolean(options.allowHeadlessWithoutKano)
    this.trustedComfyHosts = new Set(
      (options.trustedComfyHosts ?? []).map((h) => h.trim().toLowerCase()).filter(Boolean)
    )
  }

  setPort(port: number): void {
    this.port = port
  }

  isPaired(): boolean {
    return this.paired
  }

  isAllowNoAuth(): boolean {
    return this.allowNoAuth
  }

  setAllowNoAuth(enabled: boolean): void {
    this.allowNoAuth = enabled
  }

  isAllowHeadlessWithoutKano(): boolean {
    return this.allowHeadlessWithoutKano
  }

  rotateTokens(masterToken: string, canvasToken: string): void {
    this.masterToken = masterToken
    this.canvasToken = canvasToken
    this.paired = Boolean(masterToken && canvasToken)
  }

  verifyCanvasToken(token: string): boolean {
    if (!this.paired || !this.canvasToken) return false
    return safeTokenEqual(token, this.canvasToken)
  }

  assertValidHost(hostHeader: string | undefined): void {
    if (!hostHeader) {
      throw new BridgeError('HOST_FORBIDDEN', 'Missing Host header')
    }
    const parsed = parseHostHeader(hostHeader)
    if (!parsed || !LOOPBACK_HOSTS.has(parsed.hostname)) {
      throw new BridgeError('HOST_FORBIDDEN', `Host "${hostHeader}" is not allowed (loopback only)`)
    }
    if (this.port > 0 && parsed.port !== undefined && parsed.port !== this.port) {
      throw new BridgeError('HOST_FORBIDDEN', `Host port ${parsed.port} does not match bridge port ${this.port}`)
    }
  }

  assertValidCanvasOrigin(originHeader: string | undefined): void {
    if (!originHeader || !originHeader.trim()) return
    let parsed: URL
    try {
      parsed = new URL(originHeader)
    } catch {
      throw new BridgeError('ORIGIN_FORBIDDEN', `Invalid Origin header: "${originHeader}"`)
    }
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    const validScheme = parsed.protocol === 'http:' || parsed.protocol === 'https:'
    if (!validScheme || !LOOPBACK_HOSTS.has(hostname)) {
      throw new BridgeError(
        'ORIGIN_FORBIDDEN',
        `Origin "${originHeader}" is not allowed on /bridge/canvas (loopback only)`
      )
    }
  }

  extractToken(headers: Record<string, string | string[] | undefined>): string {
    const rawAuth = headers.authorization ?? headers.Authorization
    const authStr = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth
    if (typeof authStr === 'string' && authStr.toLowerCase().startsWith('bearer ')) {
      return authStr.slice(7).trim()
    }
    const rawAlt = headers['x-kano-bridge-token'] ?? headers['X-Kano-Bridge-Token']
    const altStr = Array.isArray(rawAlt) ? rawAlt[0] : rawAlt
    return typeof altStr === 'string' ? altStr.trim() : ''
  }

  assertMasterAuth(
    headers: Record<string, string | string[] | undefined>,
    options: { requireStrictAuth?: boolean } = {}
  ): void {
    if (!this.paired) {
      throw new BridgeError(
        'BRIDGE_UNPAIRED',
        'Bridge daemon is unpaired. Start it with Kano plugin tokens (KANO_BRIDGE_TOKEN & KANO_BRIDGE_CANVAS_TOKEN) from Kano -> Agent Bridge -> Connect Agents.'
      )
    }
    if (this.allowNoAuth && !options.requireStrictAuth) {
      return
    }
    const token = this.extractToken(headers)
    if (!token) {
      throw new BridgeError('UNAUTHORIZED', 'Missing Bearer token')
    }
    if (safeTokenEqual(token, this.canvasToken) && !safeTokenEqual(token, this.masterToken)) {
      throw new BridgeError(
        'UNAUTHORIZED',
        'Canvas-scoped token is not permitted on master MCP/REST/Kano endpoints'
      )
    }
    if (!safeTokenEqual(token, this.masterToken)) {
      throw new BridgeError('UNAUTHORIZED', 'Invalid Bearer token')
    }
  }

  assertAllowedComfyUrl(rawUrl: string): URL {
    let parsed: URL
    try {
      parsed = new URL(rawUrl)
    } catch {
      throw new BridgeError('SSRF_BLOCKED', `Invalid ComfyUI URL: "${rawUrl}"`)
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new BridgeError('SSRF_BLOCKED', `Unsupported protocol "${parsed.protocol}" for ComfyUI URL`)
    }
    const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase()
    if (!LOOPBACK_HOSTS.has(hostname) && !this.trustedComfyHosts.has(hostname)) {
      throw new BridgeError(
        'SSRF_BLOCKED',
        `Target ComfyUI host "${hostname}" is not loopback or in trustedComfyHosts`
      )
    }
    return parsed
  }

  assertPathWithinRoots(targetPath: string, allowedRoots: readonly string[]): string {
    if (!targetPath || typeof targetPath !== 'string') {
      throw new BridgeError('PATH_FORBIDDEN', 'Target path must be a non-empty string')
    }
    const resolvedTarget = path.resolve(targetPath)
    const normTarget = normalizeForComparison(resolvedTarget)

    for (const root of allowedRoots) {
      if (!root) continue
      const normRoot = normalizeForComparison(root)
      const rel = path.relative(normRoot, normTarget)
      if (rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))) {
        return resolvedTarget
      }
    }

    throw new BridgeError(
      'PATH_FORBIDDEN',
      `Path "${targetPath}" escapes allowed workspace roots`,
      { targetPath: resolvedTarget }
    )
  }

  assertExecutionAllowed(
    tool: string,
    params: Record<string, unknown>,
    state: { kanoConnected: boolean; kanoPaused: boolean }
  ): void {
    if (!this.paired) {
      throw new BridgeError(
        'BRIDGE_UNPAIRED',
        'Bridge daemon is not paired with Kano plugin tokens yet'
      )
    }

    const mutating = isToolMutating(tool, params)
    if (!mutating) return

    if (state.kanoConnected && state.kanoPaused) {
      throw new BridgeError(
        'BRIDGE_PAUSED',
        'Agent control is currently paused in Kano titlebar switch'
      )
    }

    if (!state.kanoConnected) {
      if (!this.allowHeadlessWithoutKano) {
        throw new BridgeError(
          'KANO_DISCONNECTED',
          'Kano plugin is disconnected (fail-closed). Reconnect Kano or launch with --allow-headless-without-kano for headless ComfyUI use.'
        )
      }
      if (tool.startsWith('kano_') || tool === 'bridge_custom_tools') {
        throw new BridgeError('KANO_DISCONNECTED', `Tool "${tool}" requires a connected Kano plugin`)
      }
      if (getToolPolicyCategory(tool, params) === 'destructive_file') {
        throw new BridgeError(
          'KANO_DISCONNECTED',
          `Destructive operation "${tool}" requires Kano plugin confirmation gate`
        )
      }
    }
  }
}
