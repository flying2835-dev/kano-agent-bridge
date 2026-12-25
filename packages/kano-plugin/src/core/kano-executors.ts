import type { PluginApi } from '@syncshio/kano-plugin-sdk'
import {
  BridgeError,
  type CallerInfo,
  type KanoAppSummary
} from '@kano-agent-bridge/protocol'
import type { BridgeStore } from '../state/bridge-store.js'
import { evaluateAndConfirmPolicy } from './policy-gate.js'
import { assertPathInsideRoot, joinSlashPath, sanitizeFolderName } from './path-utils.js'

const MODEL_SUBDIR_MAP: Record<string, string> = {
  checkpoint: 'models/checkpoints',
  lora: 'models/loras',
  vae: 'models/vae',
  controlnet: 'models/controlnet',
  upscaler: 'models/upscale_models',
  embedding: 'models/embeddings',
  clip: 'models/clip',
  unet: 'models/diffusion_models',
  diffusion_model: 'models/diffusion_models',
  text_encoder: 'models/text_encoders'
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

const KNOWN_APP_PLUGIN_IDS = ['comfyui', 'sd-webui', 'llamacpp', 'dsh', 'minecraft'] as const

type ListedApp = {
  id: string
  pluginId: string
  name: string
  status?: string
  path?: string
  webUrl?: string
}

export function collectKanoApps(api: PluginApi, pluginFilter?: string): KanoAppSummary[] {
  const collected: ListedApp[] = []

  if (pluginFilter) {
    try {
      collected.push(...(api.apps.list(pluginFilter) as readonly ListedApp[]))
    } catch {
      // ignore unavailable plugin
    }
  } else {
    try {
      collected.push(...(api.apps.list() as readonly ListedApp[]))
    } catch {
      // ignore
    }
    for (const pid of KNOWN_APP_PLUGIN_IDS) {
      try {
        collected.push(...(api.apps.list(pid) as readonly ListedApp[]))
      } catch {
        // ignore unknown pluginId
      }
    }
  }

  const seen = new Set<string>()
  const result: KanoAppSummary[] = []
  for (const app of collected) {
    if (!app?.id || seen.has(app.id)) continue
    seen.add(app.id)
    const session = api.sessions?.launch?.get(app.id)
    const state = session?.getState()
    const maybePath = 'path' in app && typeof app.path === 'string' ? app.path : ''
    const publicWebUrl = 'webUrl' in app && typeof app.webUrl === 'string' ? app.webUrl : undefined
    result.push({
      id: app.id,
      pluginId: app.pluginId,
      name: app.name,
      path: maybePath,
      status: state?.status ?? app.status ?? 'stopped',
      phase: state?.phase,
      webUrl: state?.webUrl ?? publicWebUrl
    })
  }
  return result
}

export async function resolveAppPath(api: PluginApi, app: KanoAppSummary): Promise<string> {
  if (app.path) return app.path
  const pyEnv = await api.python.getAppEnvironment(app.id).catch(() => null)
  if (pyEnv?.appPath) return pyEnv.appPath
  throw new BridgeError('EXECUTION_ERROR', `无法解析应用 "${app.name}" (${app.id}) 的安装路径`)
}

export async function collectKanoAppsWithPaths(
  api: PluginApi,
  pluginFilter?: string
): Promise<KanoAppSummary[]> {
  const apps = collectKanoApps(api, pluginFilter)
  return await Promise.all(
    apps.map(async (app) => {
      if (app.path) return app
      const pyEnv = await api.python.getAppEnvironment(app.id).catch(() => null)
      return pyEnv?.appPath ? { ...app, path: pyEnv.appPath } : app
    })
  )
}

function resolveTargetApp(api: PluginApi, appId?: unknown, preferredPluginId = 'comfyui'): KanoAppSummary {
  const apps = collectKanoApps(api)
  if (typeof appId === 'string' && appId.trim()) {
    const exact = apps.find((a) => a.id === appId.trim())
    if (!exact) {
      throw new BridgeError('VALIDATION_ERROR', `找不到 ID 为 "${appId}" 的 Kano 应用`)
    }
    return exact
  }
  const preferred = apps.find((a) => a.pluginId === preferredPluginId) ?? apps[0]
  if (!preferred) {
    throw new BridgeError('VALIDATION_ERROR', '当前 Kano 中未配置任何应用实例')
  }
  return preferred
}

async function waitForAppReady(api: PluginApi, appId: string, timeoutMs: number): Promise<{ ready: boolean; status: string; webUrl?: string; error?: string }> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const state = api.sessions?.launch?.get(appId)?.getState()
    if (state) {
      if (state.phase === 'ready' || (state.status === 'running' && Boolean(state.webUrl))) {
        return { ready: true, status: state.status, webUrl: state.webUrl }
      }
      if (state.phase === 'readiness-failed' || state.error) {
        return { ready: false, status: state.status, error: state.readinessError ?? state.error }
      }
    }
    await new Promise((r) => setTimeout(r, 500))
  }
  const finalState = api.sessions?.launch?.get(appId)?.getState()
  return {
    ready: false,
    status: finalState?.status ?? 'unknown',
    webUrl: finalState?.webUrl,
    error: `Timed out waiting for app ready after ${timeoutMs}ms`
  }
}

