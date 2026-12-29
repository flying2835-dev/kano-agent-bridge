import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  button,
  cleanupMountedPluginComponents,
  click,
  createMockPluginApi,
  mountPluginComponent
} from '@syncshio/kano-plugin-sdk/testing'
import { createBridgeStore } from '../src/state/bridge-store.js'
import { setActiveBridgeRuntime, clearActiveBridgeRuntime } from '../src/state/runtime-context.js'
import TitlebarStatusPill from '../src/components/TitlebarStatusPill.vue'
import AgentBridgePage from '../src/AgentBridgePage.vue'

afterEach(() => {
  cleanupMountedPluginComponents()
  clearActiveBridgeRuntime()
})

function setupRuntime() {
  const mock = createMockPluginApi({ pluginId: 'agent-bridge' })
  const comfyApp = {
    id: 'comfy-1',
    pluginId: 'comfyui',
    name: 'ComfyUI',
    status: 'running'
  }
  mock.api.apps.list = vi.fn(() => [comfyApp] as never)
  mock.api.python.getAppEnvironment = vi.fn(async () => ({
    appId: 'comfy-1',
    appName: 'ComfyUI',
    appPath: 'E:/ComfyUI',
    pythonPath: 'E:/python/python.exe'
  })) as never

  const vfs = new Map<string, string>()
  mock.api.fs.mkdir = vi.fn(async () => {}) as never
  mock.api.fs.writeFile = vi.fn(async (p: string, c: string) => {
    vfs.set(p.replace(/\\/g, '/'), c)
  }) as never
  mock.api.fs.readFile = vi.fn(async (p: string) => {
    const val = vfs.get(p.replace(/\\/g, '/'))
    if (val === undefined) throw new Error('ENOENT')
    return val
  }) as never
  mock.api.fs.exists = vi.fn(async (p: string) => vfs.has(p.replace(/\\/g, '/'))) as never
  mock.api.fs.removeDir = vi.fn(async (d: string) => {
    const norm = d.replace(/\\/g, '/')
    for (const k of Array.from(vfs.keys())) {
      if (k === norm || k.startsWith(`${norm}/`)) vfs.delete(k)
    }
  }) as never

  const store = createBridgeStore(mock.api)
  const client = {
    stop: vi.fn(),
    reconnectNow: vi.fn(),
    pushStateNow: vi.fn(async () => {}),
    probeHealth: vi.fn(async () => ({ ok: true, paired: true })),
    rotateTokensAndSync: vi.fn(async () => {
      await store.rotateTokens()
      return { revokedOnDaemon: true, syncedCanvases: 1 }
    })
  }
  return { mock, store, client, vfs }
}

