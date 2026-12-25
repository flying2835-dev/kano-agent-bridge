import { describe, expect, it } from 'vitest'
import {
  BridgeError,
  CORE_TOOL_CATALOG,
  DEFAULT_CANVAS_SELECTION,
  DEFAULT_POLICY_CONFIG,
  buildCanvasBridgeConfig,
  buildCanvasTargetId,
  expandSelectableCanvases,
  generateAgentConfigs,
  getCoreToolDefinition,
  getToolPolicyCategory,
  isToolMutating,
  parseCanvasTargetId,
  serializeBridgeError,
  toOpenAiTools,
  toOpenApiSpec
} from '../src/index.js'

describe('protocol core catalog and schemas', () => {
  it('defines exactly 32 unique core tools with explicit mutating flags and policy categories', () => {
    expect(CORE_TOOL_CATALOG).toHaveLength(32)
    const names = CORE_TOOL_CATALOG.map((t) => t.name)
    expect(new Set(names).size).toBe(32)

    const kanoTools = names.filter((n) => n.startsWith('kano_'))
    const canvasTools = names.filter((n) => n.startsWith('canvas_'))
    const comfyTools = names.filter((n) => n.startsWith('comfy_'))
    const bridgeTools = names.filter((n) => n.startsWith('bridge_'))

    expect(kanoTools).toHaveLength(12)
    expect(canvasTools).toHaveLength(13)
    expect(comfyTools).toHaveLength(6)
    expect(bridgeTools).toHaveLength(1)

    for (const tool of CORE_TOOL_CATALOG) {
      expect(typeof tool.mutating).toBe('boolean')
      expect(tool.inputSchema.type).toBe('object')
    }

    expect(isToolMutating('kano_get_status')).toBe(false)
    expect(isToolMutating('canvas_outline')).toBe(false)
    expect(isToolMutating('canvas_set_widgets')).toBe(true)
    expect(isToolMutating('kano_download_model')).toBe(true)
    expect(getToolPolicyCategory('kano_download_model')).toBe('download_model')
    expect(getToolPolicyCategory('kano_extensions', { action: 'install' })).toBe('install_extension')
    expect(getToolPolicyCategory('kano_extensions', { action: 'list' })).toBeUndefined()
    expect(getToolPolicyCategory('kano_control_app', { action: 'restart' })).toBe('app_lifecycle')
    expect(getToolPolicyCategory('kano_control_app', { action: 'open_tab' })).toBeUndefined()
    expect(getToolPolicyCategory('canvas_workflow', { action: 'clear' })).toBe('destructive_file')
    expect(getToolPolicyCategory('canvas_workflow', { action: 'list' })).toBeUndefined()
    expect(getCoreToolDefinition('kano_launch_overrides')?.mutating).toBe(true)
    expect(DEFAULT_POLICY_CONFIG.install_extension).toBe('confirm')
    expect(DEFAULT_POLICY_CONFIG.download_model).toBe('confirm')
    expect(DEFAULT_POLICY_CONFIG.app_lifecycle).toBe('confirm')
    expect(DEFAULT_POLICY_CONFIG.destructive_file).toBe('confirm')
  })

  it('exports valid OpenAI tools and OpenAPI 3.1 spec', () => {
    const openAiTools = toOpenAiTools(CORE_TOOL_CATALOG)
    expect(openAiTools).toHaveLength(32)
    expect(openAiTools[0]?.type).toBe('function')
    expect(openAiTools[0]?.function.name).toBeTruthy()
    expect(openAiTools[0]?.function.parameters.type).toBe('object')

    const spec = toOpenApiSpec({ port: 19527, version: '0.1.0', tools: CORE_TOOL_CATALOG })
    expect(spec.openapi).toBe('3.1.0')
    expect(spec.servers[0]?.url).toBe('http://127.0.0.1:19527')
    expect(spec.components.securitySchemes.bearerAuth.type).toBe('http')
    expect(spec.paths['/api/v1/tools/kano_get_status']).toBeDefined()
    expect(spec.paths['/api/v1/tools/canvas_set_widgets']).toBeDefined()
  })

  it('keeps canvas bridge config strictly scoped to canvasToken and never leaks masterToken', () => {
    const cfg = buildCanvasBridgeConfig({
      port: 19527,
      canvasToken: 'canvas-secret-123',
      version: '0.1.0'
    })
    expect(cfg).toEqual({
      bridgeUrl: 'ws://127.0.0.1:19527/bridge/canvas',
      canvasToken: 'canvas-secret-123',
      version: '0.1.0'
    })
    expect(JSON.stringify(cfg)).not.toContain('masterToken')
  })

  it('generates agent configs in both local and npx modes without leaking canvasToken to HTTP agents', () => {
    const localConfigs = generateAgentConfigs({
      port: 19527,
      masterToken: 'master-tok-abc',
      canvasToken: 'canvas-tok-xyz',
      mode: 'local',
      localCliPath: 'E:/kano-agent-bridge/packages/mcp-server/dist/cli.js'
    })

    expect(localConfigs.daemon_start.command).toContain('E:/kano-agent-bridge/packages/mcp-server/dist/cli.js')
    expect(localConfigs.daemon_start.command).toContain('master-tok-abc')
    expect(localConfigs.daemon_start.command).toContain('canvas-tok-xyz')

    expect(localConfigs.antigravity.httpSnippet).toContain('http://127.0.0.1:19527/mcp')
    expect(localConfigs.antigravity.httpSnippet).toContain('master-tok-abc')
    expect(localConfigs.antigravity.httpSnippet).not.toContain('canvas-tok-xyz')

    expect(localConfigs.deepseek_dsh.httpSnippet).toContain('@deepseek-ai/dsh-mcp-client')
    expect(localConfigs.deepseek_dsh.httpSnippet).toContain('master-tok-abc')
    expect(localConfigs.deepseek_dsh.httpSnippet).not.toContain('canvas-tok-xyz')

    expect(localConfigs.workbuddy.httpSnippet).toContain('http://127.0.0.1:19527/mcp')
    expect(localConfigs.workbuddy.httpSnippet).not.toContain('canvas-tok-xyz')

    expect(localConfigs.claude_cursor.stdioSnippet).toContain('E:/kano-agent-bridge/packages/mcp-server/dist/cli.js')
    expect(localConfigs.generic_mcp.httpSnippet).toContain('http://127.0.0.1:19527/mcp')
    expect(localConfigs.generic_http.curlSnippet).toContain('/api/v1/tools/kano_get_status')
    expect(localConfigs.generic_http.curlSnippet).not.toContain('canvas-tok-xyz')

    const npxConfigs = generateAgentConfigs({
      port: 19527,
      masterToken: 'master-tok-abc',
      canvasToken: 'canvas-tok-xyz',
      mode: 'npx'
    })
    expect(npxConfigs.daemon_start.command).toContain('npx -y kano-agent-bridge-mcp')
    expect(npxConfigs.antigravity.stdioSnippet).toContain('kano-agent-bridge-mcp')
  })

  it('serializes BridgeError and generic errors safely', () => {
    const err = new BridgeError('BRIDGE_PAUSED', 'Paused by user', { paused: true })
    expect(serializeBridgeError(err)).toEqual({
      code: 'BRIDGE_PAUSED',
      message: 'Paused by user',
      details: { paused: true }
    })
    expect(serializeBridgeError(new Error('boom'))).toEqual({
      code: 'EXECUTION_ERROR',
      message: 'boom'
    })
  })

  it('test_canvas_target_id_roundtrip_and_selection_modes', () => {
    expect(buildCanvasTargetId('canvas-1')).toBe('canvas-1')
    expect(buildCanvasTargetId('canvas-1', 'workflows/upscale.json')).toBe('canvas-1::workflows/upscale.json')
    expect(parseCanvasTargetId('canvas-1')).toEqual({ canvasId: 'canvas-1' })
    expect(parseCanvasTargetId('canvas-1::workflows/upscale.json')).toEqual({
      canvasId: 'canvas-1',
      workflowPath: 'workflows/upscale.json'
    })
    expect(DEFAULT_CANVAS_SELECTION).toEqual({ mode: 'active_only', allowedTargetIds: [] })

    const canvases = [
      {
        canvasId: 'canvas-1',
        comfyUrl: 'http://127.0.0.1:8188',
        workflowName: 'MainGen',
        nodeCount: 95,
        activeWorkflowPath: 'workflows/MainGen.json',
        openWorkflows: [
          { path: 'workflows/MainGen.json', name: 'MainGen', isActive: true, nodeCount: 95 },
          { path: 'workflows/Upscale.json', name: 'Upscale', isActive: false, nodeCount: 24 }
        ]
      },
      {
        canvasId: 'canvas-2',
        comfyUrl: 'http://127.0.0.1:8189',
        workflowName: 'LegacySingle',
        nodeCount: 12
      }
    ]

    // Default active_only: active tab in window 1 + legacy window 2 authorized; background tab NOT authorized
    const activeOnly = expandSelectableCanvases(canvases)
    expect(activeOnly).toHaveLength(3)
    expect(activeOnly.map((c) => [c.targetId, c.authorized, c.isActiveTab])).toEqual([
      ['canvas-1::workflows/MainGen.json', true, true],
      ['canvas-1::workflows/Upscale.json', false, false],
      ['canvas-2', true, true]
    ])

    // Custom multi-select across tabs and windows
    const custom = expandSelectableCanvases(canvases, {
      mode: 'custom',
      allowedTargetIds: ['canvas-1::workflows/Upscale.json', 'canvas-2']
    })
    expect(custom.filter((c) => c.authorized).map((c) => c.targetId)).toEqual([
      'canvas-1::workflows/Upscale.json',
      'canvas-2'
    ])

    // None mode: zero authorized
    const none = expandSelectableCanvases(canvases, { mode: 'none', allowedTargetIds: ['canvas-2'] })
    expect(none.every((c) => !c.authorized)).toBe(true)
  })
})
