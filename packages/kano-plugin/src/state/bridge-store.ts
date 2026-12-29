import { reactive } from 'vue'
import type { PluginApi } from '@syncshio/kano-plugin-sdk'
import {
  BridgeError,
  DEFAULT_BRIDGE_PORT,
  DEFAULT_CANVAS_SELECTION,
  DEFAULT_POLICY_CONFIG,
  EMPTY_LAUNCH_OVERRIDES,
  type ActivityLogEntry,
  type CanvasRegistration,
  type CanvasSelectionMode,
  type CanvasSelectionPolicy,
  type ConnectedAgentInfo,
  type CustomPluginToolDef,
  type LaunchOverrides,
  type PolicyAction,
  type PolicyCategory,
  type PolicyConfig,
  type SelectableCanvasInfo
} from 'kano-agent-bridge-protocol'

const STORAGE_KEY_TOKENS = 'agent-bridge:tokens:v1'
const STORAGE_KEY_POLICY = 'agent-bridge:policy:v1'
const STORAGE_KEY_PAUSED = 'agent-bridge:paused:v1'
const STORAGE_KEY_OVERRIDES = 'agent-bridge:launch-overrides:v1'
const STORAGE_KEY_CANVAS_SELECTION = 'agent-bridge:canvas-selection:v1'
const MAX_LOCAL_LOG = 500

export type CustomToolHandler = (args: Record<string, unknown>) => Promise<unknown> | unknown

interface StoredTokens {
  masterToken: string
  canvasToken: string
}

export function generateHexToken(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength)
  globalThis.crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export interface BridgeStoreState {
  initialized: boolean
  port: number
  allowNoAuth: boolean
  autoReconnect: boolean
  masterToken: string
  canvasToken: string
  paused: boolean
  policy: PolicyConfig
  bridgeConnected: boolean
  workingCount: number
  pendingApprovalCount: number
  needsAgentReconfig: boolean
  lastError: string | null
  canvases: CanvasRegistration[]
  selectableCanvases: SelectableCanvasInfo[]
  canvasSelection: CanvasSelectionPolicy
  connectedAgents: ConnectedAgentInfo[]
  activityLog: ActivityLogEntry[]
  launchOverrides: Record<string, LaunchOverrides>
}

export interface BridgeStore {
  readonly state: BridgeStoreState
  init(): Promise<void>
  rotateTokens(): Promise<{ oldMasterToken: string; masterToken: string; canvasToken: string }>
  setPort(port: number): Promise<void>
  setAllowNoAuth(enabled: boolean): Promise<void>
  setAutoReconnect(enabled: boolean): Promise<void>
  setPaused(paused: boolean): Promise<void>
  setPolicy(category: PolicyCategory, action: PolicyAction): Promise<void>
  setCanvasSelectionMode(mode: CanvasSelectionMode): Promise<void>
  toggleCanvasTarget(targetId: string): Promise<void>
  selectAllCanvases(): Promise<void>
  reconcileSelectableCanvases(incoming: SelectableCanvasInfo[]): void
  getLaunchOverrides(appId: string): LaunchOverrides
  setLaunchOverrides(appId: string, overrides: Partial<LaunchOverrides>): Promise<LaunchOverrides>
  clearLaunchOverrides(appId: string): Promise<void>
  recordActivity(entry: ActivityLogEntry): void
  clearActivityLog(): void
  registerCustomTool(def: CustomPluginToolDef, handler: CustomToolHandler): () => void
  listCustomTools(): CustomPluginToolDef[]
  invokeCustomTool(name: string, args: Record<string, unknown>): Promise<unknown>
}

