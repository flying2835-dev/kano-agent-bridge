import type { SerializedBridgeError } from './errors.js'

export const PROTOCOL_VERSION = '0.1.1'
export const DEFAULT_BRIDGE_PORT = 19527

export type PolicyCategory =
  | 'install_extension'
  | 'download_model'
  | 'app_lifecycle'
  | 'destructive_file'

export type PolicyAction = 'allow' | 'confirm' | 'deny'

export type PolicyConfig = Record<PolicyCategory, PolicyAction>

export const DEFAULT_POLICY_CONFIG: Readonly<PolicyConfig> = Object.freeze({
  install_extension: 'confirm',
  download_model: 'confirm',
  app_lifecycle: 'confirm',
  destructive_file: 'confirm'
})

export interface CallerInfo {
  clientName: string
  transport: 'mcp-http' | 'mcp-stdio' | 'rest' | 'internal'
  sessionId?: string
}

export interface InvokeRequest {
  type: 'invoke'
  requestId: string
  tool: string
  params: Record<string, unknown>
  caller: CallerInfo
  timeoutMs: number
}

export interface InvokeReply {
  type?: 'reply'
  requestId: string
  ok: boolean
  result?: unknown
  error?: SerializedBridgeError
}

export interface KanoAppSummary {
  id: string
  pluginId: string
  name: string
  path: string
  status: string
  phase?: string
  webUrl?: string
}

export interface LaunchOverrides {
  extraArgs: string[]
  removeArgs: string[]
  env: Record<string, string>
}

export const EMPTY_LAUNCH_OVERRIDES: Readonly<LaunchOverrides> = Object.freeze({
  extraArgs: [],
  removeArgs: [],
  env: {}
})

export interface CustomPluginToolDef {
  name: string
  description: string
  pluginId: string
  mutating: boolean
  policyCategory?: PolicyCategory
  inputSchema: JsonSchemaObject
}

export interface KanoStateSnapshot {
  kanoVersion: string
  pluginVersion: string
  paused: boolean
  allowNoAuth: boolean
  autoReconnect?: boolean
  policy: PolicyConfig
  apps: KanoAppSummary[]
  launchOverrides: Record<string, LaunchOverrides>
  customTools: CustomPluginToolDef[]
  canvasSelection?: CanvasSelectionPolicy
  updatedAt: string
}

export interface CanvasOpenWorkflowTab {
  path: string
  name: string
  isActive: boolean
  nodeCount?: number
}

export type CanvasSelectionMode = 'active_only' | 'custom' | 'none'

export interface CanvasSelectionPolicy {
  mode: CanvasSelectionMode
  allowedTargetIds: string[]
}

export const DEFAULT_CANVAS_SELECTION: Readonly<CanvasSelectionPolicy> = Object.freeze({
  mode: 'active_only',
  allowedTargetIds: []
})

export interface CanvasRegistration {
  canvasId: string
  comfyUrl: string
  workflowName: string
  nodeCount: number
  title?: string
  connectedAt?: string
  lastSeenAt?: string
  openWorkflows?: CanvasOpenWorkflowTab[]
  activeWorkflowPath?: string
}

export interface SelectableCanvasInfo {
  targetId: string
  canvasId: string
  comfyUrl: string
  workflowPath?: string
  workflowName: string
  nodeCount?: number
  isActiveTab: boolean
  authorized: boolean
  title?: string
  connectedAt?: string
  lastSeenAt?: string
}

const TARGET_ID_SEPARATOR = '::'

export function buildCanvasTargetId(canvasId: string, workflowPath?: string): string {
  const cleanCanvasId = canvasId.trim()
  const cleanPath = typeof workflowPath === 'string' ? workflowPath.trim() : ''
  return cleanPath ? `${cleanCanvasId}${TARGET_ID_SEPARATOR}${cleanPath}` : cleanCanvasId
}