function deriveRepoFolderName(repoUrl: string, explicitDirName?: string): string {
  if (explicitDirName && explicitDirName.trim()) {
    return sanitizeFolderName(explicitDirName)
  }
  const stripped = repoUrl.trim().replace(/\/+$/, '')
  const lastSeg = stripped.split('/').pop() ?? ''
  return sanitizeFolderName(lastSeg)
}

export async function executeKanoTool(
  api: PluginApi,
  store: BridgeStore,
  tool: string,
  params: Record<string, unknown>,
  caller: CallerInfo
): Promise<unknown> {
  // Internal helper: confirm external destructive action (e.g. canvas_workflow(clear))
  if (tool === 'kano_confirm_external_action') {
    const extTool = String(params.tool ?? '')
    const extParams = (params.params as Record<string, unknown>) ?? {}
    await evaluateAndConfirmPolicy(api, store, extTool, extParams, caller, {
      customSummary: typeof params.summary === 'string' ? params.summary : undefined
    })
    return { approved: true }
  }

  // Internal helper: open Kano model market UI
  if (tool === 'kano_open_model_market') {
    const app = resolveTargetApp(api, params.app_id)
    await api.models.openMarket(
      String(params.query ?? ''),
      app.id,
      typeof params.model_type === 'string' ? params.model_type : undefined
    )
    return { opened: true }
  }

  // Enforce Master Pause + 2-tier policy confirmation gate (with post-confirm TOCTOU re-check)
  // For bridge_custom_tools(invoke), also inherit the registered custom tool's mutating & policyCategory
  let mutatingOverride: boolean | undefined
  let policyCategoryOverride: import('@kano-agent-bridge/protocol').PolicyCategory | undefined
  let customSummary: string | undefined
  if (tool === 'bridge_custom_tools' && params.action === 'invoke') {
    const customName = typeof params.tool_name === 'string' ? params.tool_name : ''
    const customDef = store.listCustomTools().find((t) => t.name === customName)
    if (customDef) {
      mutatingOverride = customDef.mutating
      policyCategoryOverride = customDef.policyCategory
      customSummary = `调用第三方插件扩展工具：${customDef.name} (${customDef.pluginId})`
    }
  }
  await evaluateAndConfirmPolicy(api, store, tool, params, caller, {
    mutatingOverride,
    policyCategoryOverride,
    customSummary
  })

  switch (tool) {
    case 'kano_list_apps': {
      const filter = typeof params.plugin_id === 'string' ? params.plugin_id : undefined
      return { apps: await collectKanoAppsWithPaths(api, filter) }
    }

    case 'kano_control_app': {
      const app = resolveTargetApp(api, params.app_id)
      const action = String(params.action ?? '')
      if (action === 'open_tab') {
        const tab = typeof params.tab === 'string' && params.tab.trim() ? params.tab.trim() : 'webui'
        await api.apps.openTab(app.id, tab)
        return { appId: app.id, action: 'open_tab', tab }
      }
      if (action === 'start') {
        await api.apps.start(app.id)
      } else if (action === 'stop') {
        await api.apps.stop(app.id)
        return { appId: app.id, action: 'stop', stopped: true }
      } else if (action === 'restart') {
        await api.apps.restart(app.id)
      } else {
        throw new BridgeError('VALIDATION_ERROR', `Unsupported kano_control_app action: ${action}`)
      }

      if (params.wait_ready) {
        const timeoutMs = typeof params.timeout_ms === 'number' ? params.timeout_ms : 120000
        const readiness = await waitForAppReady(api, app.id, timeoutMs)
        return { appId: app.id, action, ...readiness }
      }
      return { appId: app.id, action, submitted: true }
    }

    case 'kano_get_app_logs': {
      const app = resolveTargetApp(api, params.app_id)
      const session = api.sessions?.launch?.get(app.id)
      const rawLogs = session?.getState().logs ?? []
      const search = typeof params.search === 'string' ? params.search.trim().toLowerCase() : ''
      const filtered = search ? rawLogs.filter((line) => line.toLowerCase().includes(search)) : rawLogs
      const limit = clampInt(params.lines, 80, 1, 200)
      return {
        appId: app.id,
        totalLines: rawLogs.length,
        matchedLines: filtered.length,
        lines: filtered.slice(-limit)
      }
    }

    case 'kano_launch_overrides': {
      const app = resolveTargetApp(api, params.app_id)
      const action = String(params.action ?? 'get')
      if (action === 'get') {
        return {
          appId: app.id,
          overrides: store.getLaunchOverrides(app.id),
          note: 'Applied dynamically via Kano launchPipeline without mutating ComfyUI saved config form.'
        }
      }
      if (action === 'clear') {
        await store.clearLaunchOverrides(app.id)
        return { appId: app.id, cleared: true }
      }
      if (action === 'set') {
        const next = await store.setLaunchOverrides(app.id, {
          extraArgs: Array.isArray(params.extra_args) ? params.extra_args.map(String) : undefined,
          removeArgs: Array.isArray(params.remove_args) ? params.remove_args.map(String) : undefined,
          env:
            params.env && typeof params.env === 'object'
              ? Object.fromEntries(Object.entries(params.env as Record<string, unknown>).map(([k, v]) => [k, String(v)]))
              : undefined
        })
        return {
          appId: app.id,
          overrides: next,
          note: 'Takes effect on next ComfyUI start/restart through Kano.'
        }
      }
      throw new BridgeError('VALIDATION_ERROR', `Unsupported kano_launch_overrides action: ${action}`)
    }

    case 'kano_get_hardware': {
      if (params.refresh) {
        await api.system.refresh().catch(() => {})
      }
      return { snapshot: api.system.getSnapshot() }
    }

    case 'kano_list_models': {
      const app = resolveTargetApp(api, params.app_id)
      const allModels = await api.models.list(app.id)
      const typeFilter = typeof params.model_type === 'string' ? params.model_type.trim().toLowerCase() : ''
      const search = typeof params.search === 'string' ? params.search.trim().toLowerCase() : ''
      const filtered = allModels.filter((m) => {
        const rec = m as unknown as Record<string, unknown>
        const typeStr = String(rec.type ?? rec.category ?? '').toLowerCase()
        const nameStr = String(rec.name ?? rec.filename ?? rec.path ?? '').toLowerCase()
        if (typeFilter && !typeStr.includes(typeFilter)) return false
        if (search && !nameStr.includes(search)) return false
        return true
      })
      const offset = clampInt(params.offset, 0, 0, 100000)
      const limit = clampInt(params.limit, 50, 1, 200)
      return {
        appId: app.id,
        total: allModels.length,
        matched: filtered.length,
        offset,
        limit,
        items: filtered.slice(offset, offset + limit)
      }
    }

    case 'kano_download_model': {
      const url = typeof params.url === 'string' ? params.url.trim() : ''
      if (!/^https?:\/\//i.test(url)) {
        throw new BridgeError('VALIDATION_ERROR', 'url must be a valid HTTP/HTTPS download link')
      }
      const app = resolveTargetApp(api, params.app_id)
      const appPath = await resolveAppPath(api, app)
      let targetDir: string
      if (typeof params.directory === 'string' && params.directory.trim()) {
        targetDir = assertPathInsideRoot(params.directory, appPath)
      } else {
        const modelType = typeof params.model_type === 'string' ? params.model_type.toLowerCase() : 'checkpoint'
        const subdir = MODEL_SUBDIR_MAP[modelType] ?? 'models/checkpoints'
        targetDir = assertPathInsideRoot(joinSlashPath(appPath, subdir), appPath)
      }
      const filename =
        typeof params.filename === 'string' && params.filename.trim()
          ? sanitizeFolderName(params.filename)
          : undefined
      const downloadId = await api.downloads.enqueue({
        url,
        directory: targetDir,
        filename,
        appId: app.id
      })
      return { enqueued: true, downloadId, directory: targetDir, filename, appId: app.id }
    }

    case 'kano_list_downloads': {
      return { downloads: api.downloads.list() }
    }

    case 'kano_extensions': {
      const app = resolveTargetApp(api, params.app_id)
      const action = String(params.action ?? '')

      if (action === 'list') {
        const appPath = await resolveAppPath(api, app)
        const customNodesDir = joinSlashPath(appPath, 'custom_nodes')
        const entries = await api.fs.listDir(customNodesDir).catch(() => [])
        const dirs = entries.filter((e) => e.is_dir && !e.name.startsWith('.') && e.name !== '__pycache__')
        const q = typeof params.query === 'string' ? params.query.trim().toLowerCase() : ''
        const filtered = q ? dirs.filter((d) => d.name.toLowerCase().includes(q)) : dirs
        const paths = filtered.map((d) => joinSlashPath(customNodesDir, d.name))
        const gitInfos = paths.length > 0 ? await api.git.batchGetRepoBasicInfo(paths).catch(() => []) : []
        const gitMap = new Map(gitInfos.map((g) => [g.path.replace(/\\/g, '/'), g.info]))
        return {
          appId: app.id,
          total: dirs.length,
          items: filtered.map((d) => {
            const fullPath = joinSlashPath(customNodesDir, d.name)
            const disabled = d.name.endsWith('.disabled')
            return {
              id: d.name.replace(/\.disabled$/, ''),
              folderName: d.name,
              enabled: !disabled,
              path: fullPath,
              git: gitMap.get(fullPath) ?? null
            }
          })
        }
      }

      if (action === 'toggle') {
        const extId = typeof params.extension_id === 'string' ? params.extension_id.trim() : ''
        if (!extId) throw new BridgeError('VALIDATION_ERROR', 'extension_id is required for toggle')
        const enabled = Boolean(params.enabled)
        await api.extensions.toggle(app.id, extId, enabled)
        return { appId: app.id, extensionId: extId, enabled, note: 'Restart ComfyUI to apply changes.' }
      }

      if (action === 'install') {
        const repoUrl = typeof params.repo_url === 'string' ? params.repo_url.trim() : ''
        if (!/^https?:\/\/[^\s]+$/i.test(repoUrl)) {
          throw new BridgeError('VALIDATION_ERROR', 'repo_url must be a valid HTTP/HTTPS Git URL')
        }

        // Optional coordination with running ComfyUI-Manager when explicitly requested
        if (params.use_manager && app.webUrl) {
          try {
            const resp = await api.http.postJson(`${app.webUrl.replace(/\/$/, '')}/customnode/install`, {
              reference: repoUrl,
              files: [repoUrl],
              install_type: 'git-clone'
            })
            if (resp.status_code >= 200 && resp.status_code < 300) {
              return {
                installed: true,
                via: 'comfyui-manager',
                repoUrl,
                note: 'Queued via running ComfyUI-Manager. Restart ComfyUI after install completes.'
              }
            }
          } catch {
            // Fall through to 1A public git + python path
          }
        }

        const appPath = await resolveAppPath(api, app)
        const customNodesRoot = joinSlashPath(appPath, 'custom_nodes')
        const folderName = deriveRepoFolderName(
          repoUrl,
          typeof params.dir_name === 'string' ? params.dir_name : undefined
        )
        const targetDir = assertPathInsideRoot(joinSlashPath(customNodesRoot, folderName), customNodesRoot)

        const cloned = await api.git.clone(repoUrl, targetDir, { depth: 1 })
        const reqPath = joinSlashPath(targetDir, 'requirements.txt')
        const installPyPath = joinSlashPath(targetDir, 'install.py')

        const hasReq = await api.fs.exists(reqPath).catch(() => false)
        const hasInstallScript = await api.fs.exists(installPyPath).catch(() => false)

        let requirementsInstalled = false
        let pythonWarning: string | undefined
        if (hasReq) {
          const pyEnv = await api.python.getAppEnvironment(app.id)
          if (pyEnv?.pythonPath) {
            await api.python.installWithArgs({
              pythonPath: pyEnv.pythonPath,
              arguments: ['-r', reqPath]
            })
            requirementsInstalled = true
          } else {
            pythonWarning = 'Could not resolve ComfyUI Python path; install requirements.txt manually.'
          }
        }

        // Security invariant (1A): NEVER execute arbitrary install.py automatically!
        const warning = hasInstallScript
          ? `检测到该节点包包含 install.py（${installPyPath}）。出于安全策略未自动执行，请审阅后手动运行或通过 ComfyUI-Manager 处理。`
          : pythonWarning

        if (hasInstallScript) {
          api.ui.toast.warning('节点已克隆（含 install.py 未自动执行）', `请审阅 ${folderName}/install.py`)
        }

        return {
          installed: true,
          via: 'kano-git-python',
          appId: app.id,
          folderName,
          path: cloned.path,
          commit: cloned.commit,
          requirementsInstalled,
          hasInstallScript,
          ...(hasInstallScript ? { installScriptPath: installPyPath } : {}),
          ...(warning ? { warning } : {}),
          note: 'Restart ComfyUI to load the new custom node.'
        }
      }

      throw new BridgeError('VALIDATION_ERROR', `Unsupported kano_extensions action: ${action}`)
    }

    case 'kano_gallery': {
      const app = resolveTargetApp(api, params.app_id)
      const appPath = await resolveAppPath(api, app)
      const outputRoot = joinSlashPath(appPath, 'output')
      const action = String(params.action ?? 'query')

      if (action === 'query') {
        return await api.gallery.query({
          roots: [outputRoot],
          search: typeof params.search === 'string' ? params.search : undefined,
          kind: (params.kind as 'all' | 'image' | 'video' | undefined) ?? 'all',
          favorite_only: Boolean(params.favorite_only),
          limit: clampInt(params.limit, 20, 1, 100),
          offset: clampInt(params.offset, 0, 0, 100000),
          sort: 'latest'
        })
      }
      if (action === 'detail') {
        const p = typeof params.path === 'string' ? assertPathInsideRoot(params.path, appPath) : ''
        if (!p) throw new BridgeError('VALIDATION_ERROR', 'path is required for detail')
        return await api.gallery.getDetail(p)
      }
      if (action === 'favorite') {
        const paths = Array.isArray(params.paths)
          ? params.paths.map((p) => assertPathInsideRoot(String(p), appPath))
          : []
        if (paths.length === 0) throw new BridgeError('VALIDATION_ERROR', 'paths must be non-empty')
        return await api.gallery.setFavorite(paths, params.favorite !== false)
      }
      if (action === 'tag') {
        const paths = Array.isArray(params.paths)
          ? params.paths.map((p) => assertPathInsideRoot(String(p), appPath))
          : []
        const tagName = typeof params.tag_name === 'string' ? params.tag_name.trim() : ''
        if (paths.length === 0 || !tagName) {
          throw new BridgeError('VALIDATION_ERROR', 'paths and tag_name are required for tag')
        }
        const existingTags = await api.gallery.listTags([outputRoot])
        let tag = existingTags.find((t) => t.name.toLowerCase() === tagName.toLowerCase())
        if (!tag) {
          tag = await api.gallery.createTag(tagName, 'info')
        }
        return await api.gallery.tagFiles(
          paths,
          params.remove_tag ? undefined : [tag.id],
          params.remove_tag ? [tag.id] : undefined
        )
      }
      if (action === 'trash') {
        const paths = Array.isArray(params.paths)
          ? params.paths.map((p) => assertPathInsideRoot(String(p), appPath))
          : []
        if (paths.length === 0) throw new BridgeError('VALIDATION_ERROR', 'paths must be non-empty')
        return await api.gallery.trashFiles(paths)
      }
      throw new BridgeError('VALIDATION_ERROR', `Unsupported kano_gallery action: ${action}`)
    }

    case 'bridge_custom_tools': {
      const action = String(params.action ?? 'list')
      if (action === 'list') {
        return { tools: store.listCustomTools() }
      }
      if (action === 'invoke') {
        const toolName = typeof params.tool_name === 'string' ? params.tool_name : ''
        const args = (params.arguments as Record<string, unknown>) ?? {}
        return await store.invokeCustomTool(toolName, args)
      }
      throw new BridgeError('VALIDATION_ERROR', `Unsupported bridge_custom_tools action: ${action}`)
    }

    default:
      throw new BridgeError('TOOL_NOT_FOUND', `Unhandled Kano tool: ${tool}`)
  }
}
