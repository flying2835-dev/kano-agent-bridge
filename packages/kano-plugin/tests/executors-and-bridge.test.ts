import { describe, expect, it, vi } from 'vitest'
import { createMockPluginApi } from '@syncshio/kano-plugin-sdk/testing'
import { createBridgeStore } from '../src/state/bridge-store.js'
import { executeKanoTool } from '../src/core/kano-executors.js'
import {
  getCanvasBridgeInstallStatus,
  installOrUpdateCanvasBridge,
  uninstallCanvasBridge
} from '../src/core/canvas-installer.js'
import { startKanoBridgeClient } from '../src/core/bridge-client.js'

function setupMockComfyApp(mock: ReturnType<typeof createMockPluginApi>) {
  // Simulate cross-plugin PublicAppInstance (no direct .path field; resolved via api.python.getAppEnvironment)
  const comfyApp = {
    id: 'comfy-app-1',
    pluginId: 'comfyui',
    name: 'ComfyUI',
    status: 'running'
  }
  mock.api.apps.list = vi.fn(() => [comfyApp] as never)
  mock.api.python.getAppEnvironment = vi.fn(async () => ({
    appId: 'comfy-app-1',
    appName: 'ComfyUI',
    appPath: 'E:/ComfyUI',
    pythonPath: 'E:/python/python.exe'
  })) as never
  mock.api.apps.getRuntime = vi.fn(() => {
    throw new Error('OWNERSHIP_LOCKOUT: must never call api.apps.getRuntime cross-plugin')
  })
  mock.api.sessions = {
    launch: {
      get: vi.fn(() => ({
        id: 'comfy-app-1',
        getState: () => ({
          phase: 'ready',
          submitted: true,
          status: 'running',
          webUrl: 'http://127.0.0.1:8188',
          logs: Array.from({ length: 260 }, (_, i) => `log-line-${i + 1}`)
        }),
        events: {
          on: vi.fn(() => ({ id: 'sub-1', dispose: vi.fn() })),
          snapshot: () => []
        }
      }))
    }
  } as never
  return comfyApp
}

