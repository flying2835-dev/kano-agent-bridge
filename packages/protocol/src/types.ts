import type { SerializedBridgeError } from './errors.js'

export const PROTOCOL_VERSION = '0.1.0'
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
  policy: PolicyConfig
  apps: KanoAppSummary[]
  launchOverrides: Record<string, LaunchOverrides>
  customTools: CustomPluginToolDef[]
  updatedAt: string
}

export interface CanvasRegistration {
  canvasId: string
  comfyUrl: string
  workflowName: string
  nodeCount: number
  title?: string
  connectedAt?: string
  lastSeenAt?: string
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
