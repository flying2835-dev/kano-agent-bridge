import './style.css'
import { definePlugin, type PluginApi } from '@syncshio/kano-plugin-sdk'
import { createBridgeStore } from './state/bridge-store.js'
import { setActiveBridgeRuntime, clearActiveBridgeRuntime } from './state/runtime-context.js'
import { createLaunchOverridesParticipant } from './core/launch-overrides.js'
import { AgentBridgeServiceToken, createAgentBridgeService } from './core/service.js'
import { startKanoBridgeClient } from './core/bridge-client.js'
import { syncCanvasBridgeConfig } from './core/canvas-installer.js'
import TitlebarStatusPill from './components/TitlebarStatusPill.vue'
import AgentBridgePage from './AgentBridgePage.vue'

export default definePlugin({
  async activate(api: PluginApi) {
    const store = createBridgeStore(api)
    await store.init()

    const client = startKanoBridgeClient(api, store)
    setActiveBridgeRuntime(store, client)

    // Register cross-plugin Agent Bridge service so other Kano plugins can register custom tools
    const service = createAgentBridgeService(store, () => {
      void client.pushStateNow()
    })
    api.services.provide(AgentBridgeServiceToken, service)

    // Register launchPipeline participant for ComfyUI CLI/env overrides (2A)
    api.contribute.launchParticipant(createLaunchOverridesParticipant(store))

    // Register titlebar status pill & sidebar control console
    api.contribute.slot({
      id: 'agent-bridge-status-pill',
      slot: 'titlebar:status',
      order: 50,
      component: TitlebarStatusPill
    })

    api.contribute.page({
      id: 'console',
      label: 'Agent Bridge',
      icon: 'i-lucide-cpu',
      entry: 'sidebar',
      component: AgentBridgePage
    })

    // Command palette shortcuts
    api.contribute.command({
      id: 'open-console',
      label: '打开 Agent Bridge 控制台',
      icon: 'i-lucide-cpu',
      keywords: ['agent', 'mcp', 'bridge', 'comfyui'],
      async run(ctxApi) {
        await ctxApi.ui.openPage('agent-bridge:console')
      }
    })

    api.contribute.command({
      id: 'toggle-pause',
      label: '暂停 / 恢复 Agent 操控',
      icon: 'i-lucide-sliders-horizontal',
      keywords: ['agent', 'pause', 'resume', 'safety'],
      async run(ctxApi) {
        await store.setPaused(!store.state.paused)
        void client.pushStateNow()
        ctxApi.ui.toast.info(store.state.paused ? '已暂停 Agent 操控' : '已恢复 Agent 操控')
      }
    })

    // React to declarative settings changes from Kano Settings panel
    api.settings.onChange(async (nextSettings) => {
      let portChanged = false
      if (typeof nextSettings.bridgePort === 'number' && nextSettings.bridgePort !== store.state.port) {
        store.state.port = nextSettings.bridgePort
        portChanged = true
      }
      if (typeof nextSettings.allowNoAuth === 'boolean') {
        store.state.allowNoAuth = nextSettings.allowNoAuth
      }
      if (portChanged) {
        await syncCanvasBridgeConfig(api, store)
        client.reconnectNow()
      } else {
        void client.pushStateNow()
      }
    })

    api.onDispose(() => {
      client.stop()
      clearActiveBridgeRuntime()
    })
  }
})
