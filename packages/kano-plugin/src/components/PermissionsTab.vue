<script setup lang="ts">
import { computed, ref } from 'vue'
import type { PluginApi } from '@syncshio/kano-plugin-sdk'
import type { PolicyAction, PolicyCategory } from 'kano-agent-bridge-protocol'
import { getActiveBridgeRuntime } from '../state/runtime-context.js'
import { syncCanvasBridgeConfig } from '../core/canvas-installer.js'

const props = defineProps<{ api: PluginApi }>()
const { store, client } = getActiveBridgeRuntime()

const portInput = ref<number>(store.state.port)

const categories: Array<{ id: PolicyCategory; label: string; desc: string }> = [
  { id: 'install_extension', label: '安装 / 启停 ComfyUI 节点扩展', desc: '通过 Git + Python 安装自定义节点或切换启停状态（永不自动运行 install.py）' },
  { id: 'download_model', label: '模型下载入队', desc: '向 Kano 断点续传下载器推入新模型文件' },
  { id: 'app_lifecycle', label: '停止 / 重启应用与启动参数覆盖', desc: '停止/重启 ComfyUI 或修改 Kano launchPipeline 覆盖参数' },
  { id: 'destructive_file', label: '删除图库文件 / 清空活画布', desc: '将输出文件移入回收站或清空当前画布所有节点' }
]

const actions: Array<{ value: PolicyAction; label: string }> = [
  { value: 'confirm', label: '弹窗确认（推荐）' },
  { value: 'allow', label: '全自动放行' },
  { value: 'deny', label: '禁止执行' }
]

const overrideEntries = computed(() => Object.entries(store.state.launchOverrides))

async function updatePolicy(cat: PolicyCategory, val: PolicyAction) {
  await store.setPolicy(cat, val)
  void client.pushStateNow()
}

async function savePort() {
  try {
    await store.setPort(Number(portInput.value))
    await syncCanvasBridgeConfig(props.api, store)
    client.reconnectNow()
    props.api.ui.toast.success('端口已更新', `桥接端口已切换为 127.0.0.1:${store.state.port}`)
  } catch (err) {
    props.api.ui.toast.exception('端口无效', err)
  }
}

async function toggleNoAuth() {
  const next = !store.state.allowNoAuth
  await store.setAllowNoAuth(next)
  void client.pushStateNow()
  if (next) {
    props.api.ui.toast.warning('已开启本机无 Token 访问', 'Host/Origin/暂停开关与高危确认仍保持生效')
  }
}

async function toggleAutoReconnect() {
  const next = !store.state.autoReconnect
  await store.setAutoReconnect(next)
  void client.pushStateNow()
  if (next) {
    if (!store.state.bridgeConnected) {
      client.reconnectNow()
    }
    props.api.ui.toast.success('已开启断线自动重连', '桥接服务断开时 Kano 与 stdio Agent 将自动重连并拉起守护进程')
  } else {
    props.api.ui.toast.info('已关闭断线自动重连', '后续断开后需手动点击「检测连接」或手动启动桥接服务')
  }
}

async function handleClearOverrides(appId: string) {
  await store.clearLaunchOverrides(appId)
  void client.pushStateNow()
  props.api.ui.toast.info('已清空启动覆盖参数', `应用 ${appId} 下次启动将恢复原生参数`)
}
</script>

