import http, { type IncomingMessage, type ServerResponse } from 'node:http'
import type { Duplex } from 'node:stream'
import { WebSocketServer } from 'ws'
import {
  BridgeError,
  PROTOCOL_VERSION,
  serializeBridgeError,
  toOpenAiTools,
  toOpenApiSpec,
  type InvokeReply,
  type KanoStateSnapshot
} from 'kano-agent-bridge-protocol'
import { saveBridgeConfigAtomic, type BridgeRuntimeConfig } from './config.js'
import { SecurityGuard } from './security.js'
import { KanoHub } from './kano-hub.js'
import { CanvasHub } from './canvas-hub.js'
import { ComfyApiClient } from './comfy-client.js'
import { MarketSearchClient } from './market-client.js'
import { ToolRouter } from './router.js'
import { McpHttpHandler } from './mcp-handler.js'

const MAX_HTTP_JSON_BYTES = 2 * 1024 * 1024 // 2 MiB
const MAX_KANO_WS_BYTES = 2 * 1024 * 1024 // 2 MiB
const MAX_CANVAS_WS_BYTES = 16 * 1024 * 1024 // 16 MiB (accommodates high-res PNG screenshots)

export interface RunningBridgeServer {
  server: http.Server
  port: number
  config: BridgeRuntimeConfig
  guard: SecurityGuard
  kanoHub: KanoHub
  canvasHub: CanvasHub
  router: ToolRouter
  close: () => Promise<void>
}

function httpStatusForError(code: string): number {
  switch (code) {
    case 'UNAUTHORIZED':
      return 401
    case 'HOST_FORBIDDEN':
    case 'ORIGIN_FORBIDDEN':
    case 'SSRF_BLOCKED':
    case 'PATH_FORBIDDEN':
    case 'BRIDGE_PAUSED':
    case 'USER_DENIED':
      return 403
    case 'TOOL_NOT_FOUND':
      return 404
    case 'VALIDATION_ERROR':
      return 400
    case 'BRIDGE_UNPAIRED':
    case 'KANO_DISCONNECTED':
    case 'CANVAS_DISCONNECTED':
      return 503
    case 'TIMEOUT':
      return 504
    default:
      return 500
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

function readJsonBody(req: IncomingMessage, maxBytes = MAX_HTTP_JSON_BYTES): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let total = 0
    let aborted = false

    req.on('data', (chunk: Buffer) => {
      if (aborted) return
      total += chunk.length
      if (total > maxBytes) {
        aborted = true
        reject(new BridgeError('VALIDATION_ERROR', `Request body exceeds ${maxBytes} bytes limit`, { status: 413 }))
        req.resume()
        return
      }
      chunks.push(chunk)
    })

    req.on('end', () => {
      if (aborted) return
      if (chunks.length === 0) {
        resolve(undefined)
        return
      }
      const raw = Buffer.concat(chunks).toString('utf-8').trim()
      if (!raw) {
        resolve(undefined)
        return
      }
      try {
        resolve(JSON.parse(raw))
      } catch {
        reject(new BridgeError('VALIDATION_ERROR', 'Request body is not valid JSON'))
      }
    })

    req.on('error', (err) => {
      if (!aborted) reject(err)
    })
  })
}

function rejectUpgrade(socket: Duplex, statusCode: number, text: string): void {
  socket.write(`HTTP/1.1 ${statusCode} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`)
  socket.destroy()
}

