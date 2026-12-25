import type { JsonSchemaObject, PolicyCategory, ToolDefinition } from './types.js'

const obj = (
  properties: JsonSchemaObject['properties'],
  required?: readonly string[]
): JsonSchemaObject => ({
  type: 'object',
  properties,
  ...(required && required.length > 0 ? { required } : {}),
  additionalProperties: false
})

export const CORE_TOOL_CATALOG: readonly ToolDefinition[] = Object.freeze([
  // --- Kano Launcher, Hardware, Models, Extensions & Gallery (12) ---
  {
    name: 'kano_get_status',
    namespace: 'kano',
    description:
      'Get unified status of Bridge daemon, Kano connection, ComfyUI instances, active canvases, GPU/VRAM summary, pause state, and active launch overrides.',
    mutating: false,
    inputSchema: obj({})
  },
  {
    name: 'kano_list_apps',
    namespace: 'kano',
    description: 'List all Kano-managed applications with runtime status, phase, install path, and webUrl.',
    mutating: false,
    inputSchema: obj({
      plugin_id: { type: 'string', description: 'Optional filter by Kano app pluginId (e.g. "comfyui").' }
    })
  },
  {
    name: 'kano_control_app',
    namespace: 'kano',
    description:
      'Start, stop, or restart a Kano app (optionally waiting until ready), or switch tabs inside Kano UI.',
    mutating: true,
    policyCategory: 'app_lifecycle',
    inputSchema: obj(
      {
        app_id: { type: 'string', description: 'Target Kano app ID (defaults to primary ComfyUI app).' },
        action: { type: 'string', enum: ['start', 'stop', 'restart', 'open_tab'] },
        tab: {
          type: 'string',
          description: 'Tab target for open_tab (e.g. webui, models, extensions, gallery, workflows, config).'
        },
        wait_ready: { type: 'boolean', description: 'Wait until launch session reaches ready state.' },
        timeout_ms: { type: 'number', description: 'Max wait time in ms (default 120000).' }
      },
      ['action']
    )
  },
  {
    name: 'kano_get_app_logs',
    namespace: 'kano',
    description: 'Read recent launch and runtime logs of a Kano app (bounded to max 200 lines).',
    mutating: false,
    inputSchema: obj({
      app_id: { type: 'string', description: 'Target Kano app ID (defaults to primary ComfyUI app).' },
      lines: { type: 'number', minimum: 1, maximum: 200, description: 'Number of tail lines (default 80, max 200).' },
      search: { type: 'string', description: 'Optional case-insensitive substring filter.' }
    })
  },
  {
    name: 'kano_launch_overrides',
    namespace: 'kano',
    description:
      'Get, set, or clear persistent ComfyUI launch CLI arg and environment variable overrides applied via Kano launchPipeline.',
    mutating: true,
    policyCategory: 'app_lifecycle',
    inputSchema: obj(
      {
        app_id: { type: 'string', description: 'Target ComfyUI app ID (defaults to primary ComfyUI app).' },
        action: { type: 'string', enum: ['get', 'set', 'clear'] },
        extra_args: { type: 'array', items: { type: 'string' }, description: 'Extra CLI args to append at launch.' },
        remove_args: { type: 'array', items: { type: 'string' }, description: 'CLI args to strip at launch.' },
        env: {
          type: 'object',
          additionalProperties: { type: 'string' },
          description: 'Environment variables to merge at launch.'
        }
      },
      ['action']
    )
  },
  {
    name: 'kano_get_hardware',
    namespace: 'kano',
    description: 'Read real-time CPU, system memory, and GPU VRAM/utilization/temperature snapshot from Kano.',
    mutating: false,
    inputSchema: obj({
      refresh: { type: 'boolean', description: 'Request a fresh hardware sample before returning.' }
    })
  },
  {
    name: 'kano_list_models',
    namespace: 'kano',
    description: 'List locally installed models for a Kano app with optional type/query filter and pagination.',
    mutating: false,
    inputSchema: obj({
      app_id: { type: 'string', description: 'Target Kano app ID (defaults to primary ComfyUI app).' },
      model_type: { type: 'string', description: 'Optional category/type filter (checkpoint, lora, vae, etc.).' },
      search: { type: 'string', description: 'Optional filename/path substring filter.' },
      limit: { type: 'number', minimum: 1, maximum: 200 },
      offset: { type: 'number', minimum: 0 }
    })
  },
  {
    name: 'kano_search_models',
    namespace: 'kano',
    description:
      'Search HuggingFace and/or Civitai public model catalogs for downloadable files, optionally opening Kano model market UI.',
    mutating: false,
    inputSchema: obj(
      {
        query: { type: 'string', description: 'Model search keywords.' },
        source: { type: 'string', enum: ['huggingface', 'civitai', 'all'], description: 'Catalog source (default all).' },
        model_type: { type: 'string', description: 'Optional model type filter (checkpoint, lora, vae, etc.).' },
        limit: { type: 'number', minimum: 1, maximum: 30 },
        open_market_ui: { type: 'boolean', description: 'Also open Kano built-in model market search page.' }
      },
      ['query']
    )
  },
  {
    name: 'kano_download_model',
    namespace: 'kano',
    description:
      'Enqueue a model download into Kano native resumable downloader, resolving model_type to ComfyUI models subdirectory safely.',
    mutating: true,
    policyCategory: 'download_model',
    inputSchema: obj(
      {
        url: { type: 'string', description: 'Direct HTTPS download URL.' },
        app_id: { type: 'string', description: 'Target ComfyUI app ID (defaults to primary ComfyUI app).' },
        model_type: {
          type: 'string',
          enum: [
            'checkpoint',
            'lora',
            'vae',
            'controlnet',
            'upscaler',
            'embedding',
            'clip',
            'unet',
            'diffusion_model',
            'text_encoder'
          ],
          description: 'Model type auto-mapped to ComfyUI models/<subdir>.'
        },
        directory: {
          type: 'string',
          description: 'Optional target directory (must reside within the ComfyUI app directory).'
        },
        filename: { type: 'string', description: 'Optional output filename.' }
      },
      ['url']
    )
  },
  {
    name: 'kano_list_downloads',
    namespace: 'kano',
    description: 'List active and recent Kano download queue tasks with progress and file paths.',
    mutating: false,
    inputSchema: obj({})
  },
  {
    name: 'kano_extensions',
    namespace: 'kano',
    description:
      'Manage ComfyUI custom-node extensions: list installed nodes, search ComfyUI Registry/Manager market, install via git+pip (never auto-running install.py), or toggle enabled state.',
    mutating: true,
    policyCategory: 'install_extension',
    inputSchema: obj(
      {
        action: { type: 'string', enum: ['list', 'search_market', 'install', 'toggle'] },
        app_id: { type: 'string', description: 'Target ComfyUI app ID (defaults to primary ComfyUI app).' },
        query: { type: 'string', description: 'Search keyword for list/search_market.' },
        limit: { type: 'number', minimum: 1, maximum: 50 },
        repo_url: { type: 'string', description: 'Git repository URL for install.' },
        dir_name: { type: 'string', description: 'Optional safe folder name under custom_nodes/.' },
        extension_id: { type: 'string', description: 'Extension folder/ID for toggle.' },
        enabled: { type: 'boolean', description: 'Desired enabled state for toggle.' },
        use_manager: {
          type: 'boolean',
          description: 'Optional: coordinate with running ComfyUI-Manager API when available.'
        }
      },
      ['action']
    )
  },
  {
    name: 'kano_gallery',
    namespace: 'kano',
    description:
      'Query Kano output gallery, inspect full prompt/workflow metadata, favorite/tag outputs, or move outputs to trash.',
    mutating: true,
    inputSchema: obj(
      {
        action: { type: 'string', enum: ['query', 'detail', 'favorite', 'tag', 'trash'] },
        app_id: { type: 'string', description: 'Target app ID whose output folder is queried.' },
        search: { type: 'string' },
        kind: { type: 'string', enum: ['all', 'image', 'video'] },
        favorite_only: { type: 'boolean' },
        limit: { type: 'number', minimum: 1, maximum: 100 },
        offset: { type: 'number', minimum: 0 },
        path: { type: 'string', description: 'Single file path for detail.' },
        paths: { type: 'array', items: { type: 'string' }, description: 'File paths for favorite/tag/trash.' },
        favorite: { type: 'boolean' },
        tag_name: { type: 'string', description: 'Tag name to apply/create.' },
        remove_tag: { type: 'boolean' }
      },
      ['action']
    )
  },

  // --- ComfyUI Live Canvas Control (13) ---
  {
    name: 'canvas_status',
    namespace: 'canvas',
    description:
      'List connected ComfyUI live WebUI canvases inside Kano and report active workflow name, node/group counts, viewport, and last error.',
    mutating: false,
    inputSchema: obj({
      canvas_id: {
        type: 'string',
        description: 'Optional target canvas ID (or multi-tab targetId returned by canvas_status / kano_get_status).'
      }
    })
  },
  {
    name: 'canvas_outline',
    namespace: 'canvas',
    description:
      'Compact, token-safe structural outline of the open ComfyUI canvas (groups + filtered/paginated nodes for 100+ node graphs).',
    mutating: false,
    inputSchema: obj({
      canvas_id: { type: 'string' },
      search: { type: 'string', description: 'Filter nodes by title, type, or widget value substring.' },
      group: { type: 'string', description: 'Filter nodes belonging to a named group.' },
      node_type: { type: 'string', description: 'Filter nodes by class/type substring.' },
      interactive_only: { type: 'boolean', description: 'Return only nodes with editable widgets or DOM controls.' },
      limit: { type: 'number', minimum: 1, maximum: 100, description: 'Max nodes returned (default 40).' },
      offset: { type: 'number', minimum: 0 }
    })
  },
  {
    name: 'canvas_inspect_node',
    namespace: 'canvas',
    description:
      'Inspect 1-10 nodes in depth: all widgets (values + combo options), custom DOM widget buttons/controls (e.g. UIL_SmartLoRA_UI), ports, links, and mode.',
    mutating: false,
    inputSchema: obj({
      canvas_id: { type: 'string' },
      node_ids: { type: 'array', items: { type: ['number', 'string'] }, description: 'Explicit node IDs (max 10).' },
      title_query: { type: 'string', description: 'Match nodes by title substring (max 10).' }
    })
  },
  {
    name: 'canvas_set_widgets',
    namespace: 'canvas',
    description:
      'Batch-update widget values on live canvas nodes inside a single Ctrl+Z transaction, firing real widget callbacks and canvas redraw.',
    mutating: true,
    inputSchema: obj(
      {
        canvas_id: { type: 'string' },
        updates: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              node_id: { type: ['number', 'string'] },
              title: { type: 'string', description: 'Unique node title if node_id omitted.' },
              widget: { type: 'string', description: 'Widget name.' },
              value: { description: 'New widget value.' }
            },
            required: ['widget', 'value']
          }
        }
      },
      ['updates']
    )
  },
  {
    name: 'canvas_click_control',
    namespace: 'canvas',
    description:
      'Safely click a button/tab inside a node custom DOM widget (e.g. UIL_SmartLoRA_UI mode switches) without eval, returning refreshed widget state.',
    mutating: true,
    inputSchema: obj(
      {
        canvas_id: { type: 'string' },
        node_id: { type: ['number', 'string'] },
        title: { type: 'string', description: 'Unique node title if node_id omitted.' },
        label: { type: 'string', description: 'Visible button/tab label text to click.' },
        index: { type: 'number', minimum: 0, description: 'Optional 0-based button index within matching controls.' }
      },
      []
    )
  },
  {
    name: 'canvas_edit_nodes',
    namespace: 'canvas',
    description:
      'Batch add, remove, move, resize, retitle, recolor, or change mode (active/mute/bypass) of live canvas nodes in a single Ctrl+Z undo step.',
    mutating: true,
    inputSchema: obj(
      {
        canvas_id: { type: 'string' },
        operations: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              op: { type: 'string', enum: ['add', 'remove', 'update'] },
              node_id: { type: ['number', 'string'] },
              class_type: { type: 'string' },
              title: { type: 'string' },
              pos: { type: 'array', items: { type: 'number' } },
              size: { type: 'array', items: { type: 'number' } },
              color: { type: 'string' },
              bgcolor: { type: 'string' },
              mode: { type: 'string', enum: ['active', 'mute', 'bypass'] }
            },
            required: ['op']
          }
        }
      },
      ['operations']
    )
  },
  {
    name: 'canvas_wire',
    namespace: 'canvas',
    description: 'Batch connect or disconnect node output/input slots by slot name or numeric index.',
    mutating: true,
    inputSchema: obj(
      {
        canvas_id: { type: 'string' },
        operations: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              op: { type: 'string', enum: ['connect', 'disconnect'] },
              from_node_id: { type: ['number', 'string'] },
              from_slot: { type: ['string', 'number'] },
              to_node_id: { type: ['number', 'string'] },
              to_slot: { type: ['string', 'number'] }
            },
            required: ['op', 'to_node_id', 'to_slot']
          }
        }
      },
      ['operations']
    )
  },
  {
    name: 'canvas_subgraph',
    namespace: 'canvas',
    description: 'List, inspect, enter, or exit ComfyUI Nodes 2.0 subgraphs on the live canvas.',
    mutating: true,
    inputSchema: obj(
      {
        canvas_id: { type: 'string' },
        action: { type: 'string', enum: ['list', 'inspect', 'enter', 'exit'] },
        node_id: { type: ['number', 'string'], description: 'Subgraph node ID for inspect/enter.' }
      },
      ['action']
    )
  },
  {
    name: 'canvas_workflow',
    namespace: 'canvas',
    description:
      'List saved ComfyUI workflows, open/load a workflow onto the live canvas, save the current workflow, create new, or clear canvas.',
    mutating: true,
    inputSchema: obj(
      {
        canvas_id: { type: 'string' },
        action: { type: 'string', enum: ['list', 'open', 'load_json', 'save', 'new', 'clear'] },
        name: { type: 'string', description: 'Workflow filename/path relative to user/default/workflows.' },
        workflow_json: { type: 'object', additionalProperties: true, description: 'Workflow JSON object for load_json.' }
      },
      ['action']
    )
  },
  {
    name: 'canvas_run',
    namespace: 'canvas',
    description:
      'Trigger app.queuePrompt() on the live ComfyUI canvas (preserving frontend custom widgets), optionally waiting for completion and returning output files/errors.',
    mutating: true,
    inputSchema: obj({
      canvas_id: { type: 'string' },
      comfy_url: { type: 'string' },
      batch_count: { type: 'number', minimum: 1, maximum: 16 },
      wait: { type: 'boolean', description: 'Wait for execution completion (default true).' },
      timeout_ms: { type: 'number', description: 'Execution timeout in ms (default 300000).' }
    })
  },
  {
    name: 'canvas_interrupt',
    namespace: 'canvas',
    description: 'Interrupt the currently executing ComfyUI generation task.',
    mutating: true,
    inputSchema: obj({
      canvas_id: { type: 'string' },
      comfy_url: { type: 'string' }
    })
  },
  {
    name: 'canvas_screenshot',
    namespace: 'canvas',
    description:
      'Capture a PNG screenshot of the live ComfyUI canvas (compositing Nodes 2.0 Vue DOM & UIL_SmartLoRA_UI overlays over LiteGraph canvas) and save to a local temp path.',
    mutating: false,
    inputSchema: obj({
      canvas_id: { type: 'string' },
      node_id: { type: ['number', 'string'], description: 'Optional node ID to center on before capturing.' },
      include_base64: { type: 'boolean', description: 'Also return base64 PNG data (default false to save context).' }
    })
  },
  {
    name: 'canvas_viewport',
    namespace: 'canvas',
    description: 'Fit view, center on a specific node ID, or set zoom scale on the live ComfyUI canvas.',
    mutating: false,
    inputSchema: obj(
      {
        canvas_id: { type: 'string' },
        action: { type: 'string', enum: ['fit', 'center_node', 'zoom'] },
        node_id: { type: ['number', 'string'] },
        scale: { type: 'number', minimum: 0.1, maximum: 4 }
      },
      ['action']
    )
  },

  // --- ComfyUI Headless API, Media & Dynamic Plugin Extensions (7) ---
  {
    name: 'comfy_node_info',
    namespace: 'comfy',
    description: 'Query ComfyUI /object_info node schemas by search keyword or exact class names (bounded output).',
    mutating: false,
    inputSchema: obj({
      comfy_url: { type: 'string' },
      class_names: { type: 'array', items: { type: 'string' } },
      search: { type: 'string' },
      limit: { type: 'number', minimum: 1, maximum: 30 }
    })
  },
  {
    name: 'comfy_upload_image',
    namespace: 'comfy',
    description: 'Upload a local image/mask file to ComfyUI input/ folder via /upload/image for reference-image or img2img workflows.',
    mutating: true,
    inputSchema: obj(
      {
        file_path: { type: 'string', description: 'Absolute local file path to upload.' },
        comfy_url: { type: 'string' },
        subfolder: { type: 'string' },
        overwrite: { type: 'boolean' },
        image_type: { type: 'string', enum: ['input', 'temp'] }
      },
      ['file_path']
    )
  },
  {
    name: 'comfy_queue_status',
    namespace: 'comfy',
    description: 'Inspect running and pending ComfyUI queue items (/queue) and backend system stats (/system_stats).',
    mutating: false,
    inputSchema: obj({
      comfy_url: { type: 'string' }
    })
  },
  {
    name: 'comfy_get_history',
    namespace: 'comfy',
    description: 'Read execution history and output file metadata from ComfyUI /history.',
    mutating: false,
    inputSchema: obj({
      comfy_url: { type: 'string' },
      prompt_id: { type: 'string' },
      limit: { type: 'number', minimum: 1, maximum: 30 }
    })
  },
  {
    name: 'comfy_run_api_workflow',
    namespace: 'comfy',
    description: 'Headless fallback: submit an API-format workflow JSON directly to ComfyUI /prompt and optionally wait for outputs.',
    mutating: true,
    inputSchema: obj(
      {
        workflow: { type: 'object', additionalProperties: true, description: 'ComfyUI API prompt JSON object.' },
        comfy_url: { type: 'string' },
        wait: { type: 'boolean', description: 'Wait for completion (default true).' },
        timeout_ms: { type: 'number' }
      },
      ['workflow']
    )
  },
  {
    name: 'comfy_get_output',
    namespace: 'comfy',
    description: 'Resolve absolute local disk path, dimensions, and metadata for a ComfyUI output image/video.',
    mutating: false,
    inputSchema: obj(
      {
        filename: { type: 'string' },
        subfolder: { type: 'string' },
        output_type: { type: 'string', enum: ['output', 'temp', 'input'] },
        comfy_url: { type: 'string' }
      },
      ['filename']
    )
  },
  {
    name: 'bridge_custom_tools',
    namespace: 'bridge',
    description:
      'List or invoke dynamic custom tools registered by other Kano plugins via defineService("kano:agent-bridge").',
    mutating: true,
    inputSchema: obj(
      {
        action: { type: 'string', enum: ['list', 'invoke'] },
        tool_name: { type: 'string', description: 'Custom tool name for invoke.' },
        arguments: { type: 'object', additionalProperties: true, description: 'Arguments passed to custom tool.' }
      },
      ['action']
    )
  }
])

