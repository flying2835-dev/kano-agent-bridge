<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { PluginApi } from '@syncshio/kano-plugin-sdk'
import { generateAgentConfigs } from '@kano-agent-bridge/protocol'
import { getActiveBridgeRuntime } from '../state/runtime-context.js'
import { collectKanoApps } from '../core/kano-executors.js'
import {
  getCanvasBridgeInstallStatus,
  installOrUpdateCanvasBridge,
  uninstallCanvasBridge,
  type CanvasInstallStatus
} from '../core/canvas-installer.js'

const props = defineProps<{ api: PluginApi }>()
const { store, client } = getActiveBridgeRuntime()

const comfyApps = computed(() => collectKanoApps(props.api, 'comfyui'))
const selectedAppId = ref<string>(comfyApps.value[0]?.id ?? '')
const canvasStatus = ref<CanvasInstallStatus | null>(null)
const busy = ref(false)
const probeMessage = ref<string>('')

const daemonStartCmd = computed(
  () =>
    generateAgentConfigs({
      port: store.state.port,
      masterToken: store.state.masterToken,
      canvasToken: store.state.canvasToken,
      mode: 'npx'
    }).daemon_start
)

async function refreshCanvasStatus() {
  if (!selectedAppId.value && comfyApps.value[0]) {
    selectedAppId.value = comfyApps.value[0].id
  }
  if (!selectedAppId.value) {
    canvasStatus.value = null
    return
  }
  try {
    canvasStatus.value = await getCanvasBridgeInstallStatus(props.api, selectedAppId.value)
  } catch {
    canvasStatus.value = null
  }
}

async function handleProbe() {
  busy.value = true
  try {
    const res = await client.probeHealth()
    if (res.ok) {
      probeMessage.value = res.paired ? '桥接服务在线（已配对），正在重连…' : '桥接服务在线但未配对，请使用带 Token 的命令启动'
      client.reconnectNow()
      props.api.ui.toast.success('检测成功', probeMessage.value)
    } else {
      probeMessage.value = `未检测到本地桥接服务 (127.0.0.1:${store.state.port})`
      props.api.ui.toast.warning('未检测到桥接服务', probeMessage.value)
    }
  } finally {
    busy.value = false
  }
}

async function handleInstallCanvas() {
  if (!selectedAppId.value) return
  busy.value = true
  try {
    const res = await installOrUpdateCanvasBridge(props.api, selectedAppId.value, store)
    await refreshCanvasStatus()
    props.api.ui.toast.success('画布桥已安装', `已写入 ${res.targetDir}，请重启 ComfyUI 生效`)
  } catch (err) {
    props.api.ui.toast.exception('安装画布桥失败', err)
  } finally {
    busy.value = false
  }
}

async function handleUninstallCanvas() {
  if (!selectedAppId.value) return
  busy.value = true
  try {
    await uninstallCanvasBridge(props.api, selectedAppId.value)
    await refreshCanvasStatus()
    props.api.ui.toast.info('已卸载画布桥', '重启 ComfyUI 后彻底生效')
  } catch (err) {
    props.api.ui.toast.exception('卸载画布桥失败', err)
  } finally {
    busy.value = false
  }
}

async function togglePause() {
  await store.setPaused(!store.state.paused)
  void client.pushStateNow()
}

async function copyText(text: string, label: string) {
  try {
    await globalThis.navigator?.clipboard?.writeText(text)
    props.api.ui.toast.success('已复制', label)
  } catch {
    props.api.ui.toast.info('请手动复制', label)
  }
}

onMounted(() => {
  void refreshCanvasStatus()
})
</script>

