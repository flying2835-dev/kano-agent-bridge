import type { CanvasBridgeFileConfig } from './types.js'

export function buildCanvasBridgeConfig(options: {
  port: number
  canvasToken: string
  version: string
}): CanvasBridgeFileConfig {
  return {
    bridgeUrl: `ws://127.0.0.1:${options.port}/bridge/canvas`,
    canvasToken: options.canvasToken,
    version: options.version
  }
}

export interface AgentConfigInput {
  port: number
  masterToken: string
  canvasToken: string
  mode: 'local' | 'npx'
  localCliPath?: string
  allowNoAuth?: boolean
}

export interface AgentConfigBundle {
  daemon_start: {
    label: string
    command: string
    powershellCommand: string
  }
  antigravity: {
    label: string
    httpSnippet: string
    stdioSnippet: string
  }
  deepseek_dsh: {
    label: string
    httpSnippet: string
    stdioSnippet: string
  }
  workbuddy: {
    label: string
    httpSnippet: string
    stdioSnippet: string
  }
  claude_cursor: {
    label: string
    httpSnippet: string
    stdioSnippet: string
  }
  generic_mcp: {
    label: string
    endpointUrl: string
    httpSnippet: string
    stdioSnippet: string
  }
  generic_http: {
    label: string
    baseUrl: string
    openapiUrl: string
    openaiToolsUrl: string
    curlSnippet: string
    pythonSnippet: string
  }
}

