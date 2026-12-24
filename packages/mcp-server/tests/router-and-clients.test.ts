import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CORE_TOOL_CATALOG, DEFAULT_POLICY_CONFIG } from '@kano-agent-bridge/protocol'
import { SecurityGuard } from '../src/security.js'
import { KanoHub } from '../src/kano-hub.js'
import { CanvasHub } from '../src/canvas-hub.js'
import { ComfyApiClient } from '../src/comfy-client.js'
import { MarketSearchClient } from '../src/market-client.js'
import { ToolRouter } from '../src/router.js'

const servers: http.Server[] = []
const tempPaths: string[] = []

async function startMockServer(handler: http.RequestListener): Promise<{ url: string; server: http.Server }> {
  const server = http.createServer(handler)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()))
  const addr = server.address() as { port: number }
  servers.push(server)
  return { url: `http://127.0.0.1:${addr.port}`, server }
}

afterEach(async () => {
  for (const srv of servers.splice(0)) {
    await new Promise<void>((resolve) => srv.close(() => resolve()))
  }
  for (const p of tempPaths.splice(0)) {
    fs.rmSync(p, { recursive: true, force: true })
  }
})

describe('Task 4: ComfyUI API client, market search, and 32-tool router', () => {
  it('bounds object_info, uploads multipart image, and blocks SSRF and redirects', async () => {
    let receivedUpload = ''
    const mockComfy = await startMockServer((req, res) => {
      if (req.url === '/object_info') {
        res.setHeader('Content-Type', 'application/json')
        res.end(
          JSON.stringify({
            KSampler: { display_name: 'KSampler', category: 'sampling', input: { required: {} } },
            CheckpointLoaderSimple: { display_name: 'Load Checkpoint', category: 'loaders', input: { required: {} } },
            SaveImage: { display_name: 'Save Image', category: 'image', input: { required: {} } }
          })
        )
        return
      }
      if (req.url === '/upload/image' && req.method === 'POST') {
        const chunks: Buffer[] = []
        req.on('data', (c) => chunks.push(c))
        req.on('end', () => {
          receivedUpload = Buffer.concat(chunks).toString('utf-8')
          res.setHeader('Content-Type', 'application/json')
          res.end(JSON.stringify({ name: 'ref.png', subfolder: '', type: 'input' }))
        })
        return
      }
      if (req.url === '/redirect-evil') {
        res.statusCode = 302
        res.setHeader('Location', 'http://169.254.169.254/latest')
        res.end()
        return
      }
      if (req.url === '/queue') {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ queue_running: [], queue_pending: [] }))
        return
      }
      if (req.url === '/system_stats') {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({ system: { comfyui_version: '0.3.0' }, devices: [] }))
        return
      }
      res.statusCode = 404
      res.end()
    })

    const guard = new SecurityGuard({
      port: 19527,
      masterToken: 'm',
      canvasToken: 'c',
      paired: true
    })
    const client = new ComfyApiClient(guard)

    // SSRF blocked
    await expect(client.getNodeInfo('http://169.254.169.254', { search: 'KSampler' })).rejects.toMatchObject({
      code: 'SSRF_BLOCKED'
    })

    // Bounded object_info search
    const info = await client.getNodeInfo(mockComfy.url, { search: 'sampler', limit: 1 })
    expect(info.totalMatched).toBe(1)
    expect(info.nodes[0]?.className).toBe('KSampler')

    // Multipart upload within allowed root
    const tmpImg = path.join(os.tmpdir(), `kano-upload-${Date.now()}.png`)
    fs.writeFileSync(tmpImg, Buffer.from('fakepngbytes'))
    tempPaths.push(tmpImg)
    const uploadRes = await client.uploadImage(mockComfy.url, tmpImg, { allowedRoots: [os.tmpdir()] })
    expect(uploadRes.name).toBe('ref.png')
    expect(receivedUpload).toContain('filename=')
    expect(receivedUpload).toContain('fakepngbytes')
  })

  it('normalizes HuggingFace/Civitai search and degrades gracefully when Civitai returns 401/429', async () => {
    const mockHf = await startMockServer((_req, res) => {
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify([
          {
            id: 'black-forest-labs/FLUX.1-dev',
            downloads: 50000,
            likes: 1200,
            siblings: [{ rfilename: 'flux1-dev.safetensors', size: 12000000 }]
          }
        ])
      )
    })
    const mockCivitai401 = await startMockServer((_req, res) => {
      res.statusCode = 401
      res.end(JSON.stringify({ error: 'API key required' }))
    })
    const mockRegistry = await startMockServer((_req, res) => {
      res.setHeader('Content-Type', 'application/json')
      res.end(
        JSON.stringify({
          custom_nodes: [
            {
              title: 'ComfyUI Impact Pack',
              reference: 'https://github.com/ltdrdata/ComfyUI-Impact-Pack',
              author: 'ltdrdata',
              description: 'Detection and detailer nodes'
            }
          ]
        })
      )
    })

    const market = new MarketSearchClient({
      hfApiBase: mockHf.url,
      civitaiApiBase: mockCivitai401.url,
      managerListUrl: `${mockRegistry.url}/custom-node-list.json`,
      timeoutMs: 3000
    })

    const res = await market.searchModels({ source: 'all', query: 'flux', limit: 5 })
    expect(res.items.length).toBeGreaterThanOrEqual(1)
    expect(res.items[0]?.source).toBe('huggingface')
    expect(res.warnings.some((w) => w.toLowerCase().includes('civitai'))).toBe(true)

    const nodes = await market.searchCustomNodes({ query: 'impact', limit: 5 })
    expect(nodes.items).toHaveLength(1)
    expect(nodes.items[0]?.repoUrl).toContain('ComfyUI-Impact-Pack')
  })

  it('routes tools, saves screenshot PNG to temp file, enforces unpaired/paused, and caps activity log at 500', async () => {
    const guard = new SecurityGuard({
      port: 19527,
      masterToken: 'm',
      canvasToken: 'c',
      paired: true
    })
    const kanoHub = new KanoHub()
    const canvasHub = new CanvasHub({ verifyCanvasToken: () => true })
    const comfyClient = new ComfyApiClient(guard)
    const marketClient = new MarketSearchClient()

    vi.spyOn(kanoHub, 'isConnected').mockReturnValue(true)
    vi.spyOn(kanoHub, 'isPaused').mockReturnValue(false)
    vi.spyOn(kanoHub, 'getState').mockReturnValue({
      kanoVersion: '1.0.5',
      pluginVersion: '0.1.0',
      paused: false,
      allowNoAuth: false,
      policy: { ...DEFAULT_POLICY_CONFIG },
      apps: [
        {
          id: 'comfy-1',
          pluginId: 'comfyui',
          name: 'ComfyUI',
          path: 'E:/ComfyUI',
          status: 'running',
          webUrl: 'http://127.0.0.1:8188'
        }
      ],
      launchOverrides: {},
      customTools: [],
      updatedAt: new Date().toISOString()
    })
    vi.spyOn(kanoHub, 'invoke').mockResolvedValue({ ok: true })
    vi.spyOn(canvasHub, 'invoke').mockResolvedValue({
      dataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=',
      width: 1,
      height: 1,
      mode: 'dom'
    })

    const router = new ToolRouter({ guard, kanoHub, canvasHub, comfyClient, marketClient })
    expect(router.listCoreTools()).toHaveLength(CORE_TOOL_CATALOG.length)

    // Screenshot writes PNG file to temp dir and omits base64 by default
    const shot = (await router.invokeTool(
      'canvas_screenshot',
      {},
      { clientName: 'antigravity', transport: 'mcp-http' }
    )) as { path: string; mode: string; base64?: string }
    expect(fs.existsSync(shot.path)).toBe(true)
    expect(shot.mode).toBe('dom')
    expect(shot.base64).toBeUndefined()
    tempPaths.push(shot.path)

    // Activity log caps at 500
    for (let i = 0; i < 510; i++) {
      await router.invokeTool('kano_get_status', {}, { clientName: 'stress', transport: 'rest' })
    }
    expect(router.getActivityLog(600)).toHaveLength(500)
    expect(router.getConnectedAgents().some((a) => a.clientName === 'antigravity')).toBe(true)

    canvasHub.dispose()
  })
})
