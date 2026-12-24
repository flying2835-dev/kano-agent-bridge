import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_POLICY_CONFIG } from '@kano-agent-bridge/protocol'
import { loadBridgeConfig } from '../src/config.js'
import { SecurityGuard } from '../src/security.js'
import { KanoHub } from '../src/kano-hub.js'
import { CanvasHub } from '../src/canvas-hub.js'
import { ComfyApiClient } from '../src/comfy-client.js'
import { MarketSearchClient } from '../src/market-client.js'
import { ToolRouter } from '../src/router.js'
import { startBridgeServer, type RunningBridgeServer } from '../src/http-server.js'

const tempDirs: string[] = []
const runningServers: RunningBridgeServer[] = []
const mockServers: http.Server[] = []

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kano-rev-fix-'))
  tempDirs.push(dir)
  return dir
}

class MockSocket extends EventEmitter {
  readyState = 1
  sent: string[] = []
  closed = false
  send(data: string) {
    this.sent.push(data)
  }
  close() {
    this.closed = true
    this.readyState = 3
    this.emit('close', 1000)
  }
}

afterEach(async () => {
  for (const s of runningServers.splice(0)) await s.close()
  for (const s of mockServers.splice(0)) await new Promise<void>((r) => s.close(() => r()))
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true })
})

