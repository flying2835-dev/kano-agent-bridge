import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js'
import {
  CORE_TOOL_CATALOG,
  PROTOCOL_VERSION,
  serializeBridgeError,
  BridgeError
} from 'kano-agent-bridge-protocol'
import { loadBridgeConfig, saveBridgeConfigAtomic, type BridgeRuntimeConfig } from './config.js'

export interface EnsureDaemonOptions {
  spawnDaemon?: () => Promise<void>
  startupTimeoutMs?: number
  lockTimeoutMs?: number
}

export interface AutoReconnectOptions extends EnsureDaemonOptions {
  onBeforeRetry?: () => void
  waitForKanoMs?: number
}

async function waitForKanoReattach(baseUrl: string, token: string, maxWaitMs: number): Promise<void> {
  if (maxWaitMs <= 0 || !token) return
  const deadline = Date.now() + maxWaitMs
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`${baseUrl}/api/v1/status`, {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(800)
      })
      if (resp.ok) {
        const data = (await resp.json()) as { kanoConnected?: boolean }
        if (data.kanoConnected) return
      }
    } catch {
      // keep waiting briefly
    }
    await sleep(250)
  }
}

export async function runWithAutoReconnect<T>(
  config: BridgeRuntimeConfig,
  operation: () => Promise<T>,
  options: AutoReconnectOptions = {}
): Promise<T> {
  const baseUrl = `http://127.0.0.1:${config.port}`
  try {
    return await operation()
  } catch (err) {
    options.onBeforeRetry?.()

    const freshCfg = loadBridgeConfig([], {
      ...process.env,
      KANO_BRIDGE_CONFIG_DIR: config.configDir,
      KANO_BRIDGE_PORT: String(config.port),
      ...(config.masterToken ? { KANO_BRIDGE_TOKEN: config.masterToken } : {}),
      ...(config.canvasToken ? { KANO_BRIDGE_CANVAS_TOKEN: config.canvasToken } : {})
    })
    const health = await probeHealth(baseUrl)

    if (health && health.paired === false) {
      throw new BridgeError(
        'BRIDGE_UNPAIRED',
        'Bridge daemon is unpaired. Open Kano -> Agent Bridge -> Connect Agents and start the bridge with Kano tokens once to pair.'
      )
    }

    if (!freshCfg.autoReconnect) {
      if (!health) {
        throw new BridgeError(
          'KANO_DISCONNECTED',
          'Local bridge daemon is offline and auto-reconnect is disabled in Kano Agent Bridge settings.'
        )
      }
      throw err
    }

    const wasOffline = !health
    if (wasOffline) {
      await ensureDaemonRunning(freshCfg, options)
      await waitForKanoReattach(
        baseUrl,
        freshCfg.masterToken || config.masterToken,
        options.waitForKanoMs ?? 2500
      )
    }

    // Retry once after daemon revive or stale upstream session reset
    return await operation()
  }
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

      // Only persist env tokens if config.json does not already exist (prevents old stdio env from clobbering rotated tokens)
      if (config.paired && !fs.existsSync(config.configPath)) {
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
  const baseUrl = `http://127.0.0.1:${config.port}`
  if (config.autoReconnect) {
    await ensureDaemonRunning(config)
  } else if (await probeHealth(baseUrl)) {
    // Already running; connect directly without auto-spawning
  }

  let upstreamClient: Client | null = null
  let upstreamTransport: StreamableHTTPClientTransport | null = null

  function resetUpstream(): void {
    const prevTransport = upstreamTransport
    const prevClient = upstreamClient
    upstreamClient = null
    upstreamTransport = null
    void prevTransport?.terminateSession().catch(() => {})
    void prevClient?.close().catch(() => {})
  }

  const stdioServer = new Server(
    { name: 'kano-agent-bridge-stdio-proxy', version: PROTOCOL_VERSION },
    { capabilities: { tools: {} } }
  )

  async function getConnectedUpstream(): Promise<Client> {
    if (upstreamClient) return upstreamClient
    // Reload latest config.json in case Kano paired or rotated tokens since stdio launched
    const freshCfg = loadBridgeConfig([], {
      ...process.env,
      KANO_BRIDGE_CONFIG_DIR: config.configDir,
      KANO_BRIDGE_PORT: String(config.port)
    })
    const activeToken = freshCfg.masterToken || config.masterToken
    const clientName =
      stdioServer.getClientVersion()?.name?.trim() ||
      process.env.KANO_AGENT_CLIENT_NAME?.trim() ||
      'stdio-mcp-agent'

    const headers: Record<string, string> = {
      'X-Agent-Client': clientName,
      ...(activeToken ? { Authorization: `Bearer ${activeToken}` } : {})
    }

    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: { headers }
    })
    const client = new Client({ name: clientName, version: PROTOCOL_VERSION })
    await client.connect(transport)
    upstreamTransport = transport
    upstreamClient = client
    return client
  }

  stdioServer.setRequestHandler(ListToolsRequestSchema, async () => {
    try {
      return await runWithAutoReconnect(
        config,
        async () => {
          const client = await getConnectedUpstream()
          return await client.listTools()
        },
        { onBeforeRetry: resetUpstream, waitForKanoMs: 0 }
      )
    } catch {
      // Daemon offline/unpaired: still expose static 32-tool catalog so MCP client stays connected cleanly
      return {
        tools: CORE_TOOL_CATALOG.map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema
        }))
      }
    }
  })

  stdioServer.setRequestHandler(CallToolRequestSchema, async (request) => {
    try {
      return await runWithAutoReconnect(
        config,
        async () => {
          const client = await getConnectedUpstream()
          return await client.callTool({
            name: request.params.name,
            arguments: request.params.arguments
          })
        },
        { onBeforeRetry: resetUpstream }
      )
    } catch (err) {
      resetUpstream()
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify(serializeBridgeError(err), null, 2) }]
      }
    }
  })

  const stdioTransport = new StdioServerTransport()
  await stdioServer.connect(stdioTransport)

  const shutdown = async () => {
    try {
      await upstreamTransport?.terminateSession()
    } catch {
      // ignore
    }
    try {
      await upstreamClient?.close()
      await stdioServer.close()
    } catch {
      // ignore
    }
    process.exit(0)
  }

  process.once('SIGINT', () => void shutdown())
  process.once('SIGTERM', () => void shutdown())
}
