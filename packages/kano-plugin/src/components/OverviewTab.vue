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
const daemonMode = ref<'npx' | 'local'>('npx')
const daemonLocalCliPath = ref<string>('./packages/mcp-server/dist/cli.js')

const daemonStartCmd = computed(
  () =>
    generateAgentConfigs({
      port: store.state.port,
      masterToken: store.state.masterToken,
      canvasToken: store.state.canvasToken,
      mode: daemonMode.value,
      localCliPath: daemonLocalCliPath.value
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

const authorizedCanvasCount = computed(
  () => store.state.selectableCanvases.filter((c) => c.authorized).length
)

const selectionModeSummary = computed(() => {
  const mode = store.state.canvasSelection.mode
  const total = store.state.selectableCanvases.length
  const count = authorizedCanvasCount.value
  if (mode === 'none') {
    return '当前模式：已断开所有画布授权 · AI 暂时无法读取或修改任何画布'
  }
  if (mode === 'custom') {
    return `当前模式：自定义多选（已授权 ${count} / ${total} 个画布）· AI 仅能访问已勾选画布并自动切换协同`
  }
  return '当前模式：智能跟随当前激活画布（新用户零配置可用；勾选任意画布即切换为多画布协同白名单）'
})

function formatOriginShort(url: string): string {
  try {
    const parsed = new URL(url)
    return parsed.port ? `:${parsed.port}` : parsed.host
  } catch {
    return url
  }
}

async function handleToggleCanvas(targetId: string) {
  await store.toggleCanvasTarget(targetId)
  void client.pushStateNow()
}

async function handleSelectOnlyActive() {
  await store.setCanvasSelectionMode('active_only')
  void client.pushStateNow()
}

async function handleSelectAllCanvases() {
  await store.selectAllCanvases()
  void client.pushStateNow()
}

async function handleDisconnectAllCanvases() {
  await store.setCanvasSelectionMode('none')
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
        <div class="mt-1 text-base font-semibold">
          {{
            store.state.selectableCanvases.length > 0
              ? `已授权 ${authorizedCanvasCount} / ${store.state.selectableCanvases.length} 个`
              : `${store.state.canvases.length} 个已连接`
          }}
        </div>
        <div class="mt-1 text-xs opacity-75">
          {{
            store.state.selectableCanvases.find((c) => c.authorized)?.workflowName ||
            store.state.canvases[0]?.workflowName ||
            '打开 Kano 内嵌 WebUI 后自动连接'
          }}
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

    <!-- Multi-canvas selection & collaboration authorization -->
    <div class="rounded-lg border p-4 space-y-3">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div class="text-sm font-semibold">画布协同授权（多工作流联动）</div>
          <div class="text-xs opacity-75">{{ selectionModeSummary }}</div>
        </div>
        <div class="flex flex-wrap gap-1.5">
          <button
            type="button"
            class="rounded border px-2.5 py-1 text-xs"
            :class="store.state.canvasSelection.mode === 'active_only' ? 'border-sky-500 font-semibold' : 'opacity-75'"
            @click="handleSelectOnlyActive"
          >
            仅当前
          </button>
          <button
            type="button"
            class="rounded border px-2.5 py-1 text-xs"
            :disabled="store.state.selectableCanvases.length === 0"
            @click="handleSelectAllCanvases"
          >
            全选
          </button>
          <button
            type="button"
            class="rounded border border-amber-500/40 px-2.5 py-1 text-xs"
            :class="store.state.canvasSelection.mode === 'none' ? 'border-amber-500 font-semibold' : 'opacity-75'"
            @click="handleDisconnectAllCanvases"
          >
            全部断开
          </button>
        </div>
      </div>

      <div v-if="store.state.selectableCanvases.length === 0" class="rounded border border-dashed p-3 text-xs opacity-70">
        暂未检测到已打开的 ComfyUI 画布。请在 Kano 中启动 ComfyUI 并打开 WebUI（支持同时打开多个工作流标签或多个 ComfyUI 窗口）。
      </div>

      <div v-else class="divide-y rounded border">
        <label
          v-for="item in store.state.selectableCanvases"
          :key="item.targetId"
          class="flex cursor-pointer flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs hover:bg-black/5 dark:hover:bg-white/5"
        >
          <div class="flex items-center gap-2.5 min-w-0">
            <input
              type="checkbox"
              :checked="item.authorized"
              @change="handleToggleCanvas(item.targetId)"
            />
            <div class="min-w-0">
              <div class="flex flex-wrap items-center gap-1.5">
                <span class="font-medium truncate">{{ item.workflowName }}</span>
                <span class="rounded border px-1.5 py-0.5 text-[10px] opacity-75">
                  {{ item.isActiveTab ? '当前激活' : '后台标签' }}
                </span>
                <span v-if="typeof item.nodeCount === 'number'" class="text-[11px] opacity-70">
                  {{ item.nodeCount }} 节点
                </span>
                <span class="text-[11px] opacity-60">{{ formatOriginShort(item.comfyUrl) }}</span>
              </div>
              <div class="text-[10px] opacity-55 truncate">ID: {{ item.targetId }}</div>
            </div>
          </div>

          <span
            class="shrink-0 rounded-full border px-2 py-0.5 text-[11px] font-medium"
            :class="
              item.authorized
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                : 'border-slate-400/40 opacity-65'
            "
          >
            {{ item.authorized ? '已连接 AI' : '未授权' }}
          </span>
        </label>
      </div>
    </div>

    <!-- Offline daemon startup guide -->
    <div v-if="!store.state.bridgeConnected" class="rounded-lg border border-amber-500/40 p-4 space-y-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="text-sm font-semibold">启动本地桥接服务（需要 Node.js ≥ 22）</div>
        <div class="flex items-center gap-1.5">
          <button
            type="button"
            class="rounded border px-2 py-0.5 text-[11px]"
            :class="daemonMode === 'npx' ? 'border-sky-500 font-semibold' : 'opacity-75'"
            @click="daemonMode = 'npx'"
          >
            市场发布 (npx)
          </button>
          <button
            type="button"
            class="rounded border px-2 py-0.5 text-[11px]"
            :class="daemonMode === 'local' ? 'border-sky-500 font-semibold' : 'opacity-75'"
            @click="daemonMode = 'local'"
          >
            本地源码 (node)
          </button>
        </div>
      </div>
      <p class="text-xs opacity-80">
        如果你使用 stdio 型 Agent（Antigravity / DeepSeek dsh / WorkBuddy / Claude），直接前往「接入 Agent」复制配置后会自动拉起守护进程；
        若从 GitHub 源码本地运行或使用纯 HTTP 平台，请切换到「本地源码 (node)」并在终端运行一次启动命令（首次配对后自动写入 ~/.kano-agent-bridge/config.json）：
      </p>
      <div v-if="daemonMode === 'local'" class="flex items-center gap-2 text-xs">
        <span class="opacity-75">本地 CLI 路径：</span>
        <input
          :value="daemonLocalCliPath"
          type="text"
          class="flex-1 rounded border bg-transparent px-2 py-1 text-xs"
          @input="daemonLocalCliPath = ($event.target as HTMLInputElement).value"
        />
      </div>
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
