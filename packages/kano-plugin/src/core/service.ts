import { defineService, type PluginSubscriptionToken } from '@syncshio/kano-plugin-sdk'
import type { CustomPluginToolDef } from '@kano-agent-bridge/protocol'
import type { BridgeStore, CustomToolHandler } from '../state/bridge-store.js'

export interface AgentBridgeService {
  getStatus(): {
    port: number
    bridgeConnected: boolean
    paused: boolean
    connectedAgentsCount: number
    canvasesCount: number
  }
  registerTool(definition: CustomPluginToolDef, handler: CustomToolHandler): PluginSubscriptionToken
}

export const AgentBridgeServiceToken = defineService<AgentBridgeService>('kano:agent-bridge')

export function createAgentBridgeService(
  store: BridgeStore,
  onToolsChanged?: () => void
): AgentBridgeService {
  let seq = 0
  return {
    getStatus() {
      return {
        port: store.state.port,
        bridgeConnected: store.state.bridgeConnected,
        paused: store.state.paused,
        connectedAgentsCount: store.state.connectedAgents.length,
        canvasesCount: store.state.canvases.length
      }
    },
    registerTool(definition: CustomPluginToolDef, handler: CustomToolHandler): PluginSubscriptionToken {
      const disposeFn = store.registerCustomTool(definition, handler)
      onToolsChanged?.()
      const id = `agent-bridge-custom-tool-${++seq}`
      return {
        id,
        dispose() {
          disposeFn()
          onToolsChanged?.()
        }
      }
    }
  }
}
