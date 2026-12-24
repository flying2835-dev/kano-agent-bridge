<script setup lang="ts">
import { computed, ref } from 'vue'
import type { PluginApi } from '@syncshio/kano-plugin-sdk'
import { getActiveBridgeRuntime } from '../state/runtime-context.js'

const props = defineProps<{ api: PluginApi }>()
const { store } = getActiveBridgeRuntime()

const filterQuery = ref('')

const filteredLogs = computed(() => {
  const q = filterQuery.value.trim().toLowerCase()
  const list = [...store.state.activityLog].reverse()
  if (!q) return list
  return list.filter(
    (entry) =>
      entry.tool.toLowerCase().includes(q) ||
      entry.caller.clientName.toLowerCase().includes(q) ||
      (entry.errorCode ?? '').toLowerCase().includes(q)
  )
})

function exportLogs() {
  props.api.ui.downloadTextFile(
    `kano-agent-bridge-log-${Date.now()}.json`,
    JSON.stringify(store.state.activityLog, null, 2),
    'application/json'
  )
}
</script>

<template>
  <div class="space-y-4">
    <!-- Connected agents roster -->
    <div class="rounded-lg border p-3 space-y-2">
      <div class="text-sm font-semibold">已接入 Agent 客户端（{{ store.state.connectedAgents.length }}）</div>
      <div v-if="store.state.connectedAgents.length === 0" class="text-xs opacity-65">
        暂无 Agent 调用记录。前往「接入 Agent」复制配置连接 Antigravity / DeepSeek / WorkBuddy。
      </div>
      <div v-else class="flex flex-wrap gap-2">
        <div
          v-for="ag in store.state.connectedAgents"
          :key="ag.id"
          class="rounded border px-2.5 py-1 text-xs"
        >
          <span class="font-medium">{{ ag.clientName }}</span>
          <span class="ml-1.5 opacity-70">{{ ag.transport }} · {{ ag.callCount }} 次调用</span>
        </div>
      </div>
    </div>

    <!-- Activity feed -->
    <div class="rounded-lg border p-3 space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="text-sm font-semibold">实时活动日志（最近 {{ store.state.activityLog.length }} 条）</div>
        <div class="flex items-center gap-2">
          <input
            :value="filterQuery"
            type="text"
            placeholder="过滤工具 / Agent / 错误码"
            class="rounded border bg-transparent px-2 py-1 text-xs"
            @input="filterQuery = ($event.target as HTMLInputElement).value"
          />
          <button type="button" class="rounded border px-2 py-1 text-xs" @click="exportLogs">导出 JSON</button>
          <button type="button" class="rounded border px-2 py-1 text-xs" @click="store.clearActivityLog()">清空日志</button>
        </div>
      </div>

      <div v-if="filteredLogs.length === 0" class="py-6 text-center text-xs opacity-60">暂无匹配日志</div>
      <div v-else class="max-h-80 overflow-y-auto divide-y text-xs">
        <div v-for="entry in filteredLogs" :key="entry.id" class="flex items-center justify-between gap-2 py-1.5">
          <div class="min-w-0 flex-1 truncate">
            <span :class="entry.ok ? 'text-emerald-400' : 'text-red-400'" class="mr-1.5 font-mono">
              {{ entry.ok ? 'OK' : entry.errorCode || 'ERR' }}
            </span>
            <span class="font-medium">{{ entry.tool }}</span>
            <span class="ml-1.5 opacity-70">[{{ entry.caller.clientName }}]</span>
            <span v-if="entry.errorMessage" class="ml-1.5 text-red-300">{{ entry.errorMessage }}</span>
          </div>
          <div class="shrink-0 opacity-60">{{ entry.durationMs }}ms</div>
        </div>
      </div>
    </div>
  </div>
</template>
