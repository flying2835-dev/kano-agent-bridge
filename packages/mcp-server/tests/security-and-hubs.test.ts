import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BridgeError, DEFAULT_POLICY_CONFIG } from '@kano-agent-bridge/protocol'
import { loadBridgeConfig, saveBridgeConfigAtomic } from '../src/config.js'
import { SecurityGuard } from '../src/security.js'
import { KanoHub } from '../src/kano-hub.js'
import { CanvasHub } from '../src/canvas-hub.js'

const tempDirs: string[] = []
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kano-bridge-test-'))
  tempDirs.push(dir)
  return dir
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

class MockSocket extends EventEmitter {
  readyState = 1
  sent: string[] = []
  closed = false
  closeCode?: number
  closeReason?: string

  send(data: string) {
    this.sent.push(data)
  }
  close(code?: number, reason?: string) {
    this.closed = true
    this.readyState = 3
    this.closeCode = code
    this.closeReason = reason
    this.emit('close', code ?? 1000)
  }
}

describe('Task 3: SSOT config, security guard, and Kano/Canvas hubs', () => {
  it('test_daemon_unpaired_without_kano_tokens', () => {
    const dir = makeTempDir()
    const unpaired = loadBridgeConfig([], { KANO_BRIDGE_CONFIG_DIR: dir })
    expect(unpaired.paired).toBe(false)
    expect(unpaired.masterToken).toBe('')
    expect(unpaired.canvasToken).toBe('')

    const paired = loadBridgeConfig([], {
      KANO_BRIDGE_CONFIG_DIR: dir,
      KANO_BRIDGE_PORT: '19529',
      KANO_BRIDGE_TOKEN: 'master-from-kano-123',
      KANO_BRIDGE_CANVAS_TOKEN: 'canvas-from-kano-456'
    })
    expect(paired.paired).toBe(true)
    expect(paired.port).toBe(19529)
    expect(paired.masterToken).toBe('master-from-kano-123')
    expect(paired.canvasToken).toBe('canvas-from-kano-456')

    saveBridgeConfigAtomic(paired)
    const reloaded = loadBridgeConfig([], { KANO_BRIDGE_CONFIG_DIR: dir })
    expect(reloaded.paired).toBe(true)
    expect(reloaded.masterToken).toBe('master-from-kano-123')
    expect(reloaded.canvasToken).toBe('canvas-from-kano-456')
  })

  it('test_host_check_blocks_dns_rebinding_and_allows_ipv6', () => {
    const guard = new SecurityGuard({
      port: 19527,
      masterToken: 'm-secret',
      canvasToken: 'c-secret',
      paired: true
    })

    expect(() => guard.assertValidHost('127.0.0.1:19527')).not.toThrow()
    expect(() => guard.assertValidHost('localhost:19527')).not.toThrow()
    expect(() => guard.assertValidHost('[::1]:19527')).not.toThrow()
    expect(() => guard.assertValidHost('evil.com:19527')).toThrowError(BridgeError)
    try {
      guard.assertValidHost('evil.com:19527')
    } catch (err) {
      expect((err as BridgeError).code).toBe('HOST_FORBIDDEN')
    }
  })

  it('test_canvas_token_rejected_on_master_endpoints_and_allowNoAuth_boundaries', () => {
    const guard = new SecurityGuard({
      port: 19527,
      masterToken: 'm-secret-xyz',
      canvasToken: 'c-secret-xyz',
      paired: true
    })

    expect(() =>
      guard.assertMasterAuth({ authorization: 'Bearer m-secret-xyz' })
    ).not.toThrow()

    expect(() =>
      guard.assertMasterAuth({ authorization: 'Bearer c-secret-xyz' })
    ).toThrowError(BridgeError)

    expect(() => guard.assertValidCanvasOrigin('http://127.0.0.1:8188')).not.toThrow()
    expect(() => guard.assertValidCanvasOrigin('http://localhost:8188')).not.toThrow()
    expect(() => guard.assertValidCanvasOrigin('http://[::1]:8188')).not.toThrow()
    expect(() => guard.assertValidCanvasOrigin(undefined)).not.toThrow()
    expect(() => guard.assertValidCanvasOrigin('https://evil.example')).toThrowError(BridgeError)

    const noAuthGuard = new SecurityGuard({
      port: 19527,
      masterToken: 'm-secret-xyz',
      canvasToken: 'c-secret-xyz',
      paired: true,
      allowNoAuth: true
    })
    // allowNoAuth relaxes Bearer on MCP/REST, NEVER Host/Origin/Pause
    expect(() => noAuthGuard.assertMasterAuth({})).not.toThrow()
    expect(() => noAuthGuard.assertValidHost('evil.com:19527')).toThrowError(BridgeError)
    expect(() => noAuthGuard.assertValidCanvasOrigin('https://evil.example')).toThrowError(BridgeError)
    expect(() =>
      noAuthGuard.assertExecutionAllowed('canvas_set_widgets', {}, { kanoConnected: true, kanoPaused: true })
    ).toThrowError(BridgeError)
  })

  it('test_ssrf_and_path_traversal_blocked', () => {
    const guard = new SecurityGuard({
      port: 19527,
      masterToken: 'm-secret',
      canvasToken: 'c-secret',
      paired: true
    })

    expect(() => guard.assertAllowedComfyUrl('http://127.0.0.1:8188')).not.toThrow()
    expect(() => guard.assertAllowedComfyUrl('http://localhost:8188')).not.toThrow()
    expect(() => guard.assertAllowedComfyUrl('http://[::1]:8188')).not.toThrow()
    expect(() => guard.assertAllowedComfyUrl('http://169.254.169.254/latest')).toThrowError(BridgeError)
    expect(() => guard.assertAllowedComfyUrl('http://192.168.1.10:8188')).toThrowError(BridgeError)

    const root = makeTempDir()
    const okTarget = path.join(root, 'models', 'loras')
    expect(() => guard.assertPathWithinRoots(okTarget, [root])).not.toThrow()
    expect(() => guard.assertPathWithinRoots(path.join(root, '..', '..', 'Windows'), [root])).toThrowError(
      BridgeError
    )
  })

  it('test_fail_closed_when_kano_paused_or_disconnected_and_headless_flag', () => {
    const guard = new SecurityGuard({
      port: 19527,
      masterToken: 'm-secret',
      canvasToken: 'c-secret',
      paired: true
    })

    // Read-only status allowed
    expect(() =>
      guard.assertExecutionAllowed('kano_get_status', {}, { kanoConnected: false, kanoPaused: false })
    ).not.toThrow()

    // Mutating blocked when Kano disconnected
    expect(() =>
      guard.assertExecutionAllowed('canvas_set_widgets', {}, { kanoConnected: false, kanoPaused: false })
    ).toThrowError(expect.objectContaining({ code: 'KANO_DISCONNECTED' }))

    // Mutating blocked when Kano paused
    expect(() =>
      guard.assertExecutionAllowed('comfy_run_api_workflow', {}, { kanoConnected: true, kanoPaused: true })
    ).toThrowError(expect.objectContaining({ code: 'BRIDGE_PAUSED' }))

    const headlessGuard = new SecurityGuard({
      port: 19527,
      masterToken: 'm-secret',
      canvasToken: 'c-secret',
      paired: true,
      allowHeadlessWithoutKano: true
    })
    // Non-destructive canvas/comfy allowed when disconnected in headless mode
    expect(() =>
      headlessGuard.assertExecutionAllowed('canvas_set_widgets', {}, { kanoConnected: false, kanoPaused: false })
    ).not.toThrow()
    // Destructive clear still blocked when disconnected
    expect(() =>
      headlessGuard.assertExecutionAllowed(
        'canvas_workflow',
        { action: 'clear' },
        { kanoConnected: false, kanoPaused: false }
      )
    ).toThrowError(expect.objectContaining({ code: 'KANO_DISCONNECTED' }))
    // Connected + paused STILL blocks even with headless flag
    expect(() =>
      headlessGuard.assertExecutionAllowed('canvas_set_widgets', {}, { kanoConnected: true, kanoPaused: true })
    ).toThrowError(expect.objectContaining({ code: 'BRIDGE_PAUSED' }))
  })

  it('test_kano_hub_rejects_inflight_on_disconnect', async () => {
    const hub = new KanoHub()
    const sock = new MockSocket()
    hub.attachSocket(sock as never)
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

    const pending = hub.invoke(
      'kano_get_hardware',
      {},
      { clientName: 'antigravity', transport: 'mcp-http' },
      5000
    )
    expect(sock.sent).toHaveLength(1)
    sock.close()

    await expect(pending).rejects.toMatchObject({ code: 'KANO_DISCONNECTED' })
  })

  it('test_canvas_hub_first_frame_auth_multi_canvas_ambiguity_and_heartbeat_ttl', async () => {
    vi.useFakeTimers()
    try {
      const hub = new CanvasHub({
        verifyCanvasToken: (tok) => tok === 'good-canvas-tok',
        authTimeoutMs: 5000,
        heartbeatIntervalMs: 1000,
        heartbeatTtlMs: 2500
      })

      // Unauthenticated socket gets closed on bad first frame
      const badSock = new MockSocket()
      hub.attachSocket(badSock as never)
      badSock.emit('message', Buffer.from(JSON.stringify({ type: 'auth', canvasToken: 'wrong' })))
      expect(badSock.closed).toBe(true)

      // Connect two valid canvases
      const s1 = new MockSocket()
      hub.attachSocket(s1 as never)
      s1.emit(
        'message',
        Buffer.from(
          JSON.stringify({
            type: 'auth',
            canvasToken: 'good-canvas-tok',
            registration: {
              canvasId: 'c1',
              comfyUrl: 'http://127.0.0.1:8188',
              workflowName: 'wf1.json',
              nodeCount: 10
            }
          })
        )
      )

      // Single canvas auto-routes
      const p1 = hub.invoke('canvas_status', {}, undefined, 5000)
      const sent1 = JSON.parse(s1.sent[s1.sent.length - 1]!)
      s1.emit('message', Buffer.from(JSON.stringify({ type: 'reply', requestId: sent1.requestId, ok: true, result: { ok: 1 } })))
      await expect(p1).resolves.toEqual({ ok: 1 })

      // Connect second canvas
      const s2 = new MockSocket()
      hub.attachSocket(s2 as never)
      s2.emit(
        'message',
        Buffer.from(
          JSON.stringify({
            type: 'auth',
            canvasToken: 'good-canvas-tok',
            registration: {
              canvasId: 'c2',
              comfyUrl: 'http://127.0.0.1:8189',
              workflowName: 'wf2.json',
              nodeCount: 20
            }
          })
        )
      )
      expect(hub.listCanvases()).toHaveLength(2)

      // Omitting canvas_id when 2 canvases exist throws VALIDATION_ERROR listing IDs
      await expect(hub.invoke('canvas_status', {}, undefined, 5000)).rejects.toMatchObject({
        code: 'VALIDATION_ERROR'
      })

      // Explicit canvas_id succeeds
      const p2 = hub.invoke('canvas_status', {}, { canvasId: 'c2' }, 5000)
      const sent2 = JSON.parse(s2.sent[s2.sent.length - 1]!)
      s2.emit('message', Buffer.from(JSON.stringify({ type: 'reply', requestId: sent2.requestId, ok: true, result: { id: 'c2' } })))
      await expect(p2).resolves.toEqual({ id: 'c2' })

      // Heartbeat TTL evicts silent zombies (keep s1 alive with pong, let s2 expire)
      vi.advanceTimersByTime(1500)
      s1.emit('message', Buffer.from(JSON.stringify({ type: 'pong' })))
      vi.advanceTimersByTime(1500)
      expect(hub.listCanvases().map((c) => c.canvasId)).toEqual(['c1'])
      expect(s2.closed).toBe(true)

      hub.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})