export function generateAgentConfigs(input: AgentConfigInput): AgentConfigBundle {
  const { port, masterToken, canvasToken, mode, allowNoAuth = false } = input
  const cliPath = input.localCliPath ?? './packages/mcp-server/dist/cli.js'
  const baseUrl = `http://127.0.0.1:${port}`
  const mcpUrl = `${baseUrl}/mcp`

  const stdioCommand = mode === 'local' ? 'node' : 'npx'
  const stdioArgs =
    mode === 'local' ? [cliPath, '--stdio'] : ['-y', 'kano-agent-bridge-mcp', '--stdio']

  const stdioEnv: Record<string, string> = {
    KANO_BRIDGE_PORT: String(port),
    KANO_BRIDGE_TOKEN: masterToken,
    KANO_BRIDGE_CANVAS_TOKEN: canvasToken
  }

  const httpHeaders: Record<string, string> = allowNoAuth
    ? {}
    : { Authorization: `Bearer ${masterToken}` }

  const daemonCommand =
    mode === 'local'
      ? `KANO_BRIDGE_PORT=${port} KANO_BRIDGE_TOKEN=${masterToken} KANO_BRIDGE_CANVAS_TOKEN=${canvasToken} node "${cliPath}"`
      : `KANO_BRIDGE_PORT=${port} KANO_BRIDGE_TOKEN=${masterToken} KANO_BRIDGE_CANVAS_TOKEN=${canvasToken} npx -y kano-agent-bridge-mcp`

  const daemonPsCommand =
    mode === 'local'
      ? `$env:KANO_BRIDGE_PORT='${port}'; $env:KANO_BRIDGE_TOKEN='${masterToken}'; $env:KANO_BRIDGE_CANVAS_TOKEN='${canvasToken}'; node "${cliPath}"`
      : `$env:KANO_BRIDGE_PORT='${port}'; $env:KANO_BRIDGE_TOKEN='${masterToken}'; $env:KANO_BRIDGE_CANVAS_TOKEN='${canvasToken}'; npx.cmd -y kano-agent-bridge-mcp`

  const antigravityHttpJson = JSON.stringify(
    {
      mcpServers: {
        'kano-agent-bridge': {
          serverUrl: mcpUrl,
          ...(Object.keys(httpHeaders).length > 0 ? { headers: httpHeaders } : {})
        }
      }
    },
    null,
    2
  )

  const mcpHttpJson = JSON.stringify(
    {
      mcpServers: {
        'kano-agent-bridge': {
          url: mcpUrl,
          ...(Object.keys(httpHeaders).length > 0 ? { headers: httpHeaders } : {})
        }
      }
    },
    null,
    2
  )

  const mcpStdioJson = JSON.stringify(
    {
      mcpServers: {
        'kano-agent-bridge': {
          command: stdioCommand,
          args: stdioArgs,
          env: stdioEnv
        }
      }
    },
    null,
    2
  )

  const dshHttpYaml = [
    '- insert:',
    '    - id: mcp-kano-agent-bridge',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:',
    '        serverName: kano_agent_bridge',
    '        transport: streamable-http',
    `        url: ${mcpUrl}`,
    ...(allowNoAuth
      ? []
      : ['        headers:', `          Authorization: "Bearer ${masterToken}"`])
  ].join('\n')

  const dshStdioYaml = [
    '- insert:',
    '    - id: mcp-kano-agent-bridge',
    "      name: '@deepseek-ai/dsh-mcp-client'",
    '      config:',
    '        serverName: kano_agent_bridge',
    '        transport: stdio',
    `        command: ${stdioCommand}`,
    '        args:',
    ...stdioArgs.map((a) => `          - "${a}"`),
    '        env:',
    `          KANO_BRIDGE_PORT: "${port}"`,
    `          KANO_BRIDGE_TOKEN: "${masterToken}"`,
    `          KANO_BRIDGE_CANVAS_TOKEN: "${canvasToken}"`
  ].join('\n')

  const workbuddyHttpJson = JSON.stringify(
    {
      mcpServers: {
        'kano-agent-bridge': {
          type: 'streamableHttp',
          url: mcpUrl,
          ...(Object.keys(httpHeaders).length > 0 ? { staticHeaders: httpHeaders } : {})
        }
      }
    },
    null,
    2
  )

  const curlAuth = allowNoAuth ? '' : ` -H "Authorization: Bearer ${masterToken}"`
  const curlSnippet = `curl -X POST "${baseUrl}/api/v1/tools/kano_get_status"${curlAuth} -H "Content-Type: application/json" -d "{}"`

  const pythonSnippet = [
    'import requests',
    `BASE = "${baseUrl}"`,
    `HEADERS = ${allowNoAuth ? '{}' : `{"Authorization": "Bearer ${masterToken}"}`}`,
    'tools = requests.get(f"{BASE}/api/v1/openai-tools.json", headers=HEADERS, timeout=10).json()',
    'status = requests.post(f"{BASE}/api/v1/tools/kano_get_status", headers=HEADERS, json={}, timeout=10).json()',
    'print(len(tools), status)'
  ].join('\n')

  return {
    daemon_start: {
      label: '启动本地桥接守护进程（供 HTTP / 非 MCP Agent 使用）',
      command: daemonCommand,
      powershellCommand: daemonPsCommand
    },
    antigravity: {
      label: 'Antigravity (mcp_config.json)',
      httpSnippet: antigravityHttpJson,
      stdioSnippet: mcpStdioJson
    },
    deepseek_dsh: {
      label: 'DeepSeek Harness (dsh — cordis.patch.yml)',
      httpSnippet: dshHttpYaml,
      stdioSnippet: dshStdioYaml
    },
    workbuddy: {
      label: 'WorkBuddy (MCP Settings)',
      httpSnippet: workbuddyHttpJson,
      stdioSnippet: mcpStdioJson
    },
    claude_cursor: {
      label: 'Claude Desktop / Claude Code / Cursor / Windsurf',
      httpSnippet: mcpHttpJson,
      stdioSnippet: mcpStdioJson
    },
    generic_mcp: {
      label: '通用 MCP 客户端 (Streamable HTTP / stdio)',
      endpointUrl: mcpUrl,
      httpSnippet: mcpHttpJson,
      stdioSnippet: mcpStdioJson
    },
    generic_http: {
      label: '通用 HTTP Tool API / OpenAPI / OpenAI Tools',
      baseUrl,
      openapiUrl: `${baseUrl}/api/v1/openapi.json`,
      openaiToolsUrl: `${baseUrl}/api/v1/openai-tools.json`,
      curlSnippet,
      pythonSnippet
    }
  }
}
