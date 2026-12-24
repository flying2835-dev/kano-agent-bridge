<script setup lang="ts">
import { computed, ref } from 'vue'
import type { PluginApi } from '@syncshio/kano-plugin-sdk'
import { generateAgentConfigs } from '@kano-agent-bridge/protocol'
import { getActiveBridgeRuntime } from '../state/runtime-context.js'

const props = defineProps<{ api: PluginApi }>()
const { store, client } = getActiveBridgeRuntime()

const mode = ref<'npx' | 'local'>('npx')
const localCliPath = ref<string>('./packages/mcp-server/dist/cli.js')
const rotating = ref(false)
const testing = ref(false)

const bundle = computed(() =>
  generateAgentConfigs({
    port: store.state.port,
    masterToken: store.state.masterToken,
    canvasToken: store.state.canvasToken,
    mode: mode.value,
    localCliPath: localCliPath.value,
    allowNoAuth: store.state.allowNoAuth
  })
)

async function copy(text: string, label: string) {
  try {
    await globalThis.navigator?.clipboard?.writeText(text)
    props.api.ui.toast.success('已复制配置', label)
  } catch {
    props.api.ui.toast.info('请手动复制', label)
  }
}

async function handleRotateTokens() {
  rotating.value = true
  try {
    const res = await client.rotateTokensAndSync()
    if (res.warning) {
      props.api.ui.toast.warning('Token 已更新（需重启桥接服务作废旧 Token）', res.warning)
    } else {
      props.api.ui.toast.warning('Token 已重置', '旧 Token 已作废，请重新复制配置更新外部 Agent')
    }
  } catch (err) {
    props.api.ui.toast.exception('重置 Token 失败', err)
  } finally {
    rotating.value = false
  }
}

async function handleTestConnection() {
  testing.value = true
  try {
    const res = await client.probeHealth()
    if (res.ok) {
      props.api.ui.toast.success('连通正常', `127.0.0.1:${store.state.port} 在线`)
    } else {
      props.api.ui.toast.warning('未连通', `请先启动本地桥接服务 (端口 ${store.state.port})`)
    }
  } finally {
    testing.value = false
  }
}
</script>

