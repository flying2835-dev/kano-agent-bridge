import type { PluginApi } from '@syncshio/kano-plugin-sdk'
import {
  BridgeError,
  getToolPolicyCategory,
  isToolMutating,
  type CallerInfo,
  type PolicyCategory
} from '@kano-agent-bridge/protocol'
import type { BridgeStore } from '../state/bridge-store.js'

const CATEGORY_LABELS: Record<PolicyCategory, string> = {
  install_extension: '安装或切换 ComfyUI 节点扩展',
  download_model: '向 Kano 下载器推入模型下载任务',
  app_lifecycle: '停止/重启应用或修改启动参数覆盖',
  destructive_file: '删除文件或清空画布'
}

export interface PolicyEvalOptions {
  confirmTimeoutMs?: number
  customSummary?: string
  mutatingOverride?: boolean
  policyCategoryOverride?: PolicyCategory
}

function summarizeAction(tool: string, params: Record<string, unknown>, customSummary?: string): string {
  if (customSummary) return customSummary
  if (tool === 'kano_download_model') {
    return `下载模型: ${String(params.filename ?? params.url ?? '')}`
  }
  if (tool === 'kano_extensions') {
    return `${String(params.action ?? '')} 节点扩展: ${String(params.repo_url ?? params.extension_id ?? '')}`
  }
  if (tool === 'kano_control_app') {
    return `应用操作 (${String(params.action ?? '')}) -> ${String(params.app_id ?? 'ComfyUI')}`
  }
  if (tool === 'kano_launch_overrides') {
    return `修改 ComfyUI 启动覆盖参数 (${String(params.action ?? '')})`
  }
  if (tool === 'kano_gallery') {
    return `删除图库文件 (${Array.isArray(params.paths) ? params.paths.length : 0} 项)`
  }
  if (tool === 'canvas_workflow' && params.action === 'clear') {
    return '清空当前 ComfyUI 活画布中的所有节点'
  }
  return `${tool}`
}

export async function evaluateAndConfirmPolicy(
  api: PluginApi,
  store: BridgeStore,
  tool: string,
  params: Record<string, unknown>,
  caller: CallerInfo,
  options: PolicyEvalOptions = {}
): Promise<void> {
  const mutating = options.mutatingOverride ?? isToolMutating(tool, params)
  if (!mutating) return

  if (store.state.paused) {
    throw new BridgeError('BRIDGE_PAUSED', 'Agent 操控已在 Kano 顶栏暂停')
  }

  const category = options.policyCategoryOverride ?? getToolPolicyCategory(tool, params)
  if (!category) return

  const policyAction = store.state.policy[category] ?? 'confirm'
  if (policyAction === 'allow') {
    return
  }
  if (policyAction === 'deny') {
    throw new BridgeError(
      'USER_DENIED',
      `操作已被 Kano 安全策略禁止 (${CATEGORY_LABELS[category]})`,
      { category }
    )
  }

  const timeoutMs = options.confirmTimeoutMs ?? 60000
  const summary = summarizeAction(tool, params, options.customSummary)

  store.state.pendingApprovalCount += 1
  let approved = false
  try {
    approved = await Promise.race<boolean>([
      api.ui.confirm({
        title: `Agent 请求确认：${CATEGORY_LABELS[category]}`,
        message: `调用方：${caller.clientName} (${caller.transport})\n操作：${summary}\n\n确认允许本次执行吗？`,
        confirmText: '允许执行',
        cancelText: '拒绝',
        type: category === 'destructive_file' ? 'danger' : 'warning'
      }),
      new Promise<boolean>((resolve) => {
        setTimeout(() => resolve(false), timeoutMs)
      })
    ])
  } finally {
    store.state.pendingApprovalCount = Math.max(0, store.state.pendingApprovalCount - 1)
  }

  if (!approved) {
    throw new BridgeError('USER_DENIED', `用户拒绝或超时未确认操作：${summary}`, { category })
  }

  // Re-check pause & bridge connection state AFTER confirm() to eliminate TOCTOU window.
  if (store.state.paused) {
    throw new BridgeError('BRIDGE_PAUSED', '确认期间 Agent 操控已被暂停，已中止执行')
  }
  if (!store.state.bridgeConnected) {
    throw new BridgeError('KANO_DISCONNECTED', '确认期间桥接连接已断开，已中止执行')
  }
}
