export interface MarketModelFileItem {
  filename: string
  sizeBytes: number | null
  downloadUrl: string
}

export interface MarketModelResult {
  source: 'huggingface' | 'civitai'
  id: string
  name: string
  type?: string
  downloads?: number
  pageUrl: string
  files: MarketModelFileItem[]
}

export interface MarketCustomNodeResult {
  title: string
  author: string
  repoUrl: string
  description: string
}

export interface MarketSearchClientOptions {
  hfApiBase?: string
  civitaiApiBase?: string
  managerListUrl?: string
  civitaiApiKey?: string
  timeoutMs?: number
}

export class MarketSearchClient {
  private readonly hfApiBase: string
  private readonly civitaiApiBase: string
  private readonly managerListUrl: string
  private readonly civitaiApiKey?: string
  private readonly timeoutMs: number
  private cachedManagerNodes: { fetchedAt: number; items: MarketCustomNodeResult[] } | null = null

  constructor(options: MarketSearchClientOptions = {}) {
    this.hfApiBase = (options.hfApiBase ?? 'https://huggingface.co').replace(/\/$/, '')
    this.civitaiApiBase = (options.civitaiApiBase ?? 'https://civitai.com').replace(/\/$/, '')
    this.managerListUrl =
      options.managerListUrl ??
      'https://raw.githubusercontent.com/ltdrdata/ComfyUI-Manager/main/custom-node-list.json'
    this.civitaiApiKey = options.civitaiApiKey ?? process.env.CIVITAI_API_KEY
    this.timeoutMs = options.timeoutMs ?? 12000
  }

  async searchModels(params: {
    source?: 'huggingface' | 'civitai' | 'all'
    query: string
    modelType?: string
    limit?: number
  }): Promise<{ items: MarketModelResult[]; warnings: string[] }> {
    const source = params.source ?? 'all'
    const limit = Math.min(30, Math.max(1, params.limit ?? 10))
    const items: MarketModelResult[] = []
    const warnings: string[] = []

    const tasks: Array<Promise<void>> = []

    if (source === 'huggingface' || source === 'all') {
      tasks.push(
        this.searchHuggingFace(params.query, limit)
          .then((res) => {
            items.push(...res)
          })
          .catch((err) => {
            warnings.push(`HuggingFace search failed: ${err instanceof Error ? err.message : String(err)}`)
          })
      )
    }

    if (source === 'civitai' || source === 'all') {
      tasks.push(
        this.searchCivitai(params.query, params.modelType, limit)
          .then((res) => {
            items.push(...res)
          })
          .catch((err) => {
            warnings.push(`Civitai search degraded: ${err instanceof Error ? err.message : String(err)}`)
          })
      )
    }

    await Promise.all(tasks)
    return { items: items.slice(0, limit), warnings }
  }

  private async searchHuggingFace(query: string, limit: number): Promise<MarketModelResult[]> {
    const url = `${this.hfApiBase}/api/models?search=${encodeURIComponent(query)}&limit=${limit}&full=true`
    const resp = await fetch(url, { signal: AbortSignal.timeout(this.timeoutMs) })
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    const data = (await resp.json()) as Array<{
      id: string
      downloads?: number
      pipeline_tag?: string
      siblings?: Array<{ rfilename: string; size?: number }>
    }>
    return data.slice(0, limit).map((repo) => {
      const files = (repo.siblings ?? [])
        .filter((s) => /\.(safetensors|gguf|ckpt|pt|pth|bin)$/i.test(s.rfilename))
        .slice(0, 6)
        .map((s) => ({
          filename: s.rfilename,
          sizeBytes: typeof s.size === 'number' ? s.size : null,
          downloadUrl: `${this.hfApiBase}/${repo.id}/resolve/main/${s.rfilename}`
        }))
      return {
        source: 'huggingface' as const,
        id: repo.id,
        name: repo.id,
        type: repo.pipeline_tag,
        downloads: repo.downloads,
        pageUrl: `https://huggingface.co/${repo.id}`,
        files
      }
    })
  }