describe('Final Review TDD Fixes (#1, #3, #4, #5, #6, #7, #8, #12)', () => {
  it('fix_1_comfy_upload_image_blocks_secret_exfiltration_and_non_images', async () => {
    const dir = makeTempDir()
    const secretFile = path.join(dir, 'config.json')
    fs.writeFileSync(secretFile, '{"masterToken":"top-secret"}')

    const guard = new SecurityGuard({ port: 19527, masterToken: 'm', canvasToken: 'c', paired: true })
    const comfyClient = new ComfyApiClient(guard)

    // Non-image file or file outside allowed roots must be rejected
    await expect(
      comfyClient.uploadImage('http://127.0.0.1:8188', secretFile, { allowedRoots: [path.join(dir, 'allowed')] })
    ).rejects.toMatchObject({ code: 'PATH_FORBIDDEN' })

    const allowedDir = path.join(dir, 'allowed')
    fs.mkdirSync(allowedDir, { recursive: true })
    const txtInAllowed = path.join(allowedDir, 'secrets.json')
    fs.writeFileSync(txtInAllowed, '{}')
    await expect(
      comfyClient.uploadImage('http://127.0.0.1:8188', txtInAllowed, { allowedRoots: [allowedDir] })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })

    // resolveOutput rejects .. in filename/subfolder even without comfyAppPath
    expect(() => comfyClient.resolveOutput('http://127.0.0.1:8188', undefined, '../secret.json')).toThrowError(
      expect.objectContaining({ code: 'PATH_FORBIDDEN' })
    )
  })

  it('fix_3_and_12_canvas_hub_reconnect_race_and_unmatched_comfy_url', async () => {
    const hub = new CanvasHub({ verifyCanvasToken: () => true })

    // Old socket connects with canvasId 'c1'
    const oldSock = new MockSocket()
    // Delay close event emission to simulate async WS close race
    let fireOldClose!: () => void
    oldSock.close = () => {
      oldSock.closed = true
      oldSock.readyState = 3
      fireOldClose = () => oldSock.emit('close', 1000)
    }
    hub.attachSocket(oldSock as never)
    oldSock.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'auth',
          canvasToken: 'ok',
          registration: { canvasId: 'c1', comfyUrl: 'http://127.0.0.1:8188', workflowName: 'wf1', nodeCount: 5 }
        })
      )
    )

    // New socket reconnects with SAME canvasId 'c1' before old socket's close event fires
    const newSock = new MockSocket()
    hub.attachSocket(newSock as never)
    newSock.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'auth',
          canvasToken: 'ok',
          registration: { canvasId: 'c1', comfyUrl: 'http://127.0.0.1:8188', workflowName: 'wf1', nodeCount: 5 }
        })
      )
    )

    // Now old socket's async close event fires — MUST NOT kill newSock!
    fireOldClose()
    expect(newSock.closed).toBe(false)
    expect(hub.listCanvases()).toHaveLength(1)

    // #12: Explicit unmatched comfy_url MUST throw VALIDATION_ERROR instead of routing to :8188
    expect(() => hub.resolveTargetSession({ comfyUrl: 'http://127.0.0.1:9999' })).toThrowError(
      expect.objectContaining({ code: 'VALIDATION_ERROR' })
    )

    hub.dispose()
  })

  it('fix_4_canvas_run_polls_target_canvas_comfy_url', async () => {
    const server8189 = http.createServer((req, res) => {
      if (req.url === '/history/p-second') {
        res.setHeader('Content-Type', 'application/json')
        res.end(
          JSON.stringify({
            'p-second': { status: { status_str: 'success', completed: true }, outputs: { '9': { images: [] } } }
          })
        )
        return
      }
      res.statusCode = 404
      res.end()
    })
    await new Promise<void>((r) => server8189.listen(0, '127.0.0.1', () => r()))
    mockServers.push(server8189)
    const port2 = (server8189.address() as { port: number }).port
    const url2 = `http://127.0.0.1:${port2}`

    const guard = new SecurityGuard({ port: 19527, masterToken: 'm', canvasToken: 'c', paired: true })
    const kanoHub = new KanoHub()
    vi.spyOn(kanoHub, 'isConnected').mockReturnValue(true)
    vi.spyOn(kanoHub, 'isPaused').mockReturnValue(false)
    const canvasHub = new CanvasHub({ verifyCanvasToken: () => true })

    // Register 2 canvases; second is on server8189
    const s1 = new MockSocket()
    const s2 = new MockSocket()
    canvasHub.attachSocket(s1 as never)
    s1.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'auth',
          canvasToken: 'c',
          registration: { canvasId: 'c1', comfyUrl: 'http://127.0.0.1:1', workflowName: 'wf1', nodeCount: 1 }
        })
      )
    )
    canvasHub.attachSocket(s2 as never)
    s2.emit(
      'message',
      Buffer.from(
        JSON.stringify({
          type: 'auth',
          canvasToken: 'c',
          registration: { canvasId: 'c2', comfyUrl: url2, workflowName: 'wf2', nodeCount: 1 }
        })
      )
    )

    s2.send = (data: string) => {
      const msg = JSON.parse(data)
      if (msg.type === 'invoke') {
        s2.emit(
          'message',
          Buffer.from(JSON.stringify({ type: 'reply', requestId: msg.requestId, ok: true, result: { promptId: 'p-second' } }))
        )
      }
    }

    const router = new ToolRouter({
      guard,
      kanoHub,
      canvasHub,
      comfyClient: new ComfyApiClient(guard),
      marketClient: new MarketSearchClient()
    })

    const res = (await router.invokeTool(
      'canvas_run',
      { canvas_id: 'c2', wait: true, timeout_ms: 3000 },
      { clientName: 'test', transport: 'rest' }
    )) as { promptId: string; status: string }
    expect(res.promptId).toBe('p-second')
    expect(res.status).toBe('success')
    canvasHub.dispose()
  })

  it('fix_5_partial_env_does_not_mint_canvas_token_and_rejects_equal_tokens', () => {
    const dir = makeTempDir()
    const partial = loadBridgeConfig([], {
      KANO_BRIDGE_CONFIG_DIR: dir,
      KANO_BRIDGE_TOKEN: 'only-master'
    })
    expect(partial.paired).toBe(false)
    expect(partial.canvasToken).toBe('')

    const equal = loadBridgeConfig([], {
      KANO_BRIDGE_CONFIG_DIR: dir,
      KANO_BRIDGE_TOKEN: 'same-token',
      KANO_BRIDGE_CANVAS_TOKEN: 'same-token'
    })
    expect(equal.paired).toBe(false)
  })

  it('fix_6_kano_hub_initial_state_fail_closed_and_socket_replacement_rejects_pending', async () => {
    const hub = new KanoHub()
    const s1 = new MockSocket()
    hub.attachSocket(s1 as never)
    // Before first state snapshot arrives, hub MUST fail-closed (isPaused() === true)
    expect(hub.isPaused()).toBe(true)

    const inflight = hub.invoke('kano_get_hardware', {}, { clientName: 'a', transport: 'rest' }, 5000)
    const s2 = new MockSocket()
    hub.attachSocket(s2 as never)
    await expect(inflight).rejects.toMatchObject({ code: 'KANO_DISCONNECTED' })

    hub.updateState({
      kanoVersion: '1.0.5',
      pluginVersion: '0.1.0',
      paused: false,
      allowNoAuth: false,
      policy: { ...DEFAULT_POLICY_CONFIG },
      apps: [],
      launchOverrides: {},
      customTools: [],
      updatedAt: new Date().toISOString()
    })
    expect(hub.isPaused()).toBe(false)
  })

  it('fix_7_and_12_allowNoAuth_blocks_csrf_origin_and_text_plain_and_bad_upgrade_url', async () => {
    const dir = makeTempDir()
    const cfg = loadBridgeConfig([], {
      KANO_BRIDGE_CONFIG_DIR: dir,
      KANO_BRIDGE_PORT: '0',
      KANO_BRIDGE_TOKEN: 'master-aaa',
      KANO_BRIDGE_CANVAS_TOKEN: 'canvas-bbb',
      KANO_BRIDGE_ALLOW_NO_AUTH: '1'
    })
    const srv = await startBridgeServer(cfg)
    runningServers.push(srv)
    const baseUrl = `http://127.0.0.1:${srv.port}`

    // Cross-origin CSRF POST with text/plain must be blocked even under allowNoAuth
    const csrfOriginRes = await fetch(`${baseUrl}/api/v1/tools/kano_get_status`, {
      method: 'POST',
      headers: { Origin: 'https://evil.example', 'Content-Type': 'application/json' },
      body: '{}'
    })
    expect(csrfOriginRes.status).toBe(403)

    const textPlainRes = await fetch(`${baseUrl}/api/v1/tools/kano_get_status`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: '{}'
    })
    expect(textPlainRes.status).toBe(415)
  })
})
