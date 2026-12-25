import { describe, expect, it, vi } from 'vitest'
import {
  collectOpenWorkflowTabs,
  createSerialTaskQueue,
  resolveStableCanvasId,
  switchToWorkflowTab,
  type ComfyWorkflowTabHost
} from '../src/workflow-tabs.js'

describe('Task 2: ComfyUI open workflow tabs and per-window serialization', () => {
  it('collects_open_workflow_tabs_with_active_flag_and_node_counts', () => {
    const wf1 = {
      path: 'workflows/MainGen.json',
      filename: 'MainGen',
      graph: { _nodes: [{ id: 1 }, { id: 2 }] }
    }
    const wf2 = {
      path: 'workflows/Upscale.json',
      filename: 'Upscale',
      activeState: { nodes: [{ id: 10 }, { id: 11 }, { id: 12 }] }
    }
    const host: ComfyWorkflowTabHost = {
      graph: { _nodes: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }] },
      extensionManager: {
        workflow: {
          activeWorkflow: wf1,
          openWorkflows: [wf1, wf2],
          isActive: (wf) => wf === wf1
        }
      }
    }

    const res = collectOpenWorkflowTabs(host)
    expect(res.activeWorkflowPath).toBe('workflows/MainGen.json')
    expect(res.openWorkflows).toEqual([
      { path: 'workflows/MainGen.json', name: 'MainGen', isActive: true, nodeCount: 4 },
      { path: 'workflows/Upscale.json', name: 'Upscale', isActive: false, nodeCount: 3 }
    ])
  })

  it('switches_background_workflow_tab_via_command_or_openWorkflow_and_rejects_closed_tab', async () => {
    const wf1 = { path: 'workflows/MainGen.json', filename: 'MainGen' }
    const wf2 = { path: 'workflows/Upscale.json', filename: 'Upscale' }
    const tabs = [wf1, wf2]
    let currentIdx = 0

    const execute = vi.fn(async (cmd: string) => {
      if (cmd === 'Workspace.NextOpenedWorkflow') {
        currentIdx = (currentIdx + 1) % tabs.length
        wfStore.activeWorkflow = tabs[currentIdx]
      }
    })

    const wfStore = {
      activeWorkflow: wf1 as typeof wf1 | undefined,
      openWorkflows: tabs,
      isActive: (wf: unknown) => wf === wfStore.activeWorkflow,
      openWorkflow: vi.fn(async (wf: typeof wf1) => {
        wfStore.activeWorkflow = wf
      })
    }

    const host: ComfyWorkflowTabHost = {
      graph: { _nodes: [] },
      extensionManager: {
        workflow: wfStore,
        command: { execute }
      }
    }

    // Already active -> no switch needed
    await switchToWorkflowTab(host, 'workflows/MainGen.json')
    expect(execute).not.toHaveBeenCalled()

    // Switch to background tab -> uses ComfyUI Workspace.NextOpenedWorkflow cleanly
    await switchToWorkflowTab(host, 'workflows/Upscale.json')
    expect(execute).toHaveBeenCalledWith('Workspace.NextOpenedWorkflow')
    expect(wfStore.activeWorkflow?.path).toBe('workflows/Upscale.json')

    // Closed / unknown tab -> throws explicit error
    await expect(switchToWorkflowTab(host, 'workflows/Closed.json')).rejects.toThrow(/not open/i)
  })

  it('falls_back_to_workflow_openWorkflow_when_command_service_unavailable', async () => {
    const wf1 = { path: 'workflows/A.json', filename: 'A' }
    const wf2 = { path: 'workflows/B.json', filename: 'B', activeState: { nodes: [] } }
    const wfStore = {
      activeWorkflow: wf1,
      openWorkflows: [wf1, wf2],
      openWorkflow: vi.fn(async (wf: typeof wf1) => {
        wfStore.activeWorkflow = wf
      })
    }
    const host: ComfyWorkflowTabHost = {
      graph: { _nodes: [] },
      extensionManager: { workflow: wfStore }
    }

    await switchToWorkflowTab(host, 'workflows/B.json')
    expect(wfStore.openWorkflow).toHaveBeenCalledWith(wf2)
    expect(wfStore.activeWorkflow?.path).toBe('workflows/B.json')
  })

  it('serializes_parallel_commands_targeting_different_tabs_without_interleaving', async () => {
    const runSerial = createSerialTaskQueue()
    const events: string[] = []

    const p1 = runSerial(async () => {
      events.push('tabA:start')
      await new Promise((r) => setTimeout(r, 25))
      events.push('tabA:end')
      return 'A'
    })
    const p2 = runSerial(async () => {
      events.push('tabB:start')
      await new Promise((r) => setTimeout(r, 5))
      events.push('tabB:end')
      return 'B'
    })

    const results = await Promise.all([p1, p2])
    expect(results).toEqual(['A', 'B'])
    expect(events).toEqual(['tabA:start', 'tabA:end', 'tabB:start', 'tabB:end'])
  })

  it('persists_canvas_id_in_sessionStorage_across_reloads', () => {
    const store = new Map<string, string>()
    const fakeStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v)
      }
    }

    const first = resolveStableCanvasId(fakeStorage)
    const second = resolveStableCanvasId(fakeStorage)
    expect(first).toMatch(/^canvas-[a-z0-9]+$/)
    expect(second).toBe(first)
  })
})
