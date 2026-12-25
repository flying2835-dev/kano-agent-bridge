<script setup lang="ts">
import { computed } from 'vue'
import type { PluginApi } from '@syncshio/kano-plugin-sdk'
import { getActiveBridgeRuntime } from '../state/runtime-context.js'

const props = defineProps<{ api: PluginApi }>()
const { store, client } = getActiveBridgeRuntime()

const statusInfo = computed(() => {
  if (store.state.paused) {
    return { label: '已暂停', dotClass: 'bg-amber-500', badgeClass: 'border-amber-500/40 text-amber-600 dark:text-amber-400' }
  }
  if (!store.state.bridgeConnected) {
    return { label: '桥接未启动', dotClass: 'bg-neutral-400', badgeClass: 'border-neutral-400/40 opacity-85' }
  }
  if (store.state.pendingApprovalCount > 0) {
    return { label: '等待确认', dotClass: 'bg-amber-500 animate-pulse', badgeClass: 'border-amber-500/50 text-amber-600 dark:text-amber-400' }
  }
  if (store.state.workingCount > 0) {
    return { label: 'Agent 操控中', dotClass: 'bg-sky-500 animate-pulse', badgeClass: 'border-sky-500/50 text-sky-600 dark:text-sky-400' }
  }
  return { label: 'Agent 就绪', dotClass: 'bg-emerald-500', badgeClass: 'border-emerald-500/40 text-emerald-600 dark:text-emerald-400' }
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
    class="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-xs select-none"
    :class="statusInfo.badgeClass"
  >
    <span class="inline-block h-2 w-2 shrink-0 rounded-full" :class="statusInfo.dotClass" />
    <button
      type="button"
      class="whitespace-nowrap font-medium hover:underline"
      @click="openConsole"
    >
      {{ statusInfo.label }}
    </button>
    <button
      type="button"
      class="ml-1 shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[11px] bg-black/10 hover:bg-black/20 dark:bg-white/10 dark:hover:bg-white/20"
      @click="togglePause"
    >
      {{ store.state.paused ? '恢复' : '暂停' }}
    </button>
  </div>
</template>