export function createBridgeStore(api: PluginApi): BridgeStore {
  const customToolRegistry = new Map<string, { def: CustomPluginToolDef; handler: CustomToolHandler }>()

  const state = reactive<BridgeStoreState>({
    initialized: false,
    port: DEFAULT_BRIDGE_PORT,
    allowNoAuth: false,
    autoReconnect: true,
    masterToken: '',
    canvasToken: '',
    paused: false,
    policy: { ...DEFAULT_POLICY_CONFIG },
    bridgeConnected: false,
    workingCount: 0,
    pendingApprovalCount: 0,
    needsAgentReconfig: false,
    lastError: null,
    canvases: [],
    selectableCanvases: [],
    canvasSelection: { mode: DEFAULT_CANVAS_SELECTION.mode, allowedTargetIds: [] },
    connectedAgents: [],
    activityLog: [],
    launchOverrides: {}
  })

  async function init(): Promise<void> {
    if (state.initialized) return

    const savedPort = await api.settings.get<number>('bridgePort').catch(() => DEFAULT_BRIDGE_PORT)
    state.port =
      typeof savedPort === 'number' && Number.isInteger(savedPort) && savedPort > 0 && savedPort <= 65535
        ? savedPort
        : DEFAULT_BRIDGE_PORT

    const savedNoAuth = await api.settings.get<boolean>('allowNoAuth').catch(() => false)
    state.allowNoAuth = Boolean(savedNoAuth)

    const savedAutoReconnect = await api.settings.get<boolean>('autoReconnect').catch(() => true)
    state.autoReconnect = typeof savedAutoReconnect === 'boolean' ? savedAutoReconnect : true

    let tokens = await api.storage.get<StoredTokens>(STORAGE_KEY_TOKENS).catch(() => null)
    if (!tokens?.masterToken || !tokens?.canvasToken || tokens.masterToken === tokens.canvasToken) {
      tokens = {
        masterToken: generateHexToken(32),
        canvasToken: generateHexToken(32)
      }
      await api.storage.set(STORAGE_KEY_TOKENS, tokens)
    }
    state.masterToken = tokens.masterToken
    state.canvasToken = tokens.canvasToken

    const savedPolicy = await api.storage.get<Partial<PolicyConfig>>(STORAGE_KEY_POLICY).catch(() => null)
    if (savedPolicy && typeof savedPolicy === 'object') {
      state.policy = { ...DEFAULT_POLICY_CONFIG, ...savedPolicy }
    }

    const savedPaused = await api.storage.get<boolean>(STORAGE_KEY_PAUSED).catch(() => false)
    state.paused = Boolean(savedPaused)

    const savedOverrides = await api.storage
      .get<Record<string, LaunchOverrides>>(STORAGE_KEY_OVERRIDES)
      .catch(() => null)
    if (savedOverrides && typeof savedOverrides === 'object') {
      state.launchOverrides = savedOverrides
    }

    const savedSelection = await api.storage
      .get<Partial<CanvasSelectionPolicy>>(STORAGE_KEY_CANVAS_SELECTION)
      .catch(() => null)
    if (
      savedSelection &&
      typeof savedSelection === 'object' &&
      (savedSelection.mode === 'active_only' ||
        savedSelection.mode === 'custom' ||
        savedSelection.mode === 'none')
    ) {
      state.canvasSelection = {
        mode: savedSelection.mode,
        allowedTargetIds: Array.isArray(savedSelection.allowedTargetIds)
          ? savedSelection.allowedTargetIds.map(String).filter(Boolean)
          : []
      }
    }

    state.initialized = true
  }

  async function rotateTokens(): Promise<{ oldMasterToken: string; masterToken: string; canvasToken: string }> {
    const oldMasterToken = state.masterToken
    const next: StoredTokens = {
      masterToken: generateHexToken(32),
      canvasToken: generateHexToken(32)
    }
    await api.storage.set(STORAGE_KEY_TOKENS, next)
    state.masterToken = next.masterToken
    state.canvasToken = next.canvasToken
    state.needsAgentReconfig = true
    return { oldMasterToken, masterToken: next.masterToken, canvasToken: next.canvasToken }
  }

  async function setPort(port: number): Promise<void> {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      throw new BridgeError('VALIDATION_ERROR', `Invalid bridge port: ${port}`)
    }
    state.port = port
    await api.settings.set('bridgePort', port)
  }

  async function setAllowNoAuth(enabled: boolean): Promise<void> {
    state.allowNoAuth = Boolean(enabled)
    await api.settings.set('allowNoAuth', state.allowNoAuth)
  }

  async function setAutoReconnect(enabled: boolean): Promise<void> {
    state.autoReconnect = Boolean(enabled)
    await api.settings.set('autoReconnect', state.autoReconnect)
  }

  async function setPaused(paused: boolean): Promise<void> {
    state.paused = Boolean(paused)
    await api.storage.set(STORAGE_KEY_PAUSED, state.paused)
  }

  async function setPolicy(category: PolicyCategory, action: PolicyAction): Promise<void> {
    state.policy = { ...state.policy, [category]: action }
    await api.storage.set(STORAGE_KEY_POLICY, state.policy)
  }

  function recomputeAuthorizedFlags(): void {
    const mode = state.canvasSelection.mode
    const allowedSet = new Set(state.canvasSelection.allowedTargetIds)
    state.selectableCanvases = state.selectableCanvases.map((item) => ({
      ...item,
      authorized:
        mode === 'none'
          ? false
          : mode === 'custom'
            ? allowedSet.has(item.targetId) || allowedSet.has(item.canvasId)
            : item.isActiveTab
    }))
  }

  async function saveCanvasSelection(next: CanvasSelectionPolicy): Promise<void> {
    state.canvasSelection = {
      mode: next.mode,
      allowedTargetIds: [...next.allowedTargetIds]
    }
    recomputeAuthorizedFlags()
    await api.storage.set(STORAGE_KEY_CANVAS_SELECTION, state.canvasSelection)
  }

  async function setCanvasSelectionMode(mode: CanvasSelectionMode): Promise<void> {
    if (mode === 'active_only' || mode === 'none') {
      await saveCanvasSelection({ mode, allowedTargetIds: [] })
      return
    }
    const currentAuthorized = state.selectableCanvases
      .filter((c) => c.authorized)
      .map((c) => c.targetId)
    await saveCanvasSelection({ mode: 'custom', allowedTargetIds: currentAuthorized })
  }

  async function selectAllCanvases(): Promise<void> {
    const allIds = state.selectableCanvases.map((c) => c.targetId)
    if (allIds.length === 0) {
      await saveCanvasSelection({ mode: 'active_only', allowedTargetIds: [] })
      return
    }
    await saveCanvasSelection({ mode: 'custom', allowedTargetIds: allIds })
  }

  async function toggleCanvasTarget(targetId: string): Promise<void> {
    const baseIds =
      state.canvasSelection.mode === 'active_only'
        ? state.selectableCanvases.filter((c) => c.isActiveTab).map((c) => c.targetId)
        : state.canvasSelection.mode === 'custom'
          ? [...state.canvasSelection.allowedTargetIds]
          : []

    const nextSet = new Set(baseIds)
    if (nextSet.has(targetId)) {
      nextSet.delete(targetId)
    } else {
      nextSet.add(targetId)
    }

    const nextIds = Array.from(nextSet)
    if (nextIds.length === 0) {
      await saveCanvasSelection({ mode: 'none', allowedTargetIds: [] })
    } else {
      await saveCanvasSelection({ mode: 'custom', allowedTargetIds: nextIds })
    }
  }

  function reconcileSelectableCanvases(incoming: SelectableCanvasInfo[]): void {
    const liveIds = new Set(incoming.map((c) => c.targetId))
    const liveCanvasIds = new Set(incoming.map((c) => c.canvasId))
    let selectionChanged = false

    if (state.canvasSelection.mode === 'custom') {
      if (incoming.length === 0) {
        state.canvasSelection = { mode: 'active_only', allowedTargetIds: [] }
        selectionChanged = true
      } else {
        const pruned = state.canvasSelection.allowedTargetIds.filter(
          (id) => liveIds.has(id) || liveCanvasIds.has(id)
        )
        if (pruned.length === 0) {
          state.canvasSelection = { mode: 'active_only', allowedTargetIds: [] }
          selectionChanged = true
        } else if (pruned.length !== state.canvasSelection.allowedTargetIds.length) {
          state.canvasSelection = { mode: 'custom', allowedTargetIds: pruned }
          selectionChanged = true
        }
      }
    }

    state.selectableCanvases = incoming.map((item) => ({ ...item }))
    recomputeAuthorizedFlags()
    if (selectionChanged) {
      void api.storage.set(STORAGE_KEY_CANVAS_SELECTION, state.canvasSelection).catch(() => {})
    }
  }

  function getLaunchOverrides(appId: string): LaunchOverrides {
    const cur = state.launchOverrides[appId]
    if (!cur) return { extraArgs: [], removeArgs: [], env: {} }
    return {
      extraArgs: [...cur.extraArgs],
      removeArgs: [...cur.removeArgs],
      env: { ...cur.env }
    }
  }

  async function setLaunchOverrides(
    appId: string,
    overrides: Partial<LaunchOverrides>
  ): Promise<LaunchOverrides> {
    const prev = getLaunchOverrides(appId)
    const next: LaunchOverrides = {
      extraArgs: overrides.extraArgs ? overrides.extraArgs.map(String) : prev.extraArgs,
      removeArgs: overrides.removeArgs ? overrides.removeArgs.map(String) : prev.removeArgs,
      env: overrides.env ? { ...prev.env, ...overrides.env } : prev.env
    }
    state.launchOverrides = { ...state.launchOverrides, [appId]: next }
    await api.storage.set(STORAGE_KEY_OVERRIDES, state.launchOverrides)
    return next
  }

  async function clearLaunchOverrides(appId: string): Promise<void> {
    const copy = { ...state.launchOverrides }
    delete copy[appId]
    state.launchOverrides = copy
    await api.storage.set(STORAGE_KEY_OVERRIDES, state.launchOverrides)
  }

  function recordActivity(entry: ActivityLogEntry): void {
    state.activityLog.push(entry)
    if (state.activityLog.length > MAX_LOCAL_LOG) {
      state.activityLog.splice(0, state.activityLog.length - MAX_LOCAL_LOG)
    }
  }

  function clearActivityLog(): void {
    state.activityLog.splice(0, state.activityLog.length)
  }

  function registerCustomTool(def: CustomPluginToolDef, handler: CustomToolHandler): () => void {
    if (!def.name || !def.name.trim()) {
      throw new BridgeError('VALIDATION_ERROR', 'Custom tool name must be non-empty')
    }
    customToolRegistry.set(def.name, { def, handler })
    return () => {
      customToolRegistry.delete(def.name)
    }
  }

  function listCustomTools(): CustomPluginToolDef[] {
    return Array.from(customToolRegistry.values()).map((entry) => entry.def)
  }

  async function invokeCustomTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    const entry = customToolRegistry.get(name)
    if (!entry) {
      throw new BridgeError('TOOL_NOT_FOUND', `Custom plugin tool "${name}" is not registered`)
    }
    return await entry.handler(args)
  }

  return {
    state,
    init,
    rotateTokens,
    setPort,
    setAllowNoAuth,
    setAutoReconnect,
    setPaused,
    setPolicy,
    setCanvasSelectionMode,
    toggleCanvasTarget,
    selectAllCanvases,
    reconcileSelectableCanvases,
    getLaunchOverrides,
    setLaunchOverrides,
    clearLaunchOverrides,
    recordActivity,
    clearActivityLog,
    registerCustomTool,
    listCustomTools,
    invokeCustomTool
  }
}

export { EMPTY_LAUNCH_OVERRIDES }