describe('Task 8: Kano plugin UI components', () => {
  it('test_titlebar_pill_toggles_pause_state', async () => {
    const { mock, store, client } = setupRuntime()
    await store.init()
    store.state.bridgeConnected = true
    setActiveBridgeRuntime(store, client)

    const { root } = mountPluginComponent(TitlebarStatusPill, { api: mock.api })
    expect(root.content).toContain('Agent 就绪')

    await click(button(root, '暂停'))
    expect(store.state.paused).toBe(true)
    expect(root.content).toContain('已暂停')
  })

  it('test_overview_installs_updates_and_uninstalls_canvas_bridge_and_shows_daemon_guide', async () => {
    const { mock, store, client } = setupRuntime()
    await store.init()
    store.state.bridgeConnected = false
    setActiveBridgeRuntime(store, client)

    const { root } = mountPluginComponent(AgentBridgePage, { api: mock.api })
    await new Promise((r) => setTimeout(r, 20))

    expect(root.content).toContain('启动本地桥接服务')
    await click(button(root, '检测连接'))
    expect(client.probeHealth).toHaveBeenCalled()

    await click(button(root, '一键安装画布桥'))
    await new Promise((r) => setTimeout(r, 20))
    expect(root.content).toContain('已安装')

    await click(button(root, '卸载画布桥'))
    await new Promise((r) => setTimeout(r, 20))
    expect(root.content).toContain('未安装')
  })

  it('test_connect_agents_switches_local_and_npx_modes_and_rotates_token', async () => {
    const { mock, store, client } = setupRuntime()
    await store.init()
    setActiveBridgeRuntime(store, client)

    const { root } = mountPluginComponent(AgentBridgePage, { api: mock.api })
    await click(button(root, '接入 Agent'))
    await new Promise((r) => setTimeout(r, 15))

    expect(root.content).toContain('Antigravity')
    expect(root.content).toContain('DeepSeek Harness')
    expect(root.content).toContain('WorkBuddy')
    expect(root.content).toContain(store.state.masterToken)

    await click(button(root, '本地开发路径'))
    expect(root.content).toContain('packages/mcp-server/dist/cli.js')

    await click(button(root, '重置双 Token'))
    await new Promise((r) => setTimeout(r, 15))
    expect(client.rotateTokensAndSync).toHaveBeenCalled()
    expect(store.state.needsAgentReconfig).toBe(true)
    expect(root.content).toContain('已重置')
  })

  it('test_permissions_tab_updates_policy_and_clears_launch_overrides', async () => {
    const { mock, store, client } = setupRuntime()
    await store.init()
    await store.setLaunchOverrides('comfy-1', { extraArgs: ['--lowvram'] })
    setActiveBridgeRuntime(store, client)

    const { root } = mountPluginComponent(AgentBridgePage, { api: mock.api })
    await click(button(root, '权限与参数'))
    await new Promise((r) => setTimeout(r, 15))

    expect(root.content).toContain('--lowvram')
    await click(button(root, '清空覆盖参数'))
    await new Promise((r) => setTimeout(r, 15))
    expect(store.getLaunchOverrides('comfy-1').extraArgs).toEqual([])
  })

  it('test_overview_multi_canvas_selector_toggles_and_syncs_state', async () => {
    const { mock, store, client } = setupRuntime()
    await store.init()
    store.state.bridgeConnected = true
    store.reconcileSelectableCanvases([
      {
        targetId: 'canvas-1::workflows/MainGen.json',
        canvasId: 'canvas-1',
        comfyUrl: 'http://127.0.0.1:8188',
        workflowPath: 'workflows/MainGen.json',
        workflowName: 'MainGen',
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
      },
      {
        targetId: 'canvas-2',
        canvasId: 'canvas-2',
        comfyUrl: 'http://127.0.0.1:8189',
        workflowName: 'Inpaint',
        nodeCount: 18,
        isActiveTab: true,
        authorized: true
      }
    ])
    setActiveBridgeRuntime(store, client)

    const { root } = mountPluginComponent(AgentBridgePage, { api: mock.api })
    await new Promise((r) => setTimeout(r, 20))

    expect(root.content).toContain('MainGen')
    expect(root.content).toContain('Upscale')
    expect(root.content).toContain('Inpaint')

    await click(button(root, '全选'))
    await new Promise((r) => setTimeout(r, 15))
    expect(store.state.canvasSelection.mode).toBe('custom')
    expect(store.state.canvasSelection.allowedTargetIds).toHaveLength(3)
    expect(client.pushStateNow).toHaveBeenCalled()

    await click(button(root, '全部断开'))
    await new Promise((r) => setTimeout(r, 15))
    expect(store.state.canvasSelection.mode).toBe('none')
    expect(root.content).toContain('已断开所有画布授权')

    await click(button(root, '仅当前'))
    await new Promise((r) => setTimeout(r, 15))
    expect(store.state.canvasSelection.mode).toBe('active_only')
    expect(root.content).toContain('智能跟随当前激活画布')
  })

  it('test_permissions_tab_toggles_autoReconnect_and_reconnects_when_re_enabled', async () => {
    const { mock, store, client } = setupRuntime()
    await store.init()
    store.state.bridgeConnected = false
    setActiveBridgeRuntime(store, client)

    const { root } = mountPluginComponent(AgentBridgePage, { api: mock.api })
    await click(button(root, '权限与参数'))
    await new Promise((r) => setTimeout(r, 15))

    expect(root.content).toContain('断线自动重连')
    expect(store.state.autoReconnect).toBe(true)

    await click(button(root, '已开启（推荐）'))
    await new Promise((r) => setTimeout(r, 15))
    expect(store.state.autoReconnect).toBe(false)
    expect(client.pushStateNow).toHaveBeenCalled()

    await click(button(root, '已关闭（点击开启）'))
    await new Promise((r) => setTimeout(r, 15))
    expect(store.state.autoReconnect).toBe(true)
    expect(client.reconnectNow).toHaveBeenCalled()
  })
})
