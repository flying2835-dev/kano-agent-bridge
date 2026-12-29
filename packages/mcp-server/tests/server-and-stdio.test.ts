import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import WebSocket from 'ws'
import { CORE_TOOL_CATALOG, DEFAULT_POLICY_CONFIG } from 'kano-agent-bridge-protocol'
import { loadBridgeConfig, saveBridgeConfigAtomic } from '../src/config.js'
import { startBridgeServer, type RunningBridgeServer } from '../src/http-server.js'
import { ensureDaemonRunning, runWithAutoReconnect } from '../src/stdio-proxy.js'

const runningServers: RunningBridgeServer[] = []
const tempDirs: string[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kano-srv-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  for (const srv of runningServers.splice(0)) {
    await srv.close()
  }
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('Task 5: MCP Streamable HTTP, universal REST/OpenAPI, token rotation, and stdio convergence', () => {
  it('test_mcp_streamable_http_session_lifecycle_and_rest_endpoints', async () => {
    const dir = makeTempDir()
    const cfg = loadBridgeConfig([], {
      KANO_BRIDGE_CONFIG_DIR: dir,
      KANO_BRIDGE_PORT: '0',
      KANO_BRIDGE_TOKEN: 'master-token-aaa',
      KANO_BRIDGE_CANVAS_TOKEN: 'canvas-token-bbb'
    })
    const srv = await startBridgeServer(cfg)
    runningServers.push(srv)

    const baseUrl = `http://127.0.0.1:${srv.port}`

    // Unauthenticated health returns ONLY { ok, version, paired }
    const healthRes = await fetch(`${baseUrl}/api/v1/health`)
    expect(healthRes.status).toBe(200)
    const healthJson = (await healthRes.json()) as Record<string, unknown>
    expect(Object.keys(healthJson).sort()).toEqual(['ok', 'paired', 'version'])
    expect(healthJson.ok).toBe(true)
    expect(healthJson.paired).toBe(true)

    // Authenticated universal REST endpoints
    const authHeaders = { Authorization: 'Bearer master-token-aaa', 'Content-Type': 'application/json' }
    const toolsRes = await fetch(`${baseUrl}/api/v1/tools`, { headers: authHeaders })
    expect(toolsRes.status).toBe(200)
    const toolsData = (await toolsRes.json()) as { tools: unknown[] }
    expect(toolsData.tools).toHaveLength(CORE_TOOL_CATALOG.length)

    const openApiRes = await fetch(`${baseUrl}/api/v1/openapi.json`, { headers: authHeaders })
    expect(openApiRes.status).toBe(200)
    const openApi = (await openApiRes.json()) as { openapi: string }
    expect(openApi.openapi).toBe('3.1.0')

    const openAiRes = await fetch(`${baseUrl}/api/v1/openai-tools.json`, { headers: authHeaders })
    expect(openAiRes.status).toBe(200)
    const openAiTools = (await openAiRes.json()) as unknown[]
    expect(openAiTools).toHaveLength(CORE_TOOL_CATALOG.length)

    const invokeRes = await fetch(`${baseUrl}/api/v1/tools/kano_get_status`, {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({})
    })
    expect(invokeRes.status).toBe(200)
    const invokeBody = (await invokeRes.json()) as { ok: boolean; result: { paired: boolean } }
    expect(invokeBody.ok).toBe(true)
    expect(invokeBody.result.paired).toBe(true)

    // Official MCP Streamable HTTP client handshake, listTools, callTool, and clean close (DELETE /mcp)
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: {
          Authorization: 'Bearer master-token-aaa',
          'X-Agent-Client': 'antigravity-test'
        }
      }
    })
    const client = new Client({ name: 'antigravity-test', version: '0.1.0' })
    await client.connect(transport)
    const listed = await client.listTools()
    expect(listed.tools).toHaveLength(CORE_TOOL_CATALOG.length)

    const callRes = await client.callTool({ name: 'kano_get_status', arguments: {} })
    expect(callRes.isError).toBeFalsy()
    expect(transport.sessionId).toBeTruthy()
    await transport.terminateSession()
    await client.close()
  })

  it('test_security_enforcement_and_token_rotation_over_http_ws', async () => {
    const dir = makeTempDir()
    const cfg = loadBridgeConfig([], {
      KANO_BRIDGE_CONFIG_DIR: dir,
      KANO_BRIDGE_PORT: '0',
      KANO_BRIDGE_TOKEN: 'old-master-111',
      KANO_BRIDGE_CANVAS_TOKEN: 'old-canvas-222'
    })
    const srv = await startBridgeServer(cfg)
    runningServers.push(srv)
    const baseUrl = `http://127.0.0.1:${srv.port}`

    // Missing token -> 401
    expect((await fetch(`${baseUrl}/api/v1/tools`)).status).toBe(401)
    // Canvas token on master endpoint -> 401
    expect(
      (
        await fetch(`${baseUrl}/api/v1/tools`, {
          headers: { Authorization: 'Bearer old-canvas-222' }
        })
      ).status
    ).toBe(401)

    // Bad Host header -> 403 (via raw http.request)
    const badHostStatus = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          host: '127.0.0.1',
          port: srv.port,
          path: '/api/v1/health',
          headers: { Host: `evil.com:${srv.port}` }
        },
        (res) => {
          res.resume()
          resolve(res.statusCode ?? 0)
        }
      )
      req.on('error', reject)
      req.end()
    })
    expect(badHostStatus).toBe(403)

    // Foreign Origin on /bridge/canvas -> rejected upgrade
    const badWsResult = await new Promise<string>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/bridge/canvas`, {
        headers: { Origin: 'https://evil.example' }
      })
      ws.on('unexpected-response', (_req, res) => resolve(`http-${res.statusCode}`))
      ws.on('error', () => resolve('error'))
      ws.on('open', () => {
        ws.close()
        resolve('open')
      })
    })
    expect(badWsResult).toBe('http-403')

    // Oversized JSON body > 2 MiB -> 413
    const hugeBody = JSON.stringify({ data: 'x'.repeat(2_200_000) })
    const hugeRes = await fetch(`${baseUrl}/api/v1/tools/kano_get_status`, {
      method: 'POST',
      headers: { Authorization: 'Bearer old-master-111', 'Content-Type': 'application/json' },
      body: hugeBody
    })
    expect(hugeRes.status).toBe(413)

    // Rotate tokens authenticated with OLD masterToken -> old revoked, new works
    const rotRes = await fetch(`${baseUrl}/bridge/kano/rotate-tokens`, {
      method: 'POST',
      headers: { Authorization: 'Bearer old-master-111', 'Content-Type': 'application/json' },
      body: JSON.stringify({ masterToken: 'new-master-999', canvasToken: 'new-canvas-888' })
    })
    expect(rotRes.status).toBe(200)

    expect(
      (
        await fetch(`${baseUrl}/api/v1/tools`, {
          headers: { Authorization: 'Bearer old-master-111' }
        })
      ).status
    ).toBe(401)
    expect(
      (
        await fetch(`${baseUrl}/api/v1/tools`, {
          headers: { Authorization: 'Bearer new-master-999' }
        })
      ).status
    ).toBe(200)
  })

  it('test_concurrent_stdio_proxy_atomic_lock_convergence', async () => {
    const dir = makeTempDir()
    // Reserve a free port briefly to hand a concrete non-zero port to both concurrent callers
    const probe = http.createServer()
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()))
    const freePort = (probe.address() as { port: number }).port
    await new Promise<void>((resolve) => probe.close(() => resolve()))

    const cfg = loadBridgeConfig([], {
      KANO_BRIDGE_CONFIG_DIR: dir,
      KANO_BRIDGE_PORT: String(freePort),
      KANO_BRIDGE_TOKEN: 'stdio-master-tok',
      KANO_BRIDGE_CANVAS_TOKEN: 'stdio-canvas-tok'
    })

    let spawns = 0
    const spawnInProcess = async () => {
      spawns += 1
      const s = await startBridgeServer(cfg)
      runningServers.push(s)
    }

    const [r1, r2] = await Promise.all([
      ensureDaemonRunning(cfg, { spawnDaemon: spawnInProcess }),
      ensureDaemonRunning(cfg, { spawnDaemon: spawnInProcess })
    ])

    expect(r1.baseUrl).toBe(`http://127.0.0.1:${freePort}`)
    expect(r2.baseUrl).toBe(`http://127.0.0.1:${freePort}`)
    expect(spawns).toBe(1)
  })

  it('test_config_persists_autoReconnect_and_kano_state_syncs_it', async () => {
    const dir = makeTempDir()
    const cfg = loadBridgeConfig([], {
      KANO_BRIDGE_CONFIG_DIR: dir,
      KANO_BRIDGE_PORT: '0',
      KANO_BRIDGE_TOKEN: 'master-ar-1',
      KANO_BRIDGE_CANVAS_TOKEN: 'canvas-ar-2'
    })
    expect(cfg.autoReconnect).toBe(true)

    const srv = await startBridgeServer(cfg)
    runningServers.push(srv)
    const baseUrl = `http://127.0.0.1:${srv.port}`

    // Kano pushes autoReconnect: false -> persists to config.json and exposed in /api/v1/status
    const stateRes = await fetch(`${baseUrl}/bridge/kano/state`, {
      method: 'POST',
      headers: { Authorization: 'Bearer master-ar-1', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kanoVersion: '1.1.5',
        pluginVersion: '0.1.1',
        paused: false,
        allowNoAuth: false,
        autoReconnect: false,
        policy: { ...DEFAULT_POLICY_CONFIG },
        apps: [],
        launchOverrides: {},
        customTools: [],
        updatedAt: new Date().toISOString()
      })
    })
    expect(stateRes.status).toBe(200)

    const statusRes = await fetch(`${baseUrl}/api/v1/status`, {
      headers: { Authorization: 'Bearer master-ar-1' }
    })
    const statusJson = (await statusRes.json()) as { autoReconnect?: boolean }
    expect(statusJson.autoReconnect).toBe(false)

    const reloaded = loadBridgeConfig([], { KANO_BRIDGE_CONFIG_DIR: dir })
    expect(reloaded.autoReconnect).toBe(false)

    // CLI flag overrides persisted setting
    const forcedOn = loadBridgeConfig(['--auto-reconnect'], { KANO_BRIDGE_CONFIG_DIR: dir })
    expect(forcedOn.autoReconnect).toBe(true)
  })

  it('test_stdio_proxy_auto_revives_daemon_when_enabled_and_blocks_when_disabled', async () => {
    const dir = makeTempDir()
    const probe = http.createServer()
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', () => resolve()))
    const freePort = (probe.address() as { port: number }).port
    await new Promise<void>((resolve) => probe.close(() => resolve()))

    const cfg = loadBridgeConfig([], {
      KANO_BRIDGE_CONFIG_DIR: dir,
      KANO_BRIDGE_PORT: String(freePort),
      KANO_BRIDGE_TOKEN: 'revive-master-tok',
      KANO_BRIDGE_CANVAS_TOKEN: 'revive-canvas-tok'
    })
    saveBridgeConfigAtomic(cfg)

    let spawns = 0
    let attempts = 0
    const spawnInProcess = async () => {
      spawns += 1
      const s = await startBridgeServer(cfg)
      runningServers.push(s)
    }

    // First attempt simulates dead daemon ("fetch failed"); autoReconnect=true revives daemon and retries cleanly
    const okRes = await runWithAutoReconnect(
      cfg,
      async () => {
        attempts += 1
        if (attempts === 1) throw new Error('fetch failed')
        return { revived: true }
      },
      { spawnDaemon: spawnInProcess, waitForKanoMs: 0 }
    )
    expect(okRes).toEqual({ revived: true })
    expect(spawns).toBe(1)
    expect(attempts).toBe(2)

    // Now stop the revived server and persist autoReconnect=false -> must NOT spawn, throws KANO_DISCONNECTED
    for (const s of runningServers.splice(0)) await s.close()
    saveBridgeConfigAtomic({ ...cfg, autoReconnect: false })

    spawns = 0
    await expect(
      runWithAutoReconnect(
        cfg,
        async () => {
          throw new Error('fetch failed')
        },
        { spawnDaemon: spawnInProcess, waitForKanoMs: 0 }
      )
    ).rejects.toMatchObject({ code: 'KANO_DISCONNECTED' })
    expect(spawns).toBe(0)
  })
})
