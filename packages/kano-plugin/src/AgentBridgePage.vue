<script setup lang="ts">
import { ref } from 'vue'
import type { PluginApi } from '@syncshio/kano-plugin-sdk'
import OverviewTab from './components/OverviewTab.vue'
import ConnectAgentsTab from './components/ConnectAgentsTab.vue'
import PermissionsTab from './components/PermissionsTab.vue'
import ActivityLogTab from './components/ActivityLogTab.vue'

defineProps<{ api: PluginApi }>()

type TabId = 'overview' | 'connect' | 'permissions' | 'activity'
const activeTab = ref<TabId>('overview')

const tabs: Array<{ id: TabId; label: string }> = [
  { id: 'overview', label: '总览与画布桥' },
  { id: 'connect', label: '接入 Agent' },
  { id: 'permissions', label: '权限与参数' },
  { id: 'activity', label: '活动日志' }
]
</script>

<template>
  <div class="mx-auto max-w-5xl space-y-4 p-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <div>
        <h1 class="text-lg font-bold">Agent Bridge</h1>
        <p class="text-xs opacity-75">
          统一接入 Antigravity、DeepSeek (dsh)、WorkBuddy 或任意 MCP / HTTP Agent，安全操控 Kano 与 ComfyUI 活画布。
        </p>
      </div>
    </div>

    <div class="flex flex-wrap gap-2 border-b pb-2">
      <button
        v-for="tab in tabs"
        :key="tab.id"
        type="button"
        class="rounded-md border px-3 py-1.5 text-xs font-medium"
        :class="activeTab === tab.id ? 'border-sky-500 font-semibold' : 'opacity-75 hover:opacity-100'"
        @click="activeTab = tab.id"
      >
        {{ tab.label }}
      </button>
    </div>

    <OverviewTab v-if="activeTab === 'overview'" :api="api" />
    <ConnectAgentsTab v-else-if="activeTab === 'connect'" :api="api" />
    <PermissionsTab v-else-if="activeTab === 'permissions'" :api="api" />
    <ActivityLogTab v-else :api="api" />
  </div>
</template>
