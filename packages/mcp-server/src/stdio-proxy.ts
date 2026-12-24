import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import { PROTOCOL_VERSION } from '@kano-agent-bridge/protocol'
import { saveBridgeConfigAtomic, type BridgeRuntimeConfig } from './config.js'

export interface EnsureDaemonOptions {
  spawnDaemon?: () => Promise<void>
  startupTimeoutMs?: number
  lockTimeoutMs?: number
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms))
}

async function probeHealth(baseUrl: string): Promise<{ ok: boolean; paired?: boolean } | null> {
  try {
    const resp = await fetch(`${baseUrl}/api/v1/health`, {
      signal: AbortSignal.timeout(1500)
    })
    if (!resp.ok) return null
    return (await resp.json()) as { ok: boolean; paired?: boolean }
  } catch {
    return null
  }
}

async function withAsyncLock<T>(
  configDir: string,
  fn: () => Promise<T>,
  timeoutMs = 10000
): Promise<T> {
  fs.mkdirSync(configDir, { recursive: true })
  const lockPath = path.join(configDir, 'daemon-spawn.lock')
  const deadline = Date.now() + timeoutMs
  let fd: number | null = null

  while (fd === null) {
    try {
      fd = fs.openSync(lockPath, 'wx')
      fs.writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now() }))
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'EEXIST') throw err
      try {
        const stat = fs.statSync(lockPath)
        if (Date.now() - stat.mtimeMs > 15000) {
          fs.unlinkSync(lockPath)
          continue
        }
      } catch {
        continue
      }
      if (Date.now() >= deadline) {
        throw new Error(`Timed out waiting for daemon startup lock at ${lockPath}`)
      }
      await sleep(40)
    }
  }

  try {
    return await fn()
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

function defaultSpawnDetachedDaemon(config: BridgeRuntimeConfig): Promise<void> {
  const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), 'cli.js')
  const args = [cliPath, '--port', String(config.port)]
  if (config.allowNoAuth) args.push('--allow-no-auth')
  if (config.allowHeadlessWithoutKano) args.push('--allow-headless-without-kano')

  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: 'ignore',
    env: {
      ...process.env,
      KANO_BRIDGE_CONFIG_DIR: config.configDir,
      KANO_BRIDGE_PORT: String(config.port),
      ...(config.masterToken ? { KANO_BRIDGE_TOKEN: config.masterToken } : {}),
      ...(config.canvasToken ? { KANO_BRIDGE_CANVAS_TOKEN: config.canvasToken } : {})
    }
  })
  child.unref()
  return Promise.resolve()
}

export async function ensureDaemonRunning(
  config: BridgeRuntimeConfig,
  options: EnsureDaemonOptions = {}
): Promise<{ baseUrl: string }> {
  const baseUrl = `http://127.0.0.1:${config.port}`
  const startupTimeoutMs = options.startupTimeoutMs ?? 10000

  if (await probeHealth(baseUrl)) {
    return { baseUrl }
  }

  return await withAsyncLock(
    config.configDir,
    async () => {
      // Re-check inside lock — another concurrent --stdio process may have won.
      if (await probeHealth(baseUrl)) {
        return { baseUrl }
      }

      if (config.paired) {
        saveBridgeConfigAtomic(config)
      }

      const spawner = options.spawnDaemon ?? (() => defaultSpawnDetachedDaemon(config))
      try {
        await spawner()
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code
        if (code !== 'EADDRINUSE') throw err
      }

      const deadline = Date.now() + startupTimeoutMs
      while (Date.now() < deadline) {
        const health = await probeHealth(baseUrl)
        if (health?.ok) {
          return { baseUrl }
        }
        await sleep(100)
      }
      throw new Error(`Kano Agent Bridge daemon at ${baseUrl} did not become healthy within ${startupTimeoutMs}ms`)
    },
    options.lockTimeoutMs
  )
}

export async function runStdioProxy(config: BridgeRuntimeConfig): Promise<void> {
  const { baseUrl } = await ensureDaemonRunning(config)
  const headers: Record<string, string> = {
    'X-Agent-Client': process.env.KANO_AGENT_CLIENT_NAME?.trim() || 'stdio-mcp-agent'
  }
  if (config.masterToken) {
    headers.Authorization = `Bearer ${config.masterToken}`
  }

  const upstreamTransport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers }
  })
  const upstreamClient = new Client({
    name: headers['X-Agent-Client'] ?? 'stdio-mcp-agent',
    version: PROTOCOL_VERSION
  })
  await upstreamClient.connect(upstreamTransport)

  const stdioServer = new Server(
    { name: 'kano-agent-bridge-stdio-proxy', version: PROTOCOL_VERSION },
    { capabilities: { tools: {} } }
  )

  stdioServer.setRequestHandler(ListToolsRequestSchema, async () => {
    return await upstreamClient.listTools()
  })

  stdioServer.setRequestHandler(CallToolRequestSchema, async (request) => {
    return await upstreamClient.callTool({
      name: request.params.name,
      arguments: request.params.arguments
    })
  })

  const stdioTransport = new StdioServerTransport()
  await stdioServer.connect(stdioTransport)

  const shutdown = async () => {
    try {
      await upstreamTransport.terminateSession()
    } catch {
      // ignore
    }
    try {
      await upstreamClient.close()
      await stdioServer.close()
    } catch {
      // ignore
    }
    process.exit(0)
  }

  process.once('SIGINT', () => void shutdown())
  process.once('SIGTERM', () => void shutdown())
}
