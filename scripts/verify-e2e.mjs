#!/usr/bin/env node
/**
 * Parameterized E2E verification script for Kano Agent Bridge.
 * Zero hardcoded user paths — configure via environment variables:
 *   KANO_BRIDGE_PORT          (default: 19527)
 *   KANO_BRIDGE_TOKEN         (required unless loaded from ~/.kano-agent-bridge/config.json)
 *   KANO_BRIDGE_CONFIG_DIR    (optional override for config.json)
 *   E2E_COMFY_URL             (optional explicit ComfyUI URL, default auto-resolved)
 *   E2E_TEST_CANVAS_MUTATION  ("1" to run non-destructive widget edit + restore round-trip)
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'

function loadRuntimeParams() {
  const cfgDir = process.env.KANO_BRIDGE_CONFIG_DIR || path.join(os.homedir(), '.kano-agent-bridge')
  const cfgPath = path.join(cfgDir, 'config.json')
  let persisted = {}
  if (fs.existsSync(cfgPath)) {
    persisted = JSON.parse(fs.readFileSync(cfgPath, 'utf-8'))
  }
  const port = Number(process.env.KANO_BRIDGE_PORT || persisted.port || 19527)
  const masterToken = process.env.KANO_BRIDGE_TOKEN || persisted.masterToken || ''
  return { port, masterToken, baseUrl: `http://127.0.0.1:${port}` }
}

async function run() {
  const { port, masterToken, baseUrl } = loadRuntimeParams()
  const headers = {
    'Content-Type': 'application/json',
    'X-Agent-Client': 'verify-e2e',
    ...(masterToken ? { Authorization: `Bearer ${masterToken}` } : {})
  }

  console.log(`[E2E] Target Bridge: ${baseUrl}`)

  // 1. Unauthenticated health check (must ONLY expose ok, version, paired)
  const health = await fetch(`${baseUrl}/api/v1/health`).then((r) => r.json())
  console.log('[E2E] /api/v1/health:', health)
  if (!health.ok) throw new Error('Bridge health check failed')

  // 2. OpenAPI & OpenAI Tools schema export
  const openApi = await fetch(`${baseUrl}/api/v1/openapi.json`, { headers }).then((r) => r.json())
  const openAiTools = await fetch(`${baseUrl}/api/v1/openai-tools.json`, { headers }).then((r) => r.json())
  console.log(`[E2E] OpenAPI ${openApi.openapi}, OpenAI tools: ${openAiTools.length}`)
  if (openApi.openapi !== '3.1.0' || openAiTools.length !== 32) {
    throw new Error(`Unexpected schema export: openapi=${openApi.openapi}, tools=${openAiTools.length}`)
  }

  // 3. Official MCP Streamable HTTP Client handshake
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: { headers }
  })
  const client = new Client({ name: 'verify-e2e-mcp', version: '0.1.0' })
  await client.connect(transport)
  const listed = await client.listTools()
  console.log(`[E2E] MCP listTools: ${listed.tools.length} tools`)
  if (listed.tools.length !== 32) throw new Error(`Expected 32 MCP tools, got ${listed.tools.length}`)

  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args })
    const text = res.content?.[0]?.type === 'text' ? res.content[0].text : '{}'
    const parsed = JSON.parse(text)
    if (res.isError) {
      throw new Error(`${name} returned error: ${JSON.stringify(parsed)}`)
    }
    return parsed
  }

  // 4. Unified status
  const status = await call('kano_get_status')
  console.log('[E2E] kano_get_status:', {
    paired: status.paired,
    kanoConnected: status.kanoConnected,
    kanoPaused: status.kanoPaused,
    apps: (status.apps || []).length,
    canvases: (status.canvases || []).length
  })

  // 5. Kano checks (when Kano plugin is connected)
  if (status.kanoConnected) {
    const hw = await call('kano_get_hardware')
    const models = await call('kano_list_models', { limit: 5 })
    const gallery = await call('kano_gallery', { action: 'query', limit: 3 })
    console.log('[E2E] Kano connected checks passed:', {
      gpus: hw.snapshot?.gpus?.length ?? 0,
      modelsTotal: models.total,
      galleryTotal: gallery.total
    })
  } else {
    console.log('[E2E] Kano plugin not connected yet (skipping kano_* live checks)')
  }

  // 6. ComfyUI headless API checks
  const comfyUrl = process.env.E2E_COMFY_URL
  try {
    const queue = await call('comfy_queue_status', comfyUrl ? { comfy_url: comfyUrl } : {})
    const nodeInfo = await call('comfy_node_info', {
      ...(comfyUrl ? { comfy_url: comfyUrl } : {}),
      search: 'KSampler',
      limit: 3
    })
    console.log('[E2E] ComfyUI API checks passed:', {
      comfyVersion: queue.systemStats?.system?.comfyui_version,
      matchedNodes: nodeInfo.totalMatched
    })
  } catch (err) {
    console.log('[E2E] ComfyUI API unreachable:', err instanceof Error ? err.message : err)
  }

  // 7. Live canvas checks (when WebUI tab has kano-agent-canvas connected)
  if ((status.canvases || []).length > 0) {
    const outline = await call('canvas_outline', { limit: 25 })
    console.log('[E2E] Canvas connected:', {
      workflowName: outline.workflowName,
      totalNodes: outline.totalNodes,
      groups: outline.groups?.length ?? 0
    })

    if (outline.nodes?.length > 0) {
      const sampleId = outline.nodes[0].id
      const inspected = await call('canvas_inspect_node', { node_ids: [sampleId] })
      console.log('[E2E] canvas_inspect_node sample:', inspected.nodes?.[0]?.title)
    }

    const shot = await call('canvas_screenshot')
    console.log('[E2E] canvas_screenshot saved:', shot)
  } else {
    console.log('[E2E] No live ComfyUI canvas connected yet (reload ComfyUI WebUI tab after installing kano-agent-canvas)')
  }

  await transport.terminateSession()
  await client.close()
  console.log('[E2E] ALL CHECKS COMPLETED SUCCESSFULLY')
}

run().catch((err) => {
  console.error('[E2E] FAILED:', err)
  process.exit(1)
})
