import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DEFAULT_BRIDGE_PORT, PROTOCOL_VERSION } from 'kano-agent-bridge-protocol'

export interface BridgeRuntimeConfig {
  port: number
  masterToken: string
  canvasToken: string
  paired: boolean
  stdioMode: boolean
  allowNoAuth: boolean
  autoReconnect: boolean
  allowHeadlessWithoutKano: boolean
  trustedComfyHosts: string[]
  allowedUploadRoots: string[]
  configDir: string
  configPath: string
  pid?: number
  startedAt?: string
}

interface PersistedBridgeConfig {
  version: string
  port: number
  masterToken: string
  canvasToken: string
  autoReconnect?: boolean
  trustedComfyHosts?: string[]
  pid?: number
  startedAt?: string
}

export function getDefaultConfigDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.KANO_BRIDGE_CONFIG_DIR?.trim() || path.join(os.homedir(), '.kano-agent-bridge')
}

export function generateSecureToken(): string {
  return crypto.randomBytes(32).toString('hex')
}

function readArgValue(argv: string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag)
  if (idx !== -1 && idx + 1 < argv.length) {
    return argv[idx + 1]
  }
  const prefix = `${flag}=`
  const inline = argv.find((a) => a.startsWith(prefix))
  return inline ? inline.slice(prefix.length) : undefined
}

function hasFlag(argv: string[], flag: string): boolean {
  return argv.includes(flag)
}

export function loadBridgeConfig(
  argv: string[] = process.argv.slice(2),
  env: NodeJS.ProcessEnv = process.env
): BridgeRuntimeConfig {
  const configDir = getDefaultConfigDir(env)
  const configPath = path.join(configDir, 'config.json')

  let persisted: Partial<PersistedBridgeConfig> = {}
  if (fs.existsSync(configPath)) {
    try {
      persisted = JSON.parse(fs.readFileSync(configPath, 'utf-8')) as Partial<PersistedBridgeConfig>
    } catch {
      persisted = {}
    }
  }

  const cliPort = readArgValue(argv, '--port')
  const envPort = env.KANO_BRIDGE_PORT
  const port = Number(cliPort ?? envPort ?? persisted.port ?? DEFAULT_BRIDGE_PORT)
  const safePort = Number.isFinite(port) && port >= 0 && port <= 65535 ? port : DEFAULT_BRIDGE_PORT

  const cliMaster = readArgValue(argv, '--init-token')
  const cliCanvas = readArgValue(argv, '--init-canvas-token')
  const envMaster = env.KANO_BRIDGE_TOKEN?.trim()
  const envCanvas = env.KANO_BRIDGE_CANVAS_TOKEN?.trim()

  const stdioMode = hasFlag(argv, '--stdio')
  const allowNoAuth = hasFlag(argv, '--allow-no-auth') || env.KANO_BRIDGE_ALLOW_NO_AUTH === '1'
  const envAutoReconnectRaw = env.KANO_BRIDGE_AUTO_RECONNECT?.trim().toLowerCase()
  const autoReconnect = hasFlag(argv, '--no-auto-reconnect')
    ? false
    : hasFlag(argv, '--auto-reconnect')
      ? true
      : envAutoReconnectRaw === '0' || envAutoReconnectRaw === 'false'
        ? false
        : envAutoReconnectRaw === '1' || envAutoReconnectRaw === 'true'
          ? true
          : typeof persisted.autoReconnect === 'boolean'
            ? persisted.autoReconnect
            : true
  const allowHeadlessWithoutKano =
    hasFlag(argv, '--allow-headless-without-kano') || env.KANO_BRIDGE_ALLOW_HEADLESS === '1'
  const standalone = hasFlag(argv, '--standalone') || allowHeadlessWithoutKano

  let masterToken = cliMaster || envMaster || persisted.masterToken || ''
  let canvasToken = cliCanvas || envCanvas || persisted.canvasToken || ''

  // Enforce strict SSOT: ONLY auto-mint tokens when standalone/headless mode is explicitly requested.
  if (standalone) {
    if (!masterToken) masterToken = generateSecureToken()
    if (!canvasToken || canvasToken === masterToken) canvasToken = generateSecureToken()
  }

  const paired = Boolean(masterToken && canvasToken && masterToken !== canvasToken)

  const envTrusted = (env.KANO_BRIDGE_TRUSTED_COMFY_HOSTS ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
  const trustedComfyHosts = Array.from(
    new Set([...(persisted.trustedComfyHosts ?? []), ...envTrusted])
  )
  const allowedUploadRoots = (env.KANO_BRIDGE_UPLOAD_ROOTS ?? '')
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean)

  return {
    port: safePort,
    masterToken,
    canvasToken,
    paired,
    stdioMode,
    allowNoAuth,
    autoReconnect,
    allowHeadlessWithoutKano,
    trustedComfyHosts,
    allowedUploadRoots,
    configDir,
    configPath,
    pid: persisted.pid,
    startedAt: persisted.startedAt
  }
}

export function withConfigLock<T>(configDir: string, fn: () => T, timeoutMs = 5000): T {
  fs.mkdirSync(configDir, { recursive: true })
  const lockPath = path.join(configDir, 'config.lock')
  const deadline = Date.now() + timeoutMs
  let fd: number | null = null

  while (fd === null) {
    try {
      fd = fs.openSync(lockPath, 'wx')
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, createdAt: Date.now() }))
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'EEXIST') throw err
      // Clean up stale lock older than 15s
      try {
        const stat = fs.statSync(lockPath)
        if (Date.now() - stat.mtimeMs > 15000) {
          fs.unlinkSync(lockPath)
          continue
        }
      } catch {
        // Lock removed concurrently
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out acquiring config lock at ${lockPath}`)
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25)
    }
  }

  try {
    return fn()
  } finally {
    try {
      fs.closeSync(fd)
    } catch {
      // ignore
    }
    try {
      fs.unlinkSync(lockPath)
    } catch {
      // ignore
    }
  }
}

export function saveBridgeConfigAtomic(config: BridgeRuntimeConfig): void {
  withConfigLock(config.configDir, () => {
    fs.mkdirSync(config.configDir, { recursive: true })
    const payload: PersistedBridgeConfig = {
      version: PROTOCOL_VERSION,
      port: config.port,
      masterToken: config.masterToken,
      canvasToken: config.canvasToken,
      autoReconnect: config.autoReconnect,
      trustedComfyHosts: config.trustedComfyHosts,
      pid: config.pid ?? process.pid,
      startedAt: config.startedAt ?? new Date().toISOString()
    }
    const tmpPath = `${config.configPath}.${process.pid}.${Date.now()}.tmp`
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), { encoding: 'utf-8', mode: 0o600 })
    fs.renameSync(tmpPath, config.configPath)
  })
}