<template>
  <div class="space-y-4">
    <!-- High-impact policy table -->
    <div class="rounded-lg border p-4 space-y-3">
      <div class="text-sm font-semibold">高危操作权限策略</div>
      <div class="text-xs opacity-75">
        常规只读查询、画布改参、点击控件与运行生图在未暂停时自动放行；以下高影响操作可独立设置策略：
      </div>
      <div class="divide-y">
        <div
          v-for="cat in categories"
          :key="cat.id"
          class="flex flex-wrap items-center justify-between gap-2 py-2.5"
        >
          <div>
            <div class="text-xs font-medium">{{ cat.label }}</div>
            <div class="text-[11px] opacity-70">{{ cat.desc }}</div>
          </div>
          <div class="flex gap-1.5">
            <button
              v-for="act in actions"
              :key="act.value"
              type="button"
              class="rounded border px-2 py-1 text-xs"
              :class="store.state.policy[cat.id] === act.value ? 'border-sky-500 font-semibold' : 'opacity-70'"
              @click="updatePolicy(cat.id, act.value)"
            >
              {{ act.label }}
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Launch overrides transparency section -->
    <div class="rounded-lg border p-4 space-y-2">
      <div class="text-sm font-semibold">ComfyUI 启动参数覆盖（launchPipeline）</div>
      <div class="text-xs opacity-75">
        以下参数由 Agent 经由 Kano 官方启动管道附加注入，不会改写 ComfyUI 原生配置页表单，可随时在此一键清空：
      </div>
      <div v-if="overrideEntries.length === 0" class="text-xs opacity-60">当前无附加启动参数覆盖。</div>
      <div v-for="[appId, ov] in overrideEntries" :key="appId" class="rounded border p-2.5 text-xs space-y-1">
        <div class="flex items-center justify-between">
          <span class="font-medium">应用 ID: {{ appId }}</span>
          <button
            type="button"
            class="rounded border border-red-500/40 px-2 py-0.5 text-xs"
            @click="handleClearOverrides(appId)"
          >
            清空覆盖参数
          </button>
        </div>
        <div v-if="ov.extraArgs.length">附加参数：<code>{{ ov.extraArgs.join(' ') }}</code></div>
        <div v-if="ov.removeArgs.length">移除参数：<code>{{ ov.removeArgs.join(' ') }}</code></div>
        <div v-if="Object.keys(ov.env).length">环境变量：<code>{{ JSON.stringify(ov.env) }}</code></div>
      </div>
    </div>

    <!-- Port & fallback auth -->
    <div class="rounded-lg border p-4 space-y-3">
      <div class="text-sm font-semibold">连接控制、端口与回环安全</div>
      <div class="flex items-center justify-between text-xs">
        <div>
          <div class="font-medium">断线自动重连与自动拉起桥接服务（推荐）</div>
          <div class="text-[11px] opacity-70">本地桥接服务断开或退出时，Kano 自动重连，外部 stdio Agent 调用时自动重新拉起 19527 服务</div>
        </div>
        <button
          type="button"
          class="rounded border px-2.5 py-1 text-xs"
          :class="store.state.autoReconnect ? 'border-emerald-500/60 font-semibold' : 'opacity-75'"
          @click="toggleAutoReconnect"
        >
          {{ store.state.autoReconnect ? '已开启（推荐）' : '已关闭（点击开启）' }}
        </button>
      </div>
      <div class="flex items-center gap-2 text-xs">
        <span>监听端口（仅 127.0.0.1）：</span>
        <input
          :value="portInput"
          type="number"
          min="1024"
          max="65535"
          class="w-28 rounded border bg-transparent px-2 py-1 text-xs"
          @input="portInput = Number(($event.target as HTMLInputElement).value)"
        />
        <button type="button" class="rounded border px-2.5 py-1 text-xs" @click="savePort">保存端口</button>
      </div>
      <div class="flex items-center justify-between text-xs">
        <div>
          <div class="font-medium">允许本机无 Token 访问（不推荐）</div>
          <div class="text-[11px] opacity-70">仅放宽 /mcp 与 /api/v1/* 的 Bearer 校验，永不绕过 Host/Origin/暂停开关</div>
        </div>
        <button type="button" class="rounded border px-2.5 py-1 text-xs" @click="toggleNoAuth">
          {{ store.state.allowNoAuth ? '已开启（点击关闭）' : '已关闭（推荐）' }}
        </button>
      </div>
    </div>
  </div>
</template>
