import { describe, expect, it, vi } from 'vitest'
import { createMockPluginApi } from '@syncshio/kano-plugin-sdk/testing'
import { createBridgeStore } from '../src/state/bridge-store.js'
import { evaluateAndConfirmPolicy } from '../src/core/policy-gate.js'
import { createLaunchOverridesParticipant } from '../src/core/launch-overrides.js'
import { createAgentBridgeService } from '../src/core/service.js'

describe('Task 6: Kano plugin SSOT dual-token store, TOCTOU-safe policy gate, launch overrides, and service', () => {
  it('test_first_activation_mints_distinct_ssot_tokens', async () => {
    const mock = createMockPluginApi({ pluginId: 'agent-bridge' })
    const store1 = createBridgeStore(mock.api)
    await store1.init()

    expect(store1.state.masterToken).toMatch(/^[a-f0-9]{64}$/)
    expect(store1.state.canvasToken).toMatch(/^[a-f0-9]{64}$/)
    expect(store1.state.masterToken).not.toBe(store1.state.canvasToken)

    // Re-activating reloads identical SSOT tokens from api.storage
    const store2 = createBridgeStore(mock.api)
    await store2.init()
    expect(store2.state.masterToken).toBe(store1.state.masterToken)
    expect(store2.state.canvasToken).toBe(store1.state.canvasToken)

    // Rotating replaces both with fresh distinct tokens
    const oldMaster = store1.state.masterToken
    const oldCanvas = store1.state.canvasToken
    const rotated = await store1.rotateTokens()
    expect(rotated.masterToken).not.toBe(oldMaster)
    expect(rotated.canvasToken).not.toBe(oldCanvas)
    expect(rotated.masterToken).not.toBe(rotated.canvasToken)
  })

  it('test_policy_gate_eliminates_toctou_when_paused_during_confirm', async () => {
    const mock = createMockPluginApi({ pluginId: 'agent-bridge' })
    const store = createBridgeStore(mock.api)
    await store.init()
    store.state.bridgeConnected = true

    // Deferred confirm dialog: user pauses master switch WHILE dialog is open, then resolves confirm=true
    let resolveConfirm!: (v: boolean) => void
    mock.api.ui.confirm = vi.fn(
      () =>
        new Promise<boolean>((resolve) => {
          resolveConfirm = resolve
        })
    )

    const pending = evaluateAndConfirmPolicy(
      mock.api,
      store,
      'kano_download_model',
      { url: 'https://huggingface.co/model.safetensors' },
      { clientName: 'antigravity', transport: 'mcp-http' },
      { confirmTimeoutMs: 5000 }
    )

    // Flip pause mid-flight
    await store.setPaused(true)
    resolveConfirm(true)

    await expect(pending).rejects.toMatchObject({ code: 'BRIDGE_PAUSED' })

    // Unpause & test deny policy
    await store.setPaused(false)
    await store.setPolicy('download_model', 'deny')
    await expect(
      evaluateAndConfirmPolicy(
        mock.api,
        store,
        'kano_download_model',
        { url: 'https://huggingface.co/model.safetensors' },
        { clientName: 'antigravity', transport: 'mcp-http' }
      )
    ).rejects.toMatchObject({ code: 'USER_DENIED' })

    // Allow policy bypasses confirm dialog
    await store.setPolicy('download_model', 'allow')
    await expect(
      evaluateAndConfirmPolicy(
        mock.api,
        store,
        'kano_download_model',
        { url: 'https://huggingface.co/model.safetensors' },
        { clientName: 'antigravity', transport: 'mcp-http' }
      )
    ).resolves.toBeUndefined()

    // Confirm timeout rejects with USER_DENIED
    await store.setPolicy('download_model', 'confirm')
    mock.api.ui.confirm = vi.fn(() => new Promise<boolean>(() => {}))
    await expect(
      evaluateAndConfirmPolicy(
        mock.api,
        store,
        'kano_download_model',
        { url: 'https://huggingface.co/model.safetensors' },
        { clientName: 'antigravity', transport: 'mcp-http' },
        { confirmTimeoutMs: 30 }
      )
    ).rejects.toMatchObject({ code: 'USER_DENIED' })
  })

  it('test_launch_participant_merges_and_removes_args_and_env', async () => {
    const mock = createMockPluginApi({ pluginId: 'agent-bridge' })
    const store = createBridgeStore(mock.api)
    await store.init()

    await store.setLaunchOverrides('comfy-1', {
      extraArgs: ['--lowvram', '--preview-method', 'auto'],
      removeArgs: ['--highvram'],
      env: { PYTORCH_CUDA_ALLOC_CONF: 'expandable_segments:True' }
    })

    const participant = createLaunchOverridesParticipant(store)
    const logs: string[] = []
    const draft = {
      command: 'python',
      args: ['main.py', '--highvram', '--port', '8188'],
      env: { EXISTING: '1' } as Record<string, string>,
      cwd: 'E:/ComfyUI'
    }

    await participant.afterCompile!(
      {
        appId: 'comfy-1',
        log: (_src: string, msg: string) => logs.push(msg)
      } as never,
      draft as never
    )

    expect(draft.args).toEqual(['main.py', '--port', '8188', '--lowvram', '--preview-method', 'auto'])
    expect(draft.env).toEqual({
      EXISTING: '1',
      PYTORCH_CUDA_ALLOC_CONF: 'expandable_segments:True'
    })
    expect(logs.some((l) => l.includes('--lowvram'))).toBe(true)
  })

  it('test_cross_plugin_service_register_and_dispose', async () => {
    const mock = createMockPluginApi({ pluginId: 'agent-bridge' })
    const store = createBridgeStore(mock.api)
    await store.init()

    const service = createAgentBridgeService(store)
    const reg = service.registerTool(
      {
        name: 'custom_upscale_batch',
        description: 'Custom plugin tool',
        pluginId: 'other-plugin',
        mutating: false,
        inputSchema: { type: 'object', properties: {} }
      },
      async (args) => ({ echoed: args })
    )

    expect(store.listCustomTools()).toHaveLength(1)
    expect(store.listCustomTools()[0]?.name).toBe('custom_upscale_batch')
    await expect(store.invokeCustomTool('custom_upscale_batch', { count: 2 })).resolves.toEqual({
      echoed: { count: 2 }
    })

    reg.dispose()
    expect(store.listCustomTools()).toHaveLength(0)
  })

  it('test_canvas_selection_persistence_toggle_and_closed_tab_reconciliation', async () => {
    const mock = createMockPluginApi({ pluginId: 'agent-bridge' })
    const store = createBridgeStore(mock.api)
    await store.init()

    expect(store.state.canvasSelection).toEqual({ mode: 'active_only', allowedTargetIds: [] })

    const openTabs = [
      {
        targetId: 'canvas-1::workflows/Main.json',
        canvasId: 'canvas-1',
        comfyUrl: 'http://127.0.0.1:8188',
        workflowPath: 'workflows/Main.json',
        workflowName: 'Main',
        nodeCount: 95,
        isActiveTab: true,
        authorized: true
      },
      {
        targetId: 'canvas-1::workflows/Upscale.json',
        canvasId: 'canvas-1',
        comfyUrl: 'http://127.0.0.1:8188',
        workflowPath: 'workflows/Upscale.json',
        workflowName: 'Upscale',
        nodeCount: 24,
        isActiveTab: false,
        authorized: false
      }
    ]
    store.reconcileSelectableCanvases(openTabs)

    // In active_only, toggling background tab on switches to custom with [Main, Upscale]
    await store.toggleCanvasTarget('canvas-1::workflows/Upscale.json')
    expect(store.state.canvasSelection.mode).toBe('custom')
    expect(store.state.canvasSelection.allowedTargetIds).toEqual([
      'canvas-1::workflows/Main.json',
      'canvas-1::workflows/Upscale.json'
    ])

    // Reloading from api.storage preserves selection
    const reloaded = createBridgeStore(mock.api)
    await reloaded.init()
    expect(reloaded.state.canvasSelection).toEqual(store.state.canvasSelection)

    // Toggling both off switches cleanly to 'none'
    await store.toggleCanvasTarget('canvas-1::workflows/Main.json')
    await store.toggleCanvasTarget('canvas-1::workflows/Upscale.json')
    expect(store.state.canvasSelection).toEqual({ mode: 'none', allowedTargetIds: [] })

    // Explicit 'none' stays 'none' even when tabs refresh
    store.reconcileSelectableCanvases(openTabs)
    expect(store.state.canvasSelection.mode).toBe('none')

    // Select Upscale only, then close Upscale -> custom prunes to empty and reverts to 'active_only'
    await store.toggleCanvasTarget('canvas-1::workflows/Upscale.json')
    expect(store.state.canvasSelection).toEqual({
      mode: 'custom',
      allowedTargetIds: ['canvas-1::workflows/Upscale.json']
    })
    store.reconcileSelectableCanvases([openTabs[0]!])
    expect(store.state.canvasSelection).toEqual({ mode: 'active_only', allowedTargetIds: [] })
  })

  it('test_autoReconnect_defaults_true_and_persists_setting', async () => {
    const mock = createMockPluginApi({ pluginId: 'agent-bridge' })
    const store = createBridgeStore(mock.api)
    await store.init()
    expect(store.state.autoReconnect).toBe(true)

    await store.setAutoReconnect(false)
    expect(store.state.autoReconnect).toBe(false)

    const reloaded = createBridgeStore(mock.api)
    await reloaded.init()
    expect(reloaded.state.autoReconnect).toBe(false)

    await reloaded.setAutoReconnect(true)
    expect(reloaded.state.autoReconnect).toBe(true)
  })
})
