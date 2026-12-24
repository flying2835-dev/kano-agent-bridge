import type { BridgeStore } from './bridge-store.js'
import type { KanoBridgeClientHandle } from '../core/bridge-client.js'

export interface ActiveBridgeRuntime {
  store: BridgeStore
  client: KanoBridgeClientHandle
}

let activeRuntime: ActiveBridgeRuntime | null = null

export function setActiveBridgeRuntime(store: BridgeStore, client: KanoBridgeClientHandle): void {
  activeRuntime = { store, client }
}

export function getActiveBridgeRuntime(): ActiveBridgeRuntime {
  if (!activeRuntime) {
    throw new Error('Agent Bridge runtime is not initialized yet')
  }
  return activeRuntime
}

export function clearActiveBridgeRuntime(): void {
  activeRuntime = null
}