export async function startBridgeServer(config: BridgeRuntimeConfig): Promise<RunningBridgeServer> {
  const guard = new SecurityGuard({
    port: config.port,
    masterToken: config.masterToken,
    canvasToken: config.canvasToken,
    paired: config.paired,
    allowNoAuth: config.allowNoAuth,
    allowHeadlessWithoutKano: config.allowHeadlessWithoutKano,
    trustedComfyHosts: config.trustedComfyHosts
  })

  const kanoHub = new KanoHub({
    onStateChanged: (snapshot) => {
      if (typeof snapshot.allowNoAuth === 'boolean') {
        const effective = snapshot.allowNoAuth || config.allowNoAuth
        if (effective && !guard.isAllowNoAuth()) {
          console.warn(
            '[SECURITY WARNING] allowNoAuth dynamically enabled via Kano settings (Host/Origin/Content-Type/Pause protections remain active).'
          )
        }
        guard.setAllowNoAuth(effective)
      }
    }
  })

  const canvasHub = new CanvasHub({
    verifyCanvasToken: (token) => guard.verifyCanvasToken(token),
    getCanvasSelection: () => kanoHub.getState()?.canvasSelection
  })

  const comfyClient = new ComfyApiClient(guard)
  const marketClient = new MarketSearchClient()
  const router = new ToolRouter({
    guard,
    kanoHub,
    canvasHub,
    comfyClient,
    marketClient,
    allowedUploadRoots: config.allowedUploadRoots
  })
  const mcpHandler = new McpHttpHandler(router)

  const kanoWss = new WebSocketServer({ noServer: true, maxPayload: MAX_KANO_WS_BYTES })
  const canvasWss = new WebSocketServer({ noServer: true, maxPayload: MAX_CANVAS_WS_BYTES })

  let actualPort = config.port

  const server = http.createServer(async (req, res) => {
    try {
      guard.assertValidHost(req.headers.host)

      const reqUrl = new URL(req.url ?? '/', `http://127.0.0.1:${actualPort || 19527}`)
      const pathname = reqUrl.pathname

      // Minimal unauthenticated liveness probe
      if (req.method === 'GET' && pathname === '/api/v1/health') {
        sendJson(res, 200, router.getHealthSnapshot())
        return
      }

      // Kano plugin internal HTTP endpoints (ALWAYS strict masterToken)
      if (pathname === '/bridge/kano/reply' && req.method === 'POST') {
        guard.assertMasterAuth(req.headers, { requireStrictAuth: true })
        const body = (await readJsonBody(req)) as InvokeReply
        if (!body || typeof body.requestId !== 'string') {
          sendJson(res, 400, { ok: false, error: serializeBridgeError(new BridgeError('VALIDATION_ERROR', 'Invalid reply payload')) })
          return
        }
        const matched = kanoHub.handleReply(body)
        sendJson(res, 200, { ok: true, matched })
        return
      }

      if (pathname === '/bridge/kano/state' && req.method === 'POST') {
        guard.assertMasterAuth(req.headers, { requireStrictAuth: true })
        const body = (await readJsonBody(req)) as KanoStateSnapshot
        if (!body || typeof body !== 'object') {
          sendJson(res, 400, { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Invalid state snapshot' } })
          return
        }
        kanoHub.updateState(body)
        if (typeof body.autoReconnect === 'boolean' && body.autoReconnect !== config.autoReconnect) {
          config.autoReconnect = body.autoReconnect
          try {
            saveBridgeConfigAtomic({ ...config, port: actualPort })
          } catch {
            // Non-fatal; state remains synced in memory
          }
        }
        sendJson(res, 200, {
          ok: true,
          canvases: canvasHub.listCanvases(),
          selectableCanvases: canvasHub.listAllSelectableCanvases(),
          connectedAgents: router.getConnectedAgents(),
          recentActivity: router.getActivityLog(50)
        })
        return
      }

      if (pathname === '/bridge/kano/rotate-tokens' && req.method === 'POST') {
        guard.assertMasterAuth(req.headers, { requireStrictAuth: true })
        const body = (await readJsonBody(req)) as { masterToken?: string; canvasToken?: string }
        if (!body?.masterToken || !body?.canvasToken) {
          sendJson(res, 400, { ok: false, error: { code: 'VALIDATION_ERROR', message: 'masterToken and canvasToken are required' } })
          return
        }
        config.masterToken = body.masterToken
        config.canvasToken = body.canvasToken
        config.paired = true
        guard.rotateTokens(body.masterToken, body.canvasToken)
        saveBridgeConfigAtomic({ ...config, port: actualPort })
        sendJson(res, 200, { ok: true, rotated: true })
        // Disconnect stale sockets after response flushes so clients reconnect with new tokens
        setImmediate(() => {
          kanoHub.disconnectAll('Tokens rotated')
          canvasHub.disconnectAll('Tokens rotated')
        })
        return
      }

      // All MCP & universal API endpoints enforce loopback-or-empty Origin (anti-CSRF) + master auth
      if (pathname === '/mcp' || pathname.startsWith('/api/v1/')) {
        guard.assertValidCanvasOrigin(req.headers.origin)
        guard.assertMasterAuth(req.headers)
      }

      if (pathname === '/mcp') {
        const parsedBody = req.method === 'POST' ? await readJsonBody(req) : undefined
        await mcpHandler.handleRequest(req, res, parsedBody)
        return
      }

      if (req.method === 'GET' && pathname === '/api/v1/status') {
        sendJson(res, 200, router.getDetailedStatusSnapshot())
        return
      }

      if (req.method === 'GET' && pathname === '/api/v1/activity') {
        const limit = Number(reqUrl.searchParams.get('limit') ?? 100)
        sendJson(res, 200, {
          entries: router.getActivityLog(Number.isFinite(limit) ? limit : 100),
          connectedAgents: router.getConnectedAgents()
        })
        return
      }

      if (req.method === 'GET' && pathname === '/api/v1/tools') {
        sendJson(res, 200, {
          tools: router.listCoreTools(),
          customTools: kanoHub.getState()?.customTools ?? []
        })
        return
      }

      if (req.method === 'GET' && pathname === '/api/v1/openai-tools.json') {
        sendJson(res, 200, toOpenAiTools(router.listCoreTools()))
        return
      }

      if (req.method === 'GET' && pathname === '/api/v1/openapi.json') {
        sendJson(
          res,
          200,
          toOpenApiSpec({ port: actualPort, version: PROTOCOL_VERSION, tools: router.listCoreTools() })
        )
        return
      }

      const toolMatch = /^\/api\/v1\/tools\/([a-zA-Z0-9_-]+)$/.exec(pathname)
      if (toolMatch && req.method === 'POST') {
        const contentType = String(req.headers['content-type'] ?? '').toLowerCase()
        if (contentType && !contentType.includes('application/json')) {
          sendJson(res, 415, {
            ok: false,
            error: { code: 'VALIDATION_ERROR', message: 'Content-Type must be application/json' }
          })
          return
        }
        const toolName = toolMatch[1]!
        const body = (await readJsonBody(req)) as Record<string, unknown> | undefined
        const clientHeader = req.headers['x-agent-client']
        const clientName =
          (Array.isArray(clientHeader) ? clientHeader[0] : clientHeader)?.trim() || 'rest-client'
        const start = Date.now()
        const result = await router.invokeTool(toolName, body ?? {}, {
          clientName,
          transport: 'rest'
        })
        sendJson(res, 200, { ok: true, result, durationMs: Date.now() - start })
        return
      }

      sendJson(res, 404, { ok: false, error: { code: 'NOT_FOUND', message: `Unknown route: ${pathname}` } })
    } catch (err) {
      const serialized = serializeBridgeError(err)
      const explicitStatus =
        err instanceof BridgeError && typeof err.details?.status === 'number'
          ? err.details.status
          : httpStatusForError(serialized.code)
      sendJson(res, explicitStatus, { ok: false, error: serialized })
    }
  })

  server.on('upgrade', (req, socket, head) => {
    try {
      guard.assertValidHost(req.headers.host)
    } catch {
      rejectUpgrade(socket, 403, 'Forbidden')
      return
    }

    let reqUrl: URL
    try {
      reqUrl = new URL(req.url ?? '/', `http://127.0.0.1:${actualPort || 19527}`)
    } catch {
      rejectUpgrade(socket, 400, 'Bad Request')
      return
    }
    if (reqUrl.pathname === '/bridge/kano') {
      try {
        guard.assertMasterAuth(req.headers, { requireStrictAuth: true })
      } catch {
        rejectUpgrade(socket, 401, 'Unauthorized')
        return
      }
      kanoWss.handleUpgrade(req, socket, head, (ws) => {
        kanoHub.attachSocket(ws)
      })
      return
    }

    if (reqUrl.pathname === '/bridge/canvas') {
      try {
        guard.assertValidCanvasOrigin(req.headers.origin)
      } catch {
        rejectUpgrade(socket, 403, 'Forbidden')
        return
      }
      canvasWss.handleUpgrade(req, socket, head, (ws) => {
        canvasHub.attachSocket(ws)
      })
      return
    }

    rejectUpgrade(socket, 404, 'Not Found')
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(config.port, '127.0.0.1', () => {
      server.off('error', reject)
      const addr = server.address() as { port: number }
      actualPort = addr.port
      guard.setPort(actualPort)
      resolve()
    })
  })

  if (config.paired) {
    saveBridgeConfigAtomic({ ...config, port: actualPort, pid: process.pid, startedAt: new Date().toISOString() })
  }

  return {
    server,
    port: actualPort,
    config: { ...config, port: actualPort },
    guard,
    kanoHub,
    canvasHub,
    router,
    close: async () => {
      await mcpHandler.closeAll()
      kanoHub.disconnectAll('Bridge shutting down')
      canvasHub.dispose()
      kanoWss.close()
      canvasWss.close()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }
}