  private async searchCivitai(
    query: string,
    modelType: string | undefined,
    limit: number
  ): Promise<MarketModelResult[]> {
    const qs = new URLSearchParams({ query, limit: String(limit) })
    if (modelType) {
      const typeMap: Record<string, string> = {
        checkpoint: 'Checkpoint',
        lora: 'LORA',
        vae: 'VAE',
        controlnet: 'Controlnet',
        upscaler: 'Upscaler',
        embedding: 'TextualInversion'
      }
      const mapped = typeMap[modelType.toLowerCase()]
      if (mapped) qs.set('types', mapped)
    }
    const headers: Record<string, string> = {}
    if (this.civitaiApiKey) {
      headers.Authorization = `Bearer ${this.civitaiApiKey}`
    }
    const resp = await fetch(`${this.civitaiApiBase}/api/v1/models?${qs.toString()}`, {
      headers,
      signal: AbortSignal.timeout(this.timeoutMs)
    })
    if (resp.status === 401 || resp.status === 403) {
      throw new Error(`HTTP ${resp.status} (set CIVITAI_API_KEY env var for authenticated Civitai search)`)
    }
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
    const data = (await resp.json()) as {
      items?: Array<{
        id: number
        name: string
        type?: string
        stats?: { downloadCount?: number }
        modelVersions?: Array<{
          files?: Array<{ name: string; sizeKB?: number; downloadUrl?: string }>
        }>
      }>
    }

    return (data.items ?? []).slice(0, limit).map((item) => {
      const files = (item.modelVersions?.[0]?.files ?? [])
        .filter((f) => Boolean(f.downloadUrl))
        .slice(0, 4)
        .map((f) => ({
          filename: f.name,
          sizeBytes: typeof f.sizeKB === 'number' ? Math.round(f.sizeKB * 1024) : null,
          downloadUrl: f.downloadUrl!
        }))
      return {
        source: 'civitai' as const,
        id: String(item.id),
        name: item.name,
        type: item.type,
        downloads: item.stats?.downloadCount,
        pageUrl: `https://civitai.com/models/${item.id}`,
        files
      }
    })
  }

  async searchCustomNodes(params: {
    query: string
    limit?: number
  }): Promise<{ items: MarketCustomNodeResult[]; warnings: string[] }> {
    const limit = Math.min(50, Math.max(1, params.limit ?? 15))
    const warnings: string[] = []
    let catalog: MarketCustomNodeResult[] = []

    if (this.cachedManagerNodes && Date.now() - this.cachedManagerNodes.fetchedAt < 10 * 60 * 1000) {
      catalog = this.cachedManagerNodes.items
    } else {
      try {
        const resp = await fetch(this.managerListUrl, { signal: AbortSignal.timeout(this.timeoutMs) })
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`)
        const data = (await resp.json()) as {
          custom_nodes?: Array<{
            title?: string
            author?: string
            reference?: string
            files?: string[]
            description?: string
          }>
        }
        catalog = (data.custom_nodes ?? [])
          .map((n) => ({
            title: String(n.title ?? ''),
            author: String(n.author ?? ''),
            repoUrl: String(n.reference ?? n.files?.[0] ?? ''),
            description: String(n.description ?? '').slice(0, 240)
          }))
          .filter((n) => Boolean(n.title && n.repoUrl))
        this.cachedManagerNodes = { fetchedAt: Date.now(), items: catalog }
      } catch (err) {
        warnings.push(
          `ComfyUI-Manager registry fetch failed: ${err instanceof Error ? err.message : String(err)}`
        )
        return { items: [], warnings }
      }
    }

    const q = params.query.trim().toLowerCase()
    const matched = q
      ? catalog.filter(
          (n) =>
            n.title.toLowerCase().includes(q) ||
            n.description.toLowerCase().includes(q) ||
            n.author.toLowerCase().includes(q) ||
            n.repoUrl.toLowerCase().includes(q)
        )
      : catalog

    return { items: matched.slice(0, limit), warnings }
  }
}