<template>
  <div class="space-y-4">
    <div
      v-if="store.state.needsAgentReconfig"
      class="rounded-lg border border-amber-500/50 p-3 text-xs"
    >
      双 Token 已重置：画布桥配置已自动同步，请重新复制下方配置更新你的 Antigravity / DeepSeek / WorkBuddy / 自定义 Agent。
    </div>

    <!-- Mode & Token controls -->
    <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
      <div class="flex items-center gap-2">
        <span class="text-xs opacity-75">命令模式：</span>
        <button
          type="button"
          class="rounded border px-2.5 py-1 text-xs"
          :class="mode === 'npx' ? 'font-semibold border-sky-500' : 'opacity-75'"
          @click="mode = 'npx'"
        >
          市场发布 (npx)
        </button>
        <button
          type="button"
          class="rounded border px-2.5 py-1 text-xs"
          :class="mode === 'local' ? 'font-semibold border-sky-500' : 'opacity-75'"
          @click="mode = 'local'"
        >
          本地开发路径
        </button>
      </div>

      <div class="flex items-center gap-2">
        <button
          type="button"
          class="rounded border px-2.5 py-1 text-xs"
          :disabled="testing"
          @click="handleTestConnection"
        >
          测试连通
        </button>
        <button
          type="button"
          class="rounded border border-amber-500/40 px-2.5 py-1 text-xs"
          :disabled="rotating"
          @click="handleRotateTokens"
        >
          重置双 Token
        </button>
      </div>
    </div>

    <div v-if="mode === 'local'" class="flex items-center gap-2 text-xs">
      <span class="opacity-75">本地 CLI 路径：</span>
      <input
        :value="localCliPath"
        type="text"
        class="flex-1 rounded border bg-transparent px-2 py-1 text-xs"
        @input="localCliPath = ($event.target as HTMLInputElement).value"
      />
    </div>

    <!-- Preset Agent cards -->
    <div class="grid grid-cols-1 gap-3 lg:grid-cols-2">
      <div class="rounded-lg border p-3 space-y-2">
        <div class="flex items-center justify-between">
          <div class="text-sm font-semibold">{{ bundle.antigravity.label }}</div>
          <div class="flex gap-1.5">
            <button type="button" class="rounded border px-2 py-0.5 text-xs" @click="copy(bundle.antigravity.httpSnippet, 'Antigravity HTTP')">复制 HTTP</button>
            <button type="button" class="rounded border px-2 py-0.5 text-xs" @click="copy(bundle.antigravity.stdioSnippet, 'Antigravity stdio')">复制 stdio</button>
          </div>
        </div>
        <pre class="max-h-40 overflow-auto rounded bg-black/20 p-2 text-[11px]">{{ bundle.antigravity.stdioSnippet }}</pre>
      </div>

      <div class="rounded-lg border p-3 space-y-2">
        <div class="flex items-center justify-between">
          <div class="text-sm font-semibold">{{ bundle.deepseek_dsh.label }}</div>
          <div class="flex gap-1.5">
            <button type="button" class="rounded border px-2 py-0.5 text-xs" @click="copy(bundle.deepseek_dsh.httpSnippet, 'DeepSeek dsh HTTP')">复制 HTTP</button>
            <button type="button" class="rounded border px-2 py-0.5 text-xs" @click="copy(bundle.deepseek_dsh.stdioSnippet, 'DeepSeek dsh stdio')">复制 stdio</button>
          </div>
        </div>
        <pre class="max-h-40 overflow-auto rounded bg-black/20 p-2 text-[11px]">{{ bundle.deepseek_dsh.httpSnippet }}</pre>
      </div>

      <div class="rounded-lg border p-3 space-y-2">
        <div class="flex items-center justify-between">
          <div class="text-sm font-semibold">{{ bundle.workbuddy.label }}</div>
          <div class="flex gap-1.5">
            <button type="button" class="rounded border px-2 py-0.5 text-xs" @click="copy(bundle.workbuddy.httpSnippet, 'WorkBuddy HTTP')">复制 HTTP</button>
            <button type="button" class="rounded border px-2 py-0.5 text-xs" @click="copy(bundle.workbuddy.stdioSnippet, 'WorkBuddy stdio')">复制 stdio</button>
          </div>
        </div>
        <pre class="max-h-40 overflow-auto rounded bg-black/20 p-2 text-[11px]">{{ bundle.workbuddy.httpSnippet }}</pre>
      </div>

      <div class="rounded-lg border p-3 space-y-2">
        <div class="flex items-center justify-between">
          <div class="text-sm font-semibold">{{ bundle.claude_cursor.label }}</div>
          <div class="flex gap-1.5">
            <button type="button" class="rounded border px-2 py-0.5 text-xs" @click="copy(bundle.claude_cursor.httpSnippet, 'Claude/Cursor HTTP')">复制 HTTP</button>
            <button type="button" class="rounded border px-2 py-0.5 text-xs" @click="copy(bundle.claude_cursor.stdioSnippet, 'Claude/Cursor stdio')">复制 stdio</button>
          </div>
        </div>
        <pre class="max-h-40 overflow-auto rounded bg-black/20 p-2 text-[11px]">{{ bundle.claude_cursor.stdioSnippet }}</pre>
      </div>
    </div>

    <!-- Universal HTTP / OpenAPI / OpenAI Tools API -->
    <div class="rounded-lg border p-3 space-y-2">
      <div class="flex items-center justify-between">
        <div class="text-sm font-semibold">{{ bundle.generic_http.label }}</div>
        <div class="flex gap-1.5">
          <button type="button" class="rounded border px-2 py-0.5 text-xs" @click="copy(bundle.generic_mcp.endpointUrl, 'MCP Endpoint')">复制 MCP URL</button>
          <button type="button" class="rounded border px-2 py-0.5 text-xs" @click="copy(bundle.generic_http.openapiUrl, 'OpenAPI URL')">复制 OpenAPI</button>
          <button type="button" class="rounded border px-2 py-0.5 text-xs" @click="copy(bundle.generic_http.curlSnippet, 'curl 测试命令')">复制 curl</button>
        </div>
      </div>
      <div class="text-xs opacity-80">
        MCP 端点：<code>{{ bundle.generic_mcp.endpointUrl }}</code> · OpenAPI：<code>{{ bundle.generic_http.openapiUrl }}</code> · OpenAI Tools：<code>{{ bundle.generic_http.openaiToolsUrl }}</code>
      </div>
      <pre class="overflow-x-auto rounded bg-black/20 p-2 text-[11px]">{{ bundle.generic_http.curlSnippet }}</pre>
    </div>
  </div>
</template>