const CORE_TOOL_MAP = new Map<string, ToolDefinition>(CORE_TOOL_CATALOG.map((t) => [t.name, t]))

export function getCoreToolDefinition(name: string): ToolDefinition | undefined {
  return CORE_TOOL_MAP.get(name)
}

/**
 * Single source of truth for whether a tool invocation mutates state/executes jobs.
 * Shared by both MCP Bridge SecurityGuard and Kano Plugin PolicyGate.
 */
export function isToolMutating(name: string, params?: Record<string, unknown>): boolean {
  const action = typeof params?.action === 'string' ? params.action : undefined
  switch (name) {
    case 'kano_control_app':
      return action !== 'open_tab'
    case 'kano_launch_overrides':
      return action !== 'get'
    case 'kano_extensions':
      return action === 'install' || action === 'toggle'
    case 'kano_gallery':
      return action === 'favorite' || action === 'tag' || action === 'trash'
    case 'canvas_subgraph':
      return action === 'enter' || action === 'exit'
    case 'canvas_workflow':
      return action !== 'list'
    case 'bridge_custom_tools':
      return action !== 'list'
    default:
      return CORE_TOOL_MAP.get(name)?.mutating ?? true
  }
}

/**
 * Single source of truth for high-impact confirmation policy category.
 * Returns undefined for standard operations (auto-allowed when unpaused).
 */