export function parseCanvasTargetId(targetId: string): { canvasId: string; workflowPath?: string } {
  const trimmed = targetId.trim()
  const idx = trimmed.indexOf(TARGET_ID_SEPARATOR)
  if (idx <= 0) {
    return { canvasId: trimmed }
  }
  const canvasId = trimmed.slice(0, idx)
  const workflowPath = trimmed.slice(idx + TARGET_ID_SEPARATOR.length)
  return workflowPath ? { canvasId, workflowPath } : { canvasId }
}

export function expandSelectableCanvases(
  canvases: readonly CanvasRegistration[],
  selection?: CanvasSelectionPolicy | null
): SelectableCanvasInfo[] {
  const mode: CanvasSelectionMode = selection?.mode ?? DEFAULT_CANVAS_SELECTION.mode
  const allowedSet = new Set(Array.isArray(selection?.allowedTargetIds) ? selection.allowedTargetIds : [])

  const isAuthorized = (targetId: string, canvasId: string, isActiveTab: boolean): boolean => {
    if (mode === 'none') return false
    if (mode === 'custom') {
      return allowedSet.has(targetId) || allowedSet.has(canvasId)
    }
    return isActiveTab
  }

  const out: SelectableCanvasInfo[] = []
  for (const canvas of canvases) {
    const tabs = Array.isArray(canvas.openWorkflows) && canvas.openWorkflows.length > 0 ? canvas.openWorkflows : null
    if (tabs) {
      for (const tab of tabs) {
        const targetId = buildCanvasTargetId(canvas.canvasId, tab.path)
        const isActiveTab = Boolean(tab.isActive)
        out.push({
          targetId,
          canvasId: canvas.canvasId,
          comfyUrl: canvas.comfyUrl,
          workflowPath: tab.path,
          workflowName: tab.name || tab.path,
          nodeCount: typeof tab.nodeCount === 'number' ? tab.nodeCount : isActiveTab ? canvas.nodeCount : undefined,
          isActiveTab,
          authorized: isAuthorized(targetId, canvas.canvasId, isActiveTab),
          title: canvas.title,
          connectedAt: canvas.connectedAt,
          lastSeenAt: canvas.lastSeenAt
        })
      }
    } else {
      const targetId = buildCanvasTargetId(canvas.canvasId)
      out.push({
        targetId,
        canvasId: canvas.canvasId,
        comfyUrl: canvas.comfyUrl,
        workflowName: canvas.workflowName,
        nodeCount: canvas.nodeCount,
        isActiveTab: true,
        authorized: isAuthorized(targetId, canvas.canvasId, true),
        title: canvas.title,
        connectedAt: canvas.connectedAt,
        lastSeenAt: canvas.lastSeenAt
      })
    }
  }
  return out
}

export interface ActivityLogEntry {
  id: string
  timestamp: string
  caller: CallerInfo
  tool: string
  summary: string
  ok: boolean
  durationMs: number
  errorCode?: string
  errorMessage?: string
}

export interface ConnectedAgentInfo {
  id: string
  clientName: string
  transport: CallerInfo['transport']
  connectedAt: string
  lastSeenAt: string
  callCount: number
}

export interface JsonSchemaProperty {
  type?: string | string[]
  description?: string
  enum?: readonly unknown[]
  items?: JsonSchemaProperty
  properties?: Record<string, JsonSchemaProperty>
  required?: readonly string[]
  additionalProperties?: boolean | JsonSchemaProperty
  default?: unknown
  minimum?: number
  maximum?: number
}

export interface JsonSchemaObject {
  type: 'object'
  properties: Record<string, JsonSchemaProperty>
  required?: readonly string[]
  additionalProperties?: boolean
}

export type ToolNamespace = 'kano' | 'canvas' | 'comfy' | 'bridge'

export interface ToolDefinition {
  name: string
  namespace: ToolNamespace
  description: string
  mutating: boolean
  policyCategory?: PolicyCategory
  inputSchema: JsonSchemaObject
}

export interface CanvasBridgeFileConfig {
  bridgeUrl: string
  canvasToken: string
  version: string
}
