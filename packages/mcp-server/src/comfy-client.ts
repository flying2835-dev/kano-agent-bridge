import fs from 'node:fs'
import path from 'node:path'
import { BridgeError } from '@kano-agent-bridge/protocol'
import type { SecurityGuard } from './security.js'

const ALLOWED_IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.tiff', '.tif'])

export class ComfyApiClient {
  constructor(private readonly guard: SecurityGuard) {}

  private buildUrl(baseUrl: string, pathname: string, query?: Record<string, string | undefined>): string {
    const validated = this.guard.assertAllowedComfyUrl(baseUrl)
    const url = new URL(pathname, validated)
    if (query) {
      for (const [k, v] of Object.entries(query)) {
        if (v !== undefined) url.searchParams.set(k, v)
      }
    }
    return url.toString()
  }

  private async fetchJson<T>(url: string, init?: RequestInit, timeoutMs = 20000): Promise<T> {
    let resp: Response
    try {
      resp = await fetch(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs)
      })
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg.toLowerCase().includes('redirect')) {
        throw new BridgeError('SSRF_BLOCKED', `Redirect blocked while contacting ComfyUI: ${msg}`)
      }
      throw new BridgeError('EXECUTION_ERROR', `Failed to reach ComfyUI at ${url}: ${msg}`)
    }
    if (!resp.ok) {
      const body = await resp.text().catch(() => '')
      throw new BridgeError(
        'EXECUTION_ERROR',
        `ComfyUI returned HTTP ${resp.status}: ${body.slice(0, 400)}`
      )
    }
    return (await resp.json()) as T
  }

  async getNodeInfo(
    baseUrl: string,
    opts: { classNames?: string[]; search?: string; limit?: number } = {}
  ): Promise<{ totalMatched: number; nodes: Array<{ className: string; displayName?: string; category?: string; input?: unknown; output?: unknown }> }> {
    const limit = Math.min(30, Math.max(1, opts.limit ?? 15))
    const raw = await this.fetchJson<Record<string, Record<string, unknown>>>(
      this.buildUrl(baseUrl, '/object_info')
    )
    let entries = Object.entries(raw)

    if (opts.classNames && opts.classNames.length > 0) {
      const wanted = new Set(opts.classNames)
      entries = entries.filter(([name]) => wanted.has(name))
    } else if (opts.search && opts.search.trim()) {
      const q = opts.search.trim().toLowerCase()
      entries = entries.filter(([name, info]) => {
        const display = String(info.display_name ?? '').toLowerCase()
        const cat = String(info.category ?? '').toLowerCase()
        return name.toLowerCase().includes(q) || display.includes(q) || cat.includes(q)
      })
    }

    const totalMatched = entries.length
    const nodes = entries.slice(0, limit).map(([className, info]) => ({
      className,
      displayName: typeof info.display_name === 'string' ? info.display_name : undefined,
      category: typeof info.category === 'string' ? info.category : undefined,
      input: info.input,
      output: info.output
    }))
    return { totalMatched, nodes }
  }

  async uploadImage(
    baseUrl: string,
    filePath: string,
    opts: {
      subfolder?: string
      overwrite?: boolean
      imageType?: 'input' | 'temp'
      allowedRoots?: readonly string[]
    } = {}
  ): Promise<{ name: string; subfolder: string; type: string }> {
    if (!filePath || typeof filePath !== 'string') {
      throw new BridgeError('VALIDATION_ERROR', 'file_path is required')
    }
    if (opts.allowedRoots && opts.allowedRoots.length > 0) {
      this.guard.assertPathWithinRoots(filePath, opts.allowedRoots)
    } else {
      throw new BridgeError(
        'PATH_FORBIDDEN',
        'No allowed upload roots are configured; connect Kano ComfyUI app or set KANO_BRIDGE_UPLOAD_ROOTS'
      )
    }
    const ext = path.extname(filePath).toLowerCase()
    if (!ALLOWED_IMAGE_EXTENSIONS.has(ext)) {
      throw new BridgeError(
        'VALIDATION_ERROR',
        `Unsupported image extension "${ext || '(none)'}"; only image files (${Array.from(ALLOWED_IMAGE_EXTENSIONS).join(', ')}) may be uploaded`
      )
    }
    if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
      throw new BridgeError('VALIDATION_ERROR', `Image file does not exist: ${filePath}`)
    }
    const buf = fs.readFileSync(filePath)
    const fileName = path.basename(filePath)
    const form = new FormData()
    form.append('image', new Blob([buf]), fileName)
    if (opts.subfolder) {
      if (opts.subfolder.includes('..') || path.isAbsolute(opts.subfolder)) {
        throw new BridgeError('PATH_FORBIDDEN', `Invalid upload subfolder "${opts.subfolder}"`)
      }
      form.append('subfolder', opts.subfolder)
    }
    if (opts.overwrite !== undefined) form.append('overwrite', String(opts.overwrite))
    if (opts.imageType) form.append('type', opts.imageType)

    return await this.fetchJson(this.buildUrl(baseUrl, '/upload/image'), {
      method: 'POST',
      body: form
    })
  }

  async getQueueStatus(baseUrl: string): Promise<{ queue: unknown; systemStats: unknown }> {
    const [queue, systemStats] = await Promise.all([
      this.fetchJson(this.buildUrl(baseUrl, '/queue')),
      this.fetchJson(this.buildUrl(baseUrl, '/system_stats')).catch(() => null)
    ])
    return { queue, systemStats }
  }

  async getHistory(
    baseUrl: string,
    promptId?: string,
    limit = 10
  ): Promise<Record<string, unknown>> {
    const endpoint = promptId ? `/history/${encodeURIComponent(promptId)}` : '/history'
    const raw = await this.fetchJson<Record<string, unknown>>(this.buildUrl(baseUrl, endpoint))
    if (promptId) return raw
    const entries = Object.entries(raw).slice(-Math.min(30, Math.max(1, limit)))
    return Object.fromEntries(entries)
  }

  async interrupt(baseUrl: string): Promise<{ interrupted: boolean }> {
    const url = this.buildUrl(baseUrl, '/interrupt')
    const resp = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(10000)
    })
    if (!resp.ok) {
      throw new BridgeError('EXECUTION_ERROR', `ComfyUI /interrupt returned HTTP ${resp.status}`)
    }
    return { interrupted: true }
  }

  async runApiWorkflow(
    baseUrl: string,
    workflow: Record<string, unknown>,
    wait = true,
    timeoutMs = 300000
  ): Promise<{ promptId: string; status: string; outputs?: unknown; nodeErrors?: unknown }> {
    const promptBody =
      'prompt' in workflow && typeof workflow.prompt === 'object' && workflow.prompt !== null
        ? workflow
        : { prompt: workflow }
    const queued = await this.fetchJson<{ prompt_id?: string; node_errors?: unknown }>(
      this.buildUrl(baseUrl, '/prompt'),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(promptBody)
      }
    )
    const promptId = queued.prompt_id ?? ''
    if (!promptId) {
      throw new BridgeError('EXECUTION_ERROR', 'ComfyUI did not return a prompt_id', {
        nodeErrors: queued.node_errors
      })
    }
    if (!wait) {
      return { promptId, status: 'queued', nodeErrors: queued.node_errors }
    }
    const done = await this.waitForPromptCompletion(baseUrl, promptId, timeoutMs)
    return {
      promptId,
      status: done.status,
      outputs: done.outputs,
      nodeErrors: queued.node_errors
    }
  }

  async waitForPromptCompletion(
    baseUrl: string,
    promptId: string,
    timeoutMs = 300000
  ): Promise<{ status: string; outputs: unknown; messages?: unknown }> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const history = await this.getHistory(baseUrl, promptId)
      const entry = history[promptId] as
        | { status?: { status_str?: string; completed?: boolean; messages?: unknown }; outputs?: unknown }
        | undefined
      if (entry) {
        const statusStr = entry.status?.status_str ?? 'completed'
        if (entry.status?.completed || statusStr === 'success' || statusStr === 'error') {
          return {
            status: statusStr,
            outputs: entry.outputs ?? {},
            messages: entry.status?.messages
          }
        }
      }
      await new Promise((r) => setTimeout(r, 1000))
    }
    throw new BridgeError('TIMEOUT', `ComfyUI prompt "${promptId}" did not finish within ${timeoutMs}ms`)
  }

  resolveOutput(
    baseUrl: string,
    comfyAppPath: string | undefined,
    filename: string,
    subfolder = '',
    outputType: 'output' | 'temp' | 'input' = 'output'
  ): {
    filename: string
    subfolder: string
    outputType: string
    viewUrl: string
    localPath?: string
    exists?: boolean
    sizeBytes?: number
  } {
    if (!filename || filename.includes('..') || filename.includes('/') || filename.includes('\\')) {
      throw new BridgeError('PATH_FORBIDDEN', `Invalid output filename "${filename}"`)
    }
    if (subfolder && (subfolder.includes('..') || path.isAbsolute(subfolder))) {
      throw new BridgeError('PATH_FORBIDDEN', `Invalid output subfolder "${subfolder}"`)
    }
    const viewUrl = this.buildUrl(baseUrl, '/view', {
      filename,
      subfolder: subfolder || undefined,
      type: outputType
    })
    let localPath: string | undefined
    let exists: boolean | undefined
    let sizeBytes: number | undefined

    if (comfyAppPath) {
      const rootDir = path.join(comfyAppPath, outputType)
      const candidate = subfolder ? path.join(rootDir, subfolder, filename) : path.join(rootDir, filename)
      const safePath = this.guard.assertPathWithinRoots(candidate, [rootDir])
      localPath = safePath
      if (fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
        exists = true
        sizeBytes = fs.statSync(safePath).size
      } else {
        exists = false
      }
    }

    return { filename, subfolder, outputType, viewUrl, localPath, exists, sizeBytes }
  }
}