export function getToolPolicyCategory(
  name: string,
  params?: Record<string, unknown>
): PolicyCategory | undefined {
  const action = typeof params?.action === 'string' ? params.action : undefined
  switch (name) {
    case 'kano_download_model':
      return 'download_model'
    case 'kano_extensions':
      return action === 'install' || action === 'toggle' ? 'install_extension' : undefined
    case 'kano_control_app':
      return action === 'stop' || action === 'restart' ? 'app_lifecycle' : undefined
    case 'kano_launch_overrides':
      return action === 'set' || action === 'clear' ? 'app_lifecycle' : undefined
    case 'kano_gallery':
      return action === 'trash' ? 'destructive_file' : undefined
    case 'canvas_workflow':
      return action === 'clear' ? 'destructive_file' : undefined
    default:
      return undefined
  }
}

export interface OpenAiToolSchema {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: JsonSchemaObject
  }
}

export function toOpenAiTools(tools: readonly ToolDefinition[]): OpenAiToolSchema[] {
  return tools.map((tool) => ({
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.inputSchema
    }
  }))
}

export interface OpenApiSpec {
  openapi: '3.1.0'
  info: { title: string; version: string; description: string }
  servers: Array<{ url: string }>
  components: {
    securitySchemes: {
      bearerAuth: { type: 'http'; scheme: 'bearer' }
    }
  }
  security: Array<{ bearerAuth: string[] }>
  paths: Record<string, unknown>
}

