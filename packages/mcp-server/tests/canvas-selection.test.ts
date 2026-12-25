import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import {
  BridgeError,
  DEFAULT_POLICY_CONFIG,
  type CanvasSelectionPolicy
} from '@kano-agent-bridge/protocol'
import { CanvasHub } from '../src/canvas-hub.js'
import { KanoHub } from '../src/kano-hub.js'
import { SecurityGuard } from '../src/security.js'
import { ComfyApiClient } from '../src/comfy-client.js'
import { MarketSearchClient } from '../src/market-client.js'
import { ToolRouter } from '../src/router.js'

class MockSocket extends EventEmitter {
  readyState = 1
  sent: string[] = []
  send(data: string) {
    this.sent.push(data)
  }
  close() {
    this.readyState = 3
    this.emit('close', 1000)
  }
}

function attachMultiTabCanvas(
  hub: CanvasHub,
  canvasId: string,
  comfyUrl: string,
  openWorkflows?: Array<{ path: string; name: string; isActive: boolean; nodeCount?: number }>
) {
  const ws = new MockSocket()
  hub.attachSocket(ws as never)
  ws.emit(
    'message',
    JSON.stringify({
      type: 'auth',
      canvasToken: 'c-tok',
      registration: {
        canvasId,
        comfyUrl,
        workflowName: openWorkflows?.find((w) => w.isActive)?.name ?? 'SingleFlow',
        nodeCount: openWorkflows?.find((w) => w.isActive)?.nodeCount ?? 10,
        activeWorkflowPath: openWorkflows?.find((w) => w.isActive)?.path,
        ...(openWorkflows ? { openWorkflows } : {})
      }
    })
  )
  return ws
}