describe('Task 7: Kano executors, 1A node installer, versioned canvas deployer, and WS bridge client', () => {
  it('test_apps_and_logs_use_sessions_api_not_owned_runtime', async () => {
    const mock = createMockPluginApi({ pluginId: 'agent-bridge' })
    setupMockComfyApp(mock)
    const store = createBridgeStore(mock.api)
    await store.init()

    const apps = (await executeKanoTool(
      mock.api,
      store,
      'kano_list_apps',
      {},
      { clientName: 'antigravity', transport: 'mcp-http' }
    )) as { apps: Array<{ id: string; webUrl?: string; status: string }> }

    expect(apps.apps).toHaveLength(1)
    expect(apps.apps[0]?.webUrl).toBe('http://127.0.0.1:8188')
    expect(mock.api.apps.getRuntime).not.toHaveBeenCalled()

    const logs = (await executeKanoTool(
      mock.api,
      store,
      'kano_get_app_logs',
      { lines: 500 },
      { clientName: 'antigravity', transport: 'mcp-http' }
    )) as { lines: string[]; totalLines: number }

    expect(logs.totalLines).toBe(260)
    expect(logs.lines).toHaveLength(200)
    expect(logs.lines[logs.lines.length - 1]).toBe('log-line-260')
  })

  it('test_download_model_blocks_path_traversal', async () => {
    const mock = createMockPluginApi({ pluginId: 'agent-bridge' })
    setupMockComfyApp(mock)
    const store = createBridgeStore(mock.api)
    await store.init()
    await store.setPolicy('download_model', 'allow')

    await expect(
      executeKanoTool(
        mock.api,
        store,
        'kano_download_model',
        {
          url: 'https://huggingface.co/foo/bar.safetensors',
          directory: 'E:/ComfyUI/models/../../../Windows/System32'
        },
        { clientName: 'antigravity', transport: 'mcp-http' }
      )
    ).rejects.toMatchObject({ code: 'PATH_FORBIDDEN' })
  })

  it('test_1a_extension_installer_never_executes_install_py', async () => {
    const mock = createMockPluginApi({ pluginId: 'agent-bridge' })
    setupMockComfyApp(mock)
    const store = createBridgeStore(mock.api)
    await store.init()
    await store.setPolicy('install_extension', 'allow')

    const cloneSpy = vi.fn(async () => ({
      path: 'E:/ComfyUI/custom_nodes/ComfyUI-TestPack',
      commit: { hash: 'abc123', short_hash: 'abc123' }
    }))
    const installArgsSpy = vi.fn(async () => {})
    const probeSpy = vi.fn()

    mock.api.git.clone = cloneSpy as never
    mock.api.fs.exists = vi.fn(async (p: string) => p.endsWith('requirements.txt') || p.endsWith('install.py')) as never
    mock.api.python.getAppEnvironment = vi.fn(async () => ({
      appId: 'comfy-app-1',
      appName: 'ComfyUI',
      appPath: 'E:/ComfyUI',
      pythonPath: 'E:/python/python.exe'
    })) as never
    mock.api.python.installWithArgs = installArgsSpy as never
    mock.api.python.probe = probeSpy as never

    const res = (await executeKanoTool(
      mock.api,
      store,
      'kano_extensions',
      {
        action: 'install',
        repo_url: 'https://github.com/example/ComfyUI-TestPack.git'
      },
      { clientName: 'antigravity', transport: 'mcp-http' }
    )) as {
      installed: boolean
      requirementsInstalled: boolean
      hasInstallScript: boolean
      installScriptPath?: string
      warning?: string
    }

    expect(res.installed).toBe(true)
    expect(res.requirementsInstalled).toBe(true)
    expect(res.hasInstallScript).toBe(true)
    expect(res.installScriptPath).toContain('install.py')
    expect(res.warning).toContain('install.py')
    expect(installArgsSpy).toHaveBeenCalledTimes(1)
    expect(probeSpy).not.toHaveBeenCalled()
  })

  it('test_canvas_installer_version_manifest_scoped_token_and_uninstall', async () => {
    const mock = createMockPluginApi({ pluginId: 'agent-bridge' })
    setupMockComfyApp(mock)
    const store = createBridgeStore(mock.api)
    await store.init()

    const vfs = new Map<string, string>()
    mock.api.fs.mkdir = vi.fn(async () => {}) as never
    mock.api.fs.writeFile = vi.fn(async (p: string, content: string) => {
      vfs.set(p.replace(/\\/g, '/'), content)
    }) as never
    mock.api.fs.readFile = vi.fn(async (p: string) => {
      const val = vfs.get(p.replace(/\\/g, '/'))
      if (val === undefined) throw new Error('ENOENT')
      return val
    }) as never
    mock.api.fs.exists = vi.fn(async (p: string) => vfs.has(p.replace(/\\/g, '/'))) as never
    mock.api.fs.removeDir = vi.fn(async (dir: string) => {
      const norm = dir.replace(/\\/g, '/')
      for (const k of Array.from(vfs.keys())) {
        if (k === norm || k.startsWith(`${norm}/`)) vfs.delete(k)
      }
    }) as never

    const before = await getCanvasBridgeInstallStatus(mock.api, 'comfy-app-1')
    expect(before.status).toBe('not-installed')

    const installed = await installOrUpdateCanvasBridge(mock.api, 'comfy-app-1', store)
    expect(installed.installed).toBe(true)

    const cfgRaw = vfs.get('E:/ComfyUI/custom_nodes/kano-agent-canvas/bridge_config.json')
    expect(cfgRaw).toBeDefined()
    const parsedCfg = JSON.parse(cfgRaw!)
    expect(parsedCfg.canvasToken).toBe(store.state.canvasToken)
    expect(cfgRaw).not.toContain(store.state.masterToken)

    const after = await getCanvasBridgeInstallStatus(mock.api, 'comfy-app-1')
    expect(after.status).toBe('up-to-date')

    await uninstallCanvasBridge(mock.api, 'comfy-app-1')
    const afterRemove = await getCanvasBridgeInstallStatus(mock.api, 'comfy-app-1')
    expect(afterRemove.status).toBe('not-installed')
  })

  it('test_rotate_tokens_revokes_old_and_syncs_config_and_bridge_client_pause', async () => {
    const mock = createMockPluginApi({ pluginId: 'agent-bridge' })
    setupMockComfyApp(mock)
    const store = createBridgeStore(mock.api)
    await store.init()

    const oldMaster = store.state.masterToken
    const postCalls: Array<{ url: string; body: unknown; headers?: Record<string, string> }> = []
    let capturedHandlers: { onOpen?: () => void; onText?: (data: string) => void } | null = null

    mock.api.http.websocket = vi.fn(async (_opts, handlers) => {
      capturedHandlers = handlers
      handlers.onOpen?.()
      await new Promise(() => {})
    }) as never

    mock.api.http.postJson = vi.fn(async (url: string, body: unknown, opts?: { headers?: Record<string, string> }) => {
      postCalls.push({ url, body, headers: opts?.headers })
      return { status_code: 200, headers: {}, body: JSON.stringify({ ok: true }) }
    }) as never

    const writtenConfigs: string[] = []
    mock.api.fs.exists = vi.fn(async (p: string) => p.includes('kano-agent-canvas')) as never
    mock.api.fs.writeFile = vi.fn(async (_p: string, content: string) => {
      writtenConfigs.push(content)
    }) as never

    const client = startKanoBridgeClient(mock.api, store)
    await new Promise((r) => setTimeout(r, 20))
    expect(store.state.bridgeConnected).toBe(true)

    // Simulate incoming WS invoke while paused -> replies BRIDGE_PAUSED
    await store.setPaused(true)
    capturedHandlers?.onText?.(
      JSON.stringify({
        type: 'invoke',
        requestId: 'req-paused-1',
        tool: 'kano_download_model',
        params: { url: 'https://example.com/a.safetensors' },
        caller: { clientName: 'workbuddy', transport: 'mcp-http' },
        timeoutMs: 10000
      })
    )
    await new Promise((r) => setTimeout(r, 20))

    const replyCall = postCalls.find((c) => c.url.endsWith('/bridge/kano/reply'))
    expect(replyCall).toBeDefined()
    expect((replyCall?.body as { ok: boolean; error?: { code: string } }).ok).toBe(false)
    expect((replyCall?.body as { error?: { code: string } }).error?.code).toBe('BRIDGE_PAUSED')

    // Rotate tokens: sends old masterToken to /bridge/kano/rotate-tokens & rewrites bridge_config.json
    await client.rotateTokensAndSync()
    const rotateCall = postCalls.find((c) => c.url.endsWith('/bridge/kano/rotate-tokens'))
    expect(rotateCall).toBeDefined()
    expect(rotateCall?.headers?.Authorization).toBe(`Bearer ${oldMaster}`)
    expect(store.state.needsAgentReconfig).toBe(true)
    expect(writtenConfigs.some((c) => c.includes(store.state.canvasToken))).toBe(true)

    client.stop()
  })

  it('fix_2_9_10_rotate_failure_surfaced_custom_tool_policy_enforced_and_nan_logs_bounded', async () => {
    const mock = createMockPluginApi({ pluginId: 'agent-bridge' })
    setupMockComfyApp(mock)
    const store = createBridgeStore(mock.api)
    await store.init()
    store.state.bridgeConnected = true

    // #10: NaN lines in kano_get_app_logs MUST NOT bypass 200-line cap
    const logs = (await executeKanoTool(
      mock.api,
      store,
      'kano_get_app_logs',
      { lines: 'not-a-number' },
      { clientName: 'antigravity', transport: 'mcp-http' }
    )) as { lines: string[] }
    expect(logs.lines.length).toBeLessThanOrEqual(200)

    // #9: Custom plugin tool declaring policyCategory='destructive_file' MUST respect policy (deny blocks it!)
    await store.setPolicy('destructive_file', 'deny')
    store.registerCustomTool(
      {
        name: 'plugin_wipe_cache',
        description: 'Deletes cache',
        pluginId: 'other',
        mutating: true,
        policyCategory: 'destructive_file',
        inputSchema: { type: 'object', properties: {} }
      },
      async () => ({ wiped: true })
    )
    await expect(
      executeKanoTool(
        mock.api,
        store,
        'bridge_custom_tools',
        { action: 'invoke', tool_name: 'plugin_wipe_cache', arguments: {} },
        { clientName: 'antigravity', transport: 'mcp-http' }
      )
    ).rejects.toMatchObject({ code: 'USER_DENIED' })

    // #2: rotateTokensAndSync MUST report revocation failure instead of silently claiming success
    mock.api.http.websocket = vi.fn(async (_opts, handlers) => {
      handlers.onOpen?.()
      await new Promise(() => {})
    }) as never
    mock.api.http.postJson = vi.fn(async (url: string) => {
      if (url.endsWith('/bridge/kano/rotate-tokens')) {
        return { status_code: 500, headers: {}, body: JSON.stringify({ ok: false }) }
      }
      return { status_code: 200, headers: {}, body: JSON.stringify({ ok: true }) }
    }) as never
    mock.api.fs.exists = vi.fn(async () => false) as never

    const client = startKanoBridgeClient(mock.api, store)
    await new Promise((r) => setTimeout(r, 15))
    const rotResult = await client.rotateTokensAndSync()
    expect(rotResult.revokedOnDaemon).toBe(false)
    expect(rotResult.warning).toBeTruthy()
    client.stop()
  })

  it('reproduces_real_kano_cross_plugin_apps_list_and_canvas_install', async () => {
    const mock = createMockPluginApi({ pluginId: 'agent-bridge' })
    const realComfyId = '0b21f096-4639-4c1e-9743-cc6f7507c90b'
    // Real Kano runtime: api.apps.list() with no arg returns ONLY owned apps ([]),
    // while api.apps.list('comfyui') returns PublicAppInstance[].
    mock.api.apps.list = vi.fn((pluginId?: string) => {
      if (pluginId === 'comfyui') {
        return [
          {
            id: realComfyId,
            pluginId: 'comfyui',
            name: 'ComfyUI',
            status: 'stopped',
            webUrl: 'http://127.0.0.1:8188'
          }
        ] as never
      }
      return [] as never
    }) as never
    mock.api.python.getAppEnvironment = vi.fn(async () => ({
      appId: realComfyId,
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

    const store = createBridgeStore(mock.api)
    await store.init()

    const listed = (await executeKanoTool(
      mock.api,
      store,
      'kano_list_apps',
      {},
      { clientName: 'antigravity', transport: 'mcp-http' }
    )) as { apps: Array<{ id: string; path: string; webUrl?: string }> }
    expect(listed.apps.map((a) => a.id)).toContain(realComfyId)
    expect(listed.apps[0]?.webUrl).toBe('http://127.0.0.1:8188')

    const res = await installOrUpdateCanvasBridge(mock.api, realComfyId, store)
    expect(res.installed).toBe(true)
    const status = await getCanvasBridgeInstallStatus(mock.api, realComfyId)
    expect(status.status).toBe('up-to-date')
  })
})
