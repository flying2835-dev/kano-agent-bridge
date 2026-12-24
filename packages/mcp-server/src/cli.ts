#!/usr/bin/env node
import { loadBridgeConfig } from './config.js'
import { startBridgeServer } from './http-server.js'
import { runStdioProxy } from './stdio-proxy.js'

async function main(): Promise<void> {
  const cfg = loadBridgeConfig(process.argv.slice(2), process.env)

  if (cfg.stdioMode) {
    await runStdioProxy(cfg)
    return
  }

  if (cfg.allowNoAuth) {
    console.warn(
      '[SECURITY WARNING] --allow-no-auth is enabled: localhost MCP/REST endpoints do not require Bearer auth (Host/Origin/Pause protections remain active).'
    )
  }
  if (cfg.allowHeadlessWithoutKano) {
    console.warn(
      '[SECURITY WARNING] --allow-headless-without-kano is enabled: non-destructive ComfyUI/Canvas actions may execute while Kano is disconnected.'
    )
  }

  const running = await startBridgeServer(cfg)

  if (!cfg.paired) {
    console.warn(
      `[kano-agent-bridge-mcp] Listening on http://127.0.0.1:${running.port} in UNPAIRED mode.`
    )
    console.warn(
      'Open Kano -> Agent Bridge -> Connect Agents to copy the paired startup command with KANO_BRIDGE_TOKEN and KANO_BRIDGE_CANVAS_TOKEN.'
    )
  } else {
    console.log(
      `[kano-agent-bridge-mcp] Ready on http://127.0.0.1:${running.port} (MCP: /mcp, REST: /api/v1/tools, OpenAPI: /api/v1/openapi.json)`
    )
  }

  const stop = async () => {
    await running.close()
    process.exit(0)
  }
  process.once('SIGINT', () => void stop())
  process.once('SIGTERM', () => void stop())
}

main().catch((err) => {
  console.error('[kano-agent-bridge-mcp] Fatal:', err instanceof Error ? err.message : err)
  process.exit(1)
})