export function toOpenApiSpec(options: {
  port: number
  version: string
  tools: readonly ToolDefinition[]
}): OpenApiSpec {
  const paths: Record<string, unknown> = {
    '/api/v1/health': {
      get: {
        summary: 'Minimal unauthenticated liveness check',
        security: [],
        responses: {
          '200': {
            description: 'Bridge liveness status'
          }
        }
      }
    },
    '/api/v1/tools': {
      get: {
        summary: 'List available Kano Agent Bridge tools',
        responses: {
          '200': { description: 'Array of tool definitions' }
        }
      }
    }
  }

  for (const tool of options.tools) {
    paths[`/api/v1/tools/${tool.name}`] = {
      post: {
        operationId: tool.name,
        summary: tool.description,
        tags: [tool.namespace],
        requestBody: {
          required: false,
          content: {
            'application/json': {
              schema: tool.inputSchema
            }
          }
        },
        responses: {
          '200': {
            description: 'Structured tool invocation result'
          }
        }
      }
    }
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'Kano Agent Bridge HTTP Tool API',
      version: options.version,
      description: 'Universal HTTP Tool API for controlling Kano launcher and ComfyUI live canvas.'
    },
    servers: [{ url: `http://127.0.0.1:${options.port}` }],
    components: {
      securitySchemes: {
        bearerAuth: { type: 'http', scheme: 'bearer' }
      }
    },
    security: [{ bearerAuth: [] }],
    paths
  }
}