<template>
  <div class="space-y-4">
    <!-- Status summary cards -->
    <div class="grid grid-cols-1 gap-3 md:grid-cols-3">
      <div class="rounded-lg border p-3">
        <div class="text-xs opacity-70">本地 MCP Bridge (127.0.0.1:{{ store.state.port }})</div>
        <div class="mt-1 flex items-center justify-between">
          <span class="text-base font-semibold">
            {{ store.state.bridgeConnected ? '已连接' : '未连接' }}
          </span>
          <button
            type="button"
            class="rounded border px-2 py-1 text-xs hover:opacity-80"
            :disabled="busy"
            @click="handleProbe"
          >
            检测连接
          </button>
        </div>
        <div v-if="probeMessage" class="mt-1 text-xs opacity-75">{{ probeMessage }}</div>
      </div>

      <div class="rounded-lg border p-3">
        <div class="text-xs opacity-70">活跃 ComfyUI 活画布</div>
        <div class="mt-1 text-base font-semibold">{{ store.state.canvases.length }} 个已连接</div>
        <div class="mt-1 text-xs opacity-75">
          {{ store.state.canvases[0]?.workflowName || '打开 Kano 内嵌 WebUI 后自动连接' }}
        </div>
      </div>

      <div class="rounded-lg border p-3">
        <div class="text-xs opacity-70">Agent 操控总开关</div>
        <div class="mt-1 flex items-center justify-between">
          <span class="text-base font-semibold">{{ store.state.paused ? '已暂停' : '运行中' }}</span>
          <button
            type="button"
            class="rounded border px-2.5 py-1 text-xs font-medium"
            @click="togglePause"
          >
            {{ store.state.paused ? '恢复操控' : '暂停操控' }}
          </button>
        </div>
        <div class="mt-1 text-xs opacity-75">已记录 {{ store.state.connectedAgents.length }} 个 Agent 客户端</div>
      </div>
    </div>

    <!-- Offline daemon startup guide -->
    <div v-if="!store.state.bridgeConnected" class="rounded-lg border border-amber-500/40 p-4 space-y-2">
      <div class="text-sm font-semibold">启动本地桥接服务（需要 Node.js ≥ 22）</div>
      <p class="text-xs opacity-80">
        如果你使用 stdio 型 Agent（Antigravity / DeepSeek dsh / WorkBuddy / Claude），直接前往「接入 Agent」复制配置后会自动拉起守护进程；
        若使用纯 HTTP / 非 MCP 平台，可在终端运行以下命令启动桥接服务：
      </p>
      <pre class="overflow-x-auto rounded bg-black/20 p-2 text-xs">{{ daemonStartCmd.command }}</pre>
      <div class="flex gap-2">
        <button
          type="button"
          class="rounded border px-2.5 py-1 text-xs"
          @click="copyText(daemonStartCmd.command, '启动命令 (Bash/macOS/Linux)')"
        >
          复制启动命令
        </button>
        <button
          type="button"
          class="rounded border px-2.5 py-1 text-xs"
          @click="copyText(daemonStartCmd.powershellCommand, 'PowerShell 启动命令')"
        >
          复制 PowerShell 命令
        </button>
      </div>
    </div>

    <!-- One-click ComfyUI canvas bridge deployment -->
    <div class="rounded-lg border p-4 space-y-3">
      <div class="flex items-center justify-between">
        <div>
          <div class="text-sm font-semibold">ComfyUI 活画布桥接扩展（kano-agent-canvas）</div>
          <div class="text-xs opacity-75">
            安装后可在 Kano 内嵌 WebUI 实时读取和编辑工作流节点、操作自定义 DOM 控件（如 UIL_SmartLoRA_UI）并支持 Ctrl+Z 撤销。
          </div>
        </div>
        <span class="rounded border px-2 py-0.5 text-xs">
          {{
            canvasStatus?.status === 'up-to-date'
              ? `已安装 v${canvasStatus.installedVersion}`
              : canvasStatus?.status === 'outdated'
                ? `可更新 (${canvasStatus.installedVersion ?? '旧版'} → ${canvasStatus.bundledVersion})`
                : '未安装'
          }}
        </span>
      </div>

      <div v-if="comfyApps.length > 0" class="flex flex-wrap items-center gap-2">
        <select
          :value="selectedAppId"
          class="rounded border bg-transparent px-2 py-1 text-xs"
          @change="selectedAppId = ($event.target as HTMLSelectElement).value; refreshCanvasStatus()"
        >
          <option v-for="app in comfyApps" :key="app.id" :value="app.id">
            {{ app.name }} ({{ app.status }})
          </option>
        </select>

        <button
          type="button"
          class="rounded border px-3 py-1 text-xs font-medium"
          :disabled="busy"
          @click="handleInstallCanvas"
        >
          {{ !canvasStatus || canvasStatus.status === 'not-installed' ? '一键安装画布桥' : '更新画布桥' }}
        </button>

        <button
          v-if="canvasStatus && canvasStatus.status !== 'not-installed'"
          type="button"
          class="rounded border border-red-500/40 px-3 py-1 text-xs"
          :disabled="busy"
          @click="handleUninstallCanvas"
        >
          卸载画布桥
        </button>
      </div>
      <div v-else class="text-xs opacity-75">尚未在 Kano 中检测到 ComfyUI 实例，请先导入或安装 ComfyUI。</div>
    </div>
  </div>
</template>