describe('Task 3: Multi-canvas selection policy and authorization enforcement', () => {
  it('enforces_active_only_default_for_multi_tab_window_without_leaking_unauthorized_tabs', async () => {
    const hub = new CanvasHub({ verifyCanvasToken: (t) => t === 'c-tok' })
    const ws = attachMultiTabCanvas(hub, 'canvas-1', 'http://127.0.0.1:8188', [
      { path: 'workflows/MainGen.json', name: 'MainGen', isActive: true, nodeCount: 95 },
      { path: 'workflows/SecretDraft.json', name: 'SecretDraft', isActive: false, nodeCount: 12 }
    ])

    expect(hub.listAllSelectableCanvases()).toHaveLength(2)
    const authorized = hub.listAuthorizedCanvases()
    expect(authorized).toHaveLength(1)
    expect(authorized[0]?.targetId).toBe('canvas-1::workflows/MainGen.json')

    // Calling without canvas_id automatically resolves the sole authorized active tab
    const okPromise = hub.invoke('canvas_outline', {})
    const sentInvoke = JSON.parse(ws.sent[ws.sent.length - 1]!) as Record<string, unknown>
    expect(sentInvoke.workflowPath).toBe('workflows/MainGen.json')
    ws.emit('message', JSON.stringify({ type: 'reply', requestId: sentInvoke.requestId, ok: true, result: { ok: true } }))
    await expect(okPromise).resolves.toEqual({ ok: true })

    // Explicitly requesting unauthorized background tab -> PERMISSION_DENIED and zero leak of SecretDraft
    await expect(
      hub.invoke('canvas_outline', {}, { canvasId: 'canvas-1::workflows/SecretDraft.json' })
    ).rejects.toSatisfy((err: unknown) => {
      if (!(err instanceof BridgeError)) return false
      expect(err.code).toBe('USER_DENIED')
      expect(JSON.stringify(err.details ?? {})).not.toContain('SecretDraft')
      return true
    })

    hub.dispose()
  })

  it('allows_custom_multi_tab_and_multi_window_selection_and_forwards_workflowPath', async () => {
    let policy: CanvasSelectionPolicy = {
      mode: 'custom',
      allowedTargetIds: ['canvas-1::workflows/Upscale.json', 'canvas-2']
    }
    const hub = new CanvasHub({
      verifyCanvasToken: (t) => t === 'c-tok',
      getCanvasSelection: () => policy
    })

    const ws1 = attachMultiTabCanvas(hub, 'canvas-1', 'http://127.0.0.1:8188', [
      { path: 'workflows/MainGen.json', name: 'MainGen', isActive: true, nodeCount: 95 },
      { path: 'workflows/Upscale.json', name: 'Upscale', isActive: false, nodeCount: 24 }
    ])
    attachMultiTabCanvas(hub, 'canvas-2', 'http://127.0.0.1:8189')

    const authorized = hub.listAuthorizedCanvases()
    expect(authorized.map((c) => c.targetId)).toEqual(['canvas-1::workflows/Upscale.json', 'canvas-2'])

    // Ambiguous call without canvas_id lists ONLY the 2 authorized canvases (never MainGen)
    await expect(hub.invoke('canvas_outline', {})).rejects.toSatisfy((err: unknown) => {
      if (!(err instanceof BridgeError)) return false
      expect(err.code).toBe('VALIDATION_ERROR')
      expect(JSON.stringify(err.details ?? {})).not.toContain('MainGen')
      expect(JSON.stringify(err.details ?? {})).toContain('Upscale')
      return true
    })

    // Targeting background tab in window 1 forwards workflowPath
    const call1 = hub.invoke('canvas_outline', {}, { canvasId: 'canvas-1::workflows/Upscale.json' })
    const sent1 = JSON.parse(ws1.sent[ws1.sent.length - 1]!) as Record<string, unknown>
    expect(sent1.workflowPath).toBe('workflows/Upscale.json')
    ws1.emit('message', JSON.stringify({ type: 'reply', requestId: sent1.requestId, ok: true, result: { tab: 'upscale' } }))
    await expect(call1).resolves.toEqual({ tab: 'upscale' })

    // Bare canvas-1 also resolves cleanly when only 1 tab in canvas-1 is authorized
    const call2 = hub.invoke('canvas_outline', {}, { canvasId: 'canvas-1' })
    const sent2 = JSON.parse(ws1.sent[ws1.sent.length - 1]!) as Record<string, unknown>
    expect(sent2.workflowPath).toBe('workflows/Upscale.json')
    ws1.emit('message', JSON.stringify({ type: 'reply', requestId: sent2.requestId, ok: true, result: { tab: 'bare' } }))
    await expect(call2).resolves.toEqual({ tab: 'bare' })

    hub.dispose()
  })

  it('blocks_all_canvases_in_none_mode_and_hides_unauthorized_in_router_status', async () => {
    const guard = new SecurityGuard({
      port: 19527,
      masterToken: 'm-tok',
      canvasToken: 'c-tok',
      paired: true
    })
    const kanoHub = new KanoHub()
    const kanoWs = new MockSocket()
    kanoHub.attachSocket(kanoWs as never)
    kanoHub.updateState({
      kanoVersion: '1.1.2',
      pluginVersion: '0.1.0',
      paused: false,
      allowNoAuth: false,
      policy: { ...DEFAULT_POLICY_CONFIG },
      apps: [],
      launchOverrides: {},
      customTools: [],
      canvasSelection: { mode: 'none', allowedTargetIds: [] },
      updatedAt: new Date().toISOString()
    })

    const canvasHub = new CanvasHub({
      verifyCanvasToken: (t) => t === 'c-tok',
      getCanvasSelection: () => kanoHub.getState()?.canvasSelection
    })
    attachMultiTabCanvas(canvasHub, 'canvas-1', 'http://127.0.0.1:8188', [
      { path: 'workflows/PrivateWork.json', name: 'PrivateWork', isActive: true, nodeCount: 40 }
    ])

    const router = new ToolRouter({
      guard,
      kanoHub,
      canvasHub,
      comfyClient: new ComfyApiClient(guard),
      marketClient: new MarketSearchClient()
    })

    const status = (await router.invokeTool('canvas_status', {}, { clientName: 'test', transport: 'mcp-http' })) as Record<
      string,
      unknown
    >
    expect(status.connected).toBe(false)
    expect(status.canvases).toEqual([])
    expect(JSON.stringify(status)).not.toContain('PrivateWork')

    const detailed = router.getDetailedStatusSnapshot()
    expect(detailed.canvases).toEqual([])
    expect(JSON.stringify(detailed)).not.toContain('PrivateWork')

    await expect(
      router.invokeTool('canvas_outline', {}, { clientName: 'test', transport: 'mcp-http' })
    ).rejects.toMatchObject({ code: 'USER_DENIED' })

    canvasHub.dispose()
  })

  it('accepts_live_state_message_for_tab_changes', () => {
    const hub = new CanvasHub({ verifyCanvasToken: (t) => t === 'c-tok' })
    const ws = attachMultiTabCanvas(hub, 'canvas-1', 'http://127.0.0.1:8188', [
      { path: 'workflows/A.json', name: 'A', isActive: true, nodeCount: 5 }
    ])
    expect(hub.listAllSelectableCanvases()).toHaveLength(1)

    ws.emit(
      'message',
      JSON.stringify({
        type: 'state',
        registration: {
          canvasId: 'canvas-1',
          comfyUrl: 'http://127.0.0.1:8188',
          workflowName: 'B',
          nodeCount: 15,
          activeWorkflowPath: 'workflows/B.json',
          openWorkflows: [
            { path: 'workflows/A.json', name: 'A', isActive: false, nodeCount: 5 },
            { path: 'workflows/B.json', name: 'B', isActive: true, nodeCount: 15 }
          ]
        }
      })
    )

    const all = hub.listAllSelectableCanvases()
    expect(all).toHaveLength(2)
    expect(all.filter((c) => c.authorized).map((c) => c.targetId)).toEqual(['canvas-1::workflows/B.json'])
    hub.dispose()
  })
})
