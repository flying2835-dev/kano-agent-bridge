<script setup lang="ts">
import { computed } from 'vue'
import type { PluginApi } from '@syncshio/kano-plugin-sdk'
import { getActiveBridgeRuntime } from '../state/runtime-context.js'

const props = defineProps<{ api: PluginApi }>()
const { store, client } = getActiveBridgeRuntime()

const statusInfo = computed(() => {
  if (store.state.paused) {
    return { label: '已暂停', dotClass: 'bg-amber-400', badgeClass: 'border-amber-500/40 text-amber-300' }
  }
  if (!store.state.bridgeConnected) {
    return { label: '桥接未启动', dotClass: 'bg-neutral-400', badgeClass: 'border-neutral-500/30 opacity-80' }
  }
  if (store.state.pendingApprovalCount > 0) {
    return { label: '等待确认', dotClass: 'bg-amber-400 animate-pulse', badgeClass: 'border-amber-500/50 text-amber-300' }
  }
  if (store.state.workingCount > 0) {
    return { label: 'Agent 操控中', dotClass: 'bg-sky-400 animate-pulse', badgeClass: 'border-sky-500/50 text-sky-300' }
  }
  return { label: 'Agent 就绪', dotClass: 'bg-emerald-400', badgeClass: 'border-emerald-500/40 text-emerald-300' }
})

async function togglePause() {
  const next = !store.state.paused
  await store.setPaused(next)
  void client.pushStateNow()
  props.api.ui.toast.info(next ? '已暂停 Agent 操控' : '已恢复 Agent 操控')
}

async function openConsole() {
  await props.api.ui.openPage('agent-bridge:console')
}
</script>

<template>
  <div
    class="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs select-none"
    :class="statusInfo.badgeClass"
  >
    <span class="inline-block h-2 w-2 rounded-full" :class="statusInfo.dotClass" />
    <button
      type="button"
      class="font-medium hover:underline"
      @click="openConsole"
    >
      {{ statusInfo.label }}
    </button>
    <button
      type="button"
      class="ml-1 rounded px-1.5 py-0.5 text-[11px] bg-black/15 hover:bg-black/25"
      @click="togglePause"
    >
      {{ store.state.paused ? '恢复' : '暂停' }}
    </button>
  </div>
</template>
