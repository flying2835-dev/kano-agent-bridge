import type { PluginApi } from '@syncshio/kano-plugin-sdk'
import {
  BridgeError,
  PROTOCOL_VERSION,
  buildCanvasBridgeConfig
} from '@kano-agent-bridge/protocol'
import initPySource from '../../../comfyui-canvas-bridge/__init__.py?raw'
import canvasJsSource from '../../../comfyui-canvas-bridge/web/kano_agent_canvas.js?raw'
import type { BridgeStore } from '../state/bridge-store.js'
import { collectKanoApps, resolveAppPath } from './kano-executors.js'
import { assertPathInsideRoot, joinSlashPath } from './path-utils.js'

export const CANVAS_EXT_DIR_NAME = 'kano-agent-canvas'

export interface CanvasInstallStatus {
  appId: string
  appName: string
  status: 'not-installed' | 'outdated' | 'up-to-date'
  installedVersion?: string
  bundledVersion: string
  targetDir: string
}

function getTargetPaths(appPath: string) {
  const customNodesRoot = joinSlashPath(appPath, 'custom_nodes')
  const extDir = assertPathInsideRoot(joinSlashPath(customNodesRoot, CANVAS_EXT_DIR_NAME), customNodesRoot)
  const webDir = joinSlashPath(extDir, 'web')
  return {
    extDir,
    webDir,
    initPy: joinSlashPath(extDir, '__init__.py'),
    canvasJs: joinSlashPath(webDir, 'kano_agent_canvas.js'),
    bridgeConfig: joinSlashPath(extDir, 'bridge_config.json'),
    manifest: joinSlashPath(extDir, 'manifest.json')
  }
}

function findComfyOrAnyApp(api: PluginApi, appId: string) {
  return (
    collectKanoApps(api, 'comfyui').find((a) => a.id === appId) ??
    collectKanoApps(api).find((a) => a.id === appId)
  )
}

export async function getCanvasBridgeInstallStatus(
  api: PluginApi,
  appId: string
): Promise<CanvasInstallStatus> {
  const app = findComfyOrAnyApp(api, appId)
  if (!app) {
    throw new BridgeError('VALIDATION_ERROR', `App "${appId}" not found`)
  }
  const appPath = await resolveAppPath(api, app)
  const paths = getTargetPaths(appPath)
  const hasInit = await api.fs.exists(paths.initPy).catch(() => false)
  const hasJs = await api.fs.exists(paths.canvasJs).catch(() => false)
  if (!hasInit || !hasJs) {
    return {
      appId: app.id,
      appName: app.name,
      status: 'not-installed',
      bundledVersion: PROTOCOL_VERSION,
      targetDir: paths.extDir
    }
  }

  let installedVersion: string | undefined
  try {
    const raw = await api.fs.readFile(paths.manifest)
    const parsed = JSON.parse(raw) as { version?: string }
    installedVersion = parsed.version
  } catch {
    installedVersion = undefined
  }

  return {
    appId: app.id,
    appName: app.name,
    status: installedVersion === PROTOCOL_VERSION ? 'up-to-date' : 'outdated',
    installedVersion,
    bundledVersion: PROTOCOL_VERSION,
    targetDir: paths.extDir
  }
}

export async function installOrUpdateCanvasBridge(
  api: PluginApi,
  appId: string,
  store: BridgeStore
): Promise<{ installed: boolean; targetDir: string; version: string }> {
  const app = findComfyOrAnyApp(api, appId)
  if (!app) {
    throw new BridgeError('VALIDATION_ERROR', `App "${appId}" not found`)
  }
  const appPath = await resolveAppPath(api, app)
  const paths = getTargetPaths(appPath)
  await api.fs.mkdir(paths.extDir)
  await api.fs.mkdir(paths.webDir)

  await api.fs.writeFile(paths.initPy, initPySource)
  await api.fs.writeFile(paths.canvasJs, canvasJsSource)

  // Strictly scoped config: ONLY bridgeUrl, canvasToken, version (NEVER masterToken!)
  const scopedCfg = buildCanvasBridgeConfig({
    port: store.state.port,
    canvasToken: store.state.canvasToken,
    version: PROTOCOL_VERSION
  })
  await api.fs.writeFile(paths.bridgeConfig, JSON.stringify(scopedCfg, null, 2))
  await api.fs.writeFile(
    paths.manifest,
    JSON.stringify(
      {
        name: CANVAS_EXT_DIR_NAME,
        version: PROTOCOL_VERSION,
        installedAt: new Date().toISOString()
      },
      null,
      2
    )
  )

  return { installed: true, targetDir: paths.extDir, version: PROTOCOL_VERSION }
}

export async function uninstallCanvasBridge(
  api: PluginApi,
  appId: string
): Promise<{ removed: boolean; targetDir: string }> {
  const app = findComfyOrAnyApp(api, appId)
  if (!app) {
    throw new BridgeError('VALIDATION_ERROR', `App "${appId}" not found`)
  }
  const appPath = await resolveAppPath(api, app)
  const paths = getTargetPaths(appPath)
  await api.fs.removeDir(paths.extDir)
  return { removed: true, targetDir: paths.extDir }
}

export async function syncCanvasBridgeConfig(api: PluginApi, store: BridgeStore): Promise<number> {
  const comfyApps = collectKanoApps(api, 'comfyui')
  let synced = 0
  const scopedCfg = buildCanvasBridgeConfig({
    port: store.state.port,
    canvasToken: store.state.canvasToken,
    version: PROTOCOL_VERSION
  })
  const raw = JSON.stringify(scopedCfg, null, 2)

  for (const app of comfyApps) {
    let appPath: string
    try {
      appPath = await resolveAppPath(api, app)
    } catch {
      continue
    }
    const paths = getTargetPaths(appPath)
    const exists = await api.fs.exists(paths.extDir).catch(() => false)
    if (exists) {
      await api.fs.writeFile(paths.bridgeConfig, raw).catch(() => {})
      synced += 1
    }
  }
  return synced
}
