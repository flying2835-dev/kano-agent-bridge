import type { PluginLaunchParticipant } from '@syncshio/kano-plugin-sdk'
import type { BridgeStore } from '../state/bridge-store.js'

export function createLaunchOverridesParticipant(store: BridgeStore): PluginLaunchParticipant {
  return {
    id: 'agent-bridge-overrides',
    order: 900,
    filter: { pluginIds: ['comfyui'] },
    async afterCompile(ctx, draft) {
      const overrides = store.getLaunchOverrides(ctx.appId)
      const hasArgs = overrides.extraArgs.length > 0 || overrides.removeArgs.length > 0
      const hasEnv = Object.keys(overrides.env).length > 0
      if (!hasArgs && !hasEnv) return

      const currentArgs = Array.isArray(draft.args) ? [...draft.args] : []
      const removeSet = new Set(overrides.removeArgs)
      const filteredArgs = currentArgs.filter((arg) => !removeSet.has(arg))

      for (const extra of overrides.extraArgs) {
        filteredArgs.push(extra)
      }
      draft.args = filteredArgs

      const currentEnv = draft.env ? { ...draft.env } : {}
      for (const [k, v] of Object.entries(overrides.env)) {
        currentEnv[k] = v
      }
      draft.env = currentEnv

      ctx.log(
        'agent-bridge',
        `Applied launch overrides (extraArgs: [${overrides.extraArgs.join(' ')}], removeArgs: [${overrides.removeArgs.join(' ')}], envKeys: [${Object.keys(overrides.env).join(', ')}])`
      )
    }
  }
}
