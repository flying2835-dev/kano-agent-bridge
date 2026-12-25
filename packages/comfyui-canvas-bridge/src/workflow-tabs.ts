import { BridgeError, type CanvasOpenWorkflowTab } from '@kano-agent-bridge/protocol'

export interface ComfyWorkflowTabLike {
  path?: string
  key?: string
  filename?: string
  graph?: { _nodes?: unknown[] }
  activeState?: { nodes?: unknown[] }
}

export interface ComfyWorkflowTabHost {
  graph?: { _nodes?: unknown[] }
  loadGraphData?: (data: unknown) => Promise<void>
  extensionManager?: {
    workflow?: {
      activeWorkflow?: ComfyWorkflowTabLike
      openWorkflows?: ComfyWorkflowTabLike[]
      isActive?: (wf: ComfyWorkflowTabLike) => boolean
      openWorkflow?: (wf: ComfyWorkflowTabLike) => Promise<unknown>
    }
    command?: {
      execute?: (commandId: string) => Promise<unknown> | unknown
    }
  }
}

export interface StorageLike {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const CANVAS_ID_STORAGE_KEY = 'kano_agent_canvas_id'

export function resolveStableCanvasId(storage?: StorageLike | null): string {
  try {
    const existing = storage?.getItem(CANVAS_ID_STORAGE_KEY)
    if (existing && /^canvas-[a-z0-9]+$/i.test(existing)) {
      return existing
    }
  } catch {
    // Ignore restricted storage access
  }

  const generated = `canvas-${Math.random().toString(36).slice(2, 10)}`
  try {
    storage?.setItem(CANVAS_ID_STORAGE_KEY, generated)
  } catch {
    // Ignore restricted storage access
  }
  return generated
}

function workflowKey(wf: ComfyWorkflowTabLike | undefined, fallbackIndex = 0): string {
  if (!wf) return ''
  return wf.path || wf.key || wf.filename || `workflow-${fallbackIndex}`
}

function matchesWorkflowPath(wf: ComfyWorkflowTabLike | undefined, targetPath: string): boolean {
  if (!wf) return false
  return wf.path === targetPath || wf.key === targetPath || wf.filename === targetPath
}

export function collectOpenWorkflowTabs(host: ComfyWorkflowTabHost): {
  openWorkflows: CanvasOpenWorkflowTab[]
  activeWorkflowPath?: string
} {
  const wfStore = host.extensionManager?.workflow
  const openList = Array.isArray(wfStore?.openWorkflows) ? wfStore.openWorkflows : []
  if (openList.length === 0) {
    const active = wfStore?.activeWorkflow
    const activePath = workflowKey(active)
    if (!activePath) return { openWorkflows: [] }
    const activeNodes = host.graph?._nodes
    return {
      activeWorkflowPath: activePath,
      openWorkflows: [
        {
          path: activePath,
          name: active?.filename || activePath,
          isActive: true,
          ...(Array.isArray(activeNodes) ? { nodeCount: activeNodes.length } : {})
        }
      ]
    }
  }

  let activeWorkflowPath: string | undefined
  const openWorkflows: CanvasOpenWorkflowTab[] = openList.map((wf, idx) => {
    const key = workflowKey(wf, idx)
    const isActive =
      typeof wfStore?.isActive === 'function'
        ? Boolean(wfStore.isActive(wf))
        : wf === wfStore?.activeWorkflow
    if (isActive) activeWorkflowPath = key

    const rawNodes = isActive
      ? host.graph?._nodes ?? wf.graph?._nodes ?? wf.activeState?.nodes
      : wf.graph?._nodes ?? wf.activeState?.nodes

    return {
      path: key,
      name: wf.filename || wf.path || `Workflow ${idx + 1}`,
      isActive,
      ...(Array.isArray(rawNodes) ? { nodeCount: rawNodes.length } : {})
    }
  })

  if (!activeWorkflowPath && wfStore?.activeWorkflow) {
    activeWorkflowPath = workflowKey(wfStore.activeWorkflow)
  }

  return { openWorkflows, activeWorkflowPath }
}

export async function switchToWorkflowTab(host: ComfyWorkflowTabHost, targetPath: string): Promise<void> {
  const wfStore = host.extensionManager?.workflow
  if (!wfStore) {
    throw new BridgeError('EXECUTION_ERROR', 'ComfyUI workflow manager is unavailable for tab switching')
  }

  if (matchesWorkflowPath(wfStore.activeWorkflow, targetPath)) {
    return
  }

  const openList = Array.isArray(wfStore.openWorkflows) ? wfStore.openWorkflows : []
  const targetWf = openList.find((wf) => matchesWorkflowPath(wf, targetPath))
  if (!targetWf) {
    throw new BridgeError(
      'VALIDATION_ERROR',
      `Workflow tab "${targetPath}" is not open in this ComfyUI window`
    )
  }

  // Preferred path: ComfyUI's built-in Workspace.NextOpenedWorkflow command runs full workflowService switching
  // (preserving changeTracker, undo history, graph state, and previews cleanly).
  const execute = host.extensionManager?.command?.execute
  if (typeof execute === 'function' && openList.length > 1) {
    const maxSteps = openList.length
    for (let step = 0; step < maxSteps; step += 1) {
      await execute('Workspace.NextOpenedWorkflow')
      if (
        (typeof wfStore.isActive === 'function' && wfStore.isActive(targetWf)) ||
        matchesWorkflowPath(wfStore.activeWorkflow, targetPath)
      ) {
        return
      }
    }
  }

  // Fallback: direct workflowStore.openWorkflow
  if (typeof wfStore.openWorkflow === 'function') {
    await wfStore.openWorkflow(targetWf)
    if (
      (typeof wfStore.isActive === 'function' && wfStore.isActive(targetWf)) ||
      matchesWorkflowPath(wfStore.activeWorkflow, targetPath)
    ) {
      return
    }
  }

  throw new BridgeError(
    'EXECUTION_ERROR',
    `Failed to activate ComfyUI workflow tab "${targetPath}"`
  )
}

export function createSerialTaskQueue(): <T>(task: () => Promise<T>) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve()
  return <T>(task: () => Promise<T>): Promise<T> => {
    const next = tail.then(task, task)
    tail = next.then(
      () => undefined,
      () => undefined
    )
    return next
  }
}
