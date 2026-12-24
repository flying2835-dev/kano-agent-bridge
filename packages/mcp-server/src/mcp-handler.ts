import crypto from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  isInitializeRequest
} from '@modelcontextprotocol/sdk/types.js'
import { PROTOCOL_VERSION, serializeBridgeError } from '@kano-agent-bridge/protocol'
import type { ToolRouter } from './router.js'

interface McpSessionEntry {
  server: Server
  transport: StreamableHTTPServerTransport
  clientName: string
}

export class McpHttpHandler {
  private readonly sessions = new Map<string, McpSessionEntry>()

  constructor(private readonly router: ToolRouter) {}

  private createServerForSession(getClientName: () => string, getSessionId: () => string | undefined): Server {
    const server = new Server(
      { name: 'kano-agent-bridge', version: PROTOCOL_VERSION },
      { capabilities: { tools: {} } }
    )

    server.setRequestHandler(ListToolsRequestSchema, async () => {
      return {
        tools: this.router.listCoreTools().map((t) => ({
          name: t.name,
          description: t.description,
          inputSchema: t.inputSchema
        }))
      }
    })

    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const toolName = request.params.name
      const args = (request.params.arguments ?? {}) as Record<string, unknown>
      try {
        const result = await this.router.invokeTool(toolName, args, {
          clientName: getClientName(),
          transport: 'mcp-http',
          sessionId: getSessionId()
        })
        return {
          content: [{ type: 'text', text: JSON.stringify(result, null, 2) }]
        }
      } catch (err) {
        return {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify(serializeBridgeError(err), null, 2) }]
        }
      }
    })

    return server
  }

  async handleRequest(req: IncomingMessage, res: ServerResponse, parsedBody?: unknown): Promise<void> {
    const rawSessionId = req.headers['mcp-session-id']
    const sessionId = Array.isArray(rawSessionId) ? rawSessionId[0] : rawSessionId
    const headerClient = req.headers['x-agent-client']
    const defaultClientName =
      (Array.isArray(headerClient) ? headerClient[0] : headerClient)?.trim() || 'mcp-client'

    if (sessionId && this.sessions.has(sessionId)) {
      const entry = this.sessions.get(sessionId)!
      await entry.transport.handleRequest(req, res, parsedBody)
      if (req.method === 'DELETE') {
        this.sessions.delete(sessionId)
      }
      return
    }

    if (req.method === 'POST' && isInitializeRequest(parsedBody)) {
      const initParams = (parsedBody as { params?: { clientInfo?: { name?: string } } }).params
      const clientName = initParams?.clientInfo?.name?.trim() || defaultClientName
      let assignedSessionId: string | undefined

      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: () => crypto.randomUUID(),
        onsessioninitialized: (sid) => {
          assignedSessionId = sid
          this.sessions.set(sid, { server, transport, clientName })
        }
      })

      const server = this.createServerForSession(
        () => clientName,
        () => assignedSessionId
      )

      transport.onclose = () => {
        if (assignedSessionId) {
          this.sessions.delete(assignedSessionId)
        }
      }

      await server.connect(transport)
      await transport.handleRequest(req, res, parsedBody)
      return
    }

    res.statusCode = sessionId ? 404 : 400
    res.setHeader('Content-Type', 'application/json')
    res.end(
      JSON.stringify({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: sessionId ? 'Unknown or expired MCP session' : 'Bad Request: missing initialization or session ID'
        },
        id: null
      })
    )
  }

  async closeAll(): Promise<void> {
    for (const [sid, entry] of Array.from(this.sessions.entries())) {
      this.sessions.delete(sid)
      try {
        await entry.transport.close()
        await entry.server.close()
      } catch {
        // ignore
      }
    }
  }
}
