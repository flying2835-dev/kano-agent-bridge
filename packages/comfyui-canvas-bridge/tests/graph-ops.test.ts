import { describe, expect, it, vi } from 'vitest'
import { BridgeError } from '@kano-agent-bridge/protocol'
import { createCanvasCommandDispatcher } from '../src/graph-ops.js'
import type { ComfyAppAdapter, LiteGraphNode } from '../src/types.js'

function createMockNode(overrides: Partial<LiteGraphNode> & { id: number; type: string; title: string }): LiteGraphNode {
  return {
    id: overrides.id,
    type: overrides.type,
    comfyClass: overrides.comfyClass ?? overrides.type,
    title: overrides.title,
    pos: overrides.pos ?? [100, 100],
    size: overrides.size ?? [240, 120],
    mode: overrides.mode ?? 0,
    color: overrides.color,
    bgcolor: overrides.bgcolor,
    widgets: overrides.widgets ?? [],
    inputs: overrides.inputs ?? [],
    outputs: overrides.outputs ?? [],
    setDirtyCanvas: vi.fn(),
    connect: vi.fn(),
    disconnectInput: vi.fn(),
    disconnectOutput: vi.fn()
  }
}

function createMockAdapter(nodes: LiteGraphNode[], groups: Array<{ title: string; bounding: [number, number, number, number] }> = []): {
  adapter: ComfyAppAdapter
  events: string[]
} {
  const events: string[] = []
  let activeNodes = [...nodes]
  let nextId = Math.max(0, ...nodes.map((n) => n.id)) + 1

  const graph = {
    _nodes: activeNodes,
    _groups: groups,
    links: {} as Record<number, { id: number; origin_id: number; origin_slot: number; target_id: number; target_slot: number }>,
    beforeChange: vi.fn(() => events.push('beforeChange')),
    afterChange: vi.fn(() => events.push('afterChange')),
    change: vi.fn(() => events.push('change')),
    getNodeById: (id: number) => activeNodes.find((n) => n.id === id) ?? null,
    add: vi.fn((node: LiteGraphNode) => {
      if (!node.id) node.id = nextId++
      activeNodes.push(node)
      return node
    }),
    remove: vi.fn((node: LiteGraphNode) => {
      activeNodes = activeNodes.filter((n) => n.id !== node.id)
      graph._nodes = activeNodes
    }),
    clear: vi.fn(() => {
      activeNodes = []
      graph._nodes = activeNodes
    }),
    serialize: vi.fn(() => ({ nodes: activeNodes.map((n) => ({ id: n.id, type: n.type })) }))
  }

  const adapter: ComfyAppAdapter = {
    getGraph: () => graph,
    getWorkflowName: () => 'Universal_Image_Lab_V8_7_Full',
    getLastError: () => null,
    createNode: (classType: string) =>
      createMockNode({ id: nextId++, type: classType, title: classType }),
    queuePrompt: vi.fn(async () => ({ promptId: 'p-123' })),
    interrupt: vi.fn(async () => ({ interrupted: true })),
    loadGraphData: vi.fn(async () => {}),
    listWorkflows: vi.fn(async () => ['Universal_Image_Lab_V8_7_Full.json', 'flux_basic.json']),
    openWorkflow: vi.fn(async () => {}),
    saveWorkflow: vi.fn(async () => ({ saved: true })),
    newWorkflow: vi.fn(async () => {}),
    setViewport: vi.fn(() => ({ scale: 0.7, offset: [0, 0] })),
    getViewport: () => ({ scale: 0.7, offset: [0, 0] }),
    captureScreenshot: vi.fn(async () => ({
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      width: 1280,
      height: 720,
      mode: 'dom' as const
    })),
    listSubgraphs: () => [],
    enterSubgraph: vi.fn(() => false),
    exitSubgraph: vi.fn(() => false)
  }

  return { adapter, events }
}

describe('ComfyUI canvas graph operations', () => {
  it('test_outline_paginates_150_node_graph', async () => {
    const nodes: LiteGraphNode[] = []
    for (let i = 1; i <= 150; i++) {
      nodes.push(
        createMockNode({
          id: i,
          type: i === 42 ? 'PrimitiveStringMultiline' : 'KSampler',
          title: i === 42 ? '③ 写画面内容或编辑指令' : `Node ${i}`,
          pos: [i * 10, 50],
          widgets: [{ name: 'text', type: 'customtext', value: i === 42 ? 'a traveler by the sea' : 'v' }]
        })
      )
    }
    const { adapter } = createMockAdapter(nodes, [
      { title: 'Prompt Group', bounding: [0, 0, 500, 300] }
    ])
    const dispatch = createCanvasCommandDispatcher(adapter)

    const result = (await dispatch('canvas_outline', {
      limit: 30,
      search: '写画面'
    })) as { totalNodes: number; matchedNodes: number; nodes: Array<{ id: number; title: string }> }

    expect(result.totalNodes).toBe(150)
    expect(result.matchedNodes).toBe(1)
    expect(result.nodes).toHaveLength(1)
    expect(result.nodes[0]?.id).toBe(42)

    const page = (await dispatch('canvas_outline', { limit: 25, offset: 0 })) as {
      totalNodes: number
      nodes: unknown[]
      hasMore: boolean
    }
    expect(page.totalNodes).toBe(150)
    expect(page.nodes).toHaveLength(25)
    expect(page.hasMore).toBe(true)
  })

  it('test_inspect_node_discovers_dom_widget_buttons', async () => {
    const domRoot = document.createElement('div')
    const b1 = document.createElement('button')
    b1.textContent = '创作'
    const b2 = document.createElement('button')
    b2.textContent = '参考图生成'
    domRoot.append(b1, b2)

    const uilNode = createMockNode({
      id: 7,
      type: 'UIL86Task',
      title: '② 这次想做什么？',
      widgets: [
        {
          name: 'choice',
          type: 'combo',
          value: '纯文生图',
          options: { values: ['纯文生图', '参考图生成', '整图重绘'] }
        },
        {
          name: 'task_nav',
          type: 'uil-85-nav',
          value: null,
          element: domRoot
        }
      ]
    })

    const { adapter } = createMockAdapter([uilNode])
    const dispatch = createCanvasCommandDispatcher(adapter)

    const res = (await dispatch('canvas_inspect_node', { node_ids: [7] })) as {
      nodes: Array<{
        id: number
        widgets: Array<{ name: string; value: unknown; options?: unknown[] }>
        domControls: Array<{ widgetName: string; label: string; index: number }>
      }>
    }

    expect(res.nodes).toHaveLength(1)
    expect(res.nodes[0]?.widgets[0]?.options).toEqual(['纯文生图', '参考图生成', '整图重绘'])
    expect(res.nodes[0]?.domControls.map((c) => c.label)).toEqual(['创作', '参考图生成'])
  })

  it('test_set_widgets_fires_transaction_and_callback', async () => {
    const events: string[] = []
    const callback = vi.fn((val: unknown) => {
      events.push(`callback:${String(val)}`)
    })
    const node = createMockNode({
      id: 10,
      type: 'PrimitiveStringMultiline',
      title: '③ 写画面内容或编辑指令',
      widgets: [{ name: 'text', type: 'customtext', value: 'old', callback }]
    })
    const { adapter, events: graphEvents } = createMockAdapter([node])
    node.setDirtyCanvas = vi.fn(() => {
      graphEvents.push('setDirtyCanvas')
    })
    const wrappedCb = vi.fn((val: unknown) => {
      graphEvents.push(`callback:${String(val)}`)
      callback(val)
    })
    node.widgets[0]!.callback = wrappedCb

    const dispatch = createCanvasCommandDispatcher(adapter)
    const result = (await dispatch('canvas_set_widgets', {
      updates: [{ node_id: 10, widget: 'text', value: 'cyberpunk lighthouse at dusk' }]
    })) as { updated: Array<{ nodeId: number; widget: string; value: unknown }> }

    expect(result.updated).toHaveLength(1)
    expect(node.widgets[0]?.value).toBe('cyberpunk lighthouse at dusk')
    expect(graphEvents).toEqual([
      'beforeChange',
      'callback:cyberpunk lighthouse at dusk',
      'afterChange',
      'change',
      'setDirtyCanvas'
    ])
    expect(events).toEqual(['callback:cyberpunk lighthouse at dusk'])
  })

  it('test_set_widgets_rejects_ambiguous_title', async () => {
    const n1 = createMockNode({
      id: 21,
      type: 'PrimitiveString',
      title: '字符串',
      widgets: [{ name: 'text', type: 'text', value: 'one' }]
    })
    const n2 = createMockNode({
      id: 22,
      type: 'PrimitiveString',
      title: '字符串',
      widgets: [{ name: 'text', type: 'text', value: 'two' }]
    })
    const { adapter } = createMockAdapter([n1, n2])
    const dispatch = createCanvasCommandDispatcher(adapter)

    let caught: unknown
    try {
      await dispatch('canvas_set_widgets', {
        updates: [{ title: '字符串', widget: 'text', value: 'hi' }]
      })
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(BridgeError)
    const be = caught as BridgeError
    expect(be.code).toBe('VALIDATION_ERROR')
    expect(be.details?.matchingNodeIds).toEqual([21, 22])
    expect(n1.widgets[0]?.value).toBe('one')
    expect(n2.widgets[0]?.value).toBe('two')
  })

  it('test_click_control_scoped_to_node_dom_only', async () => {
    const domRoot = document.createElement('div')
    const choiceWidget = { name: 'choice', type: 'combo', value: '纯文生图' }
    const btnRef = document.createElement('button')
    btnRef.textContent = '参考图生成'
    btnRef.onclick = () => {
      choiceWidget.value = '参考图生成'
    }
    domRoot.append(btnRef)

    const outsideBtn = document.createElement('button')
    outsideBtn.textContent = '外部按钮'
    document.body.append(outsideBtn)

    const node = createMockNode({
      id: 7,
      type: 'UIL86Task',
      title: '② 这次想做什么？',
      widgets: [choiceWidget, { name: 'task_nav', type: 'uil-85-nav', value: null, element: domRoot }]
    })

    const { adapter } = createMockAdapter([node])
    const dispatch = createCanvasCommandDispatcher(adapter)

    const res = (await dispatch('canvas_click_control', {
      node_id: 7,
      label: '参考图生成'
    })) as { clickedLabel: string; widgets: Array<{ name: string; value: unknown }> }

    expect(res.clickedLabel).toBe('参考图生成')
    expect(res.widgets.find((w) => w.name === 'choice')?.value).toBe('参考图生成')

    await expect(
      dispatch('canvas_click_control', { node_id: 7, label: '外部按钮' })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    outsideBtn.remove()
  })

  it('test_edit_nodes_single_undo_transaction_and_wire', async () => {
    const n1 = createMockNode({
      id: 1,
      type: 'CheckpointLoaderSimple',
      title: 'Load Checkpoint',
      outputs: [{ name: 'MODEL', type: 'MODEL' }]
    })
    const n2 = createMockNode({
      id: 2,
      type: 'KSampler',
      title: 'KSampler',
      inputs: [{ name: 'model', type: 'MODEL' }]
    })
    const { adapter, events } = createMockAdapter([n1, n2])
    const dispatch = createCanvasCommandDispatcher(adapter)

    await dispatch('canvas_edit_nodes', {
      operations: [
        { op: 'add', class_type: 'SaveImage', title: 'Save Out', pos: [400, 200] },
        { op: 'update', node_id: 2, mode: 'bypass', title: 'Sampler Main' }
      ]
    })

    expect(events.filter((e) => e === 'beforeChange')).toHaveLength(1)
    expect(events.filter((e) => e === 'afterChange')).toHaveLength(1)
    expect(n2.mode).toBe(4)
    expect(n2.title).toBe('Sampler Main')

    await dispatch('canvas_wire', {
      operations: [{ op: 'connect', from_node_id: 1, from_slot: 'MODEL', to_node_id: 2, to_slot: 'model' }]
    })
    expect(n1.connect).toHaveBeenCalledWith(0, n2, 0)
  })

  it('test_review_fix_10_11_nan_pagination_atomic_edit_wire_and_ambiguous_click', async () => {
    const domRoot = document.createElement('div')
    const b1 = document.createElement('button')
    b1.textContent = '应用预设'
    const b2 = document.createElement('button')
    b2.textContent = '应用预设'
    domRoot.append(b1, b2)

    const n1 = createMockNode({
      id: 1,
      type: 'UIL86Task',
      title: 'Panel',
      widgets: [{ name: 'nav', type: 'dom', value: null, element: domRoot }],
      outputs: [{ name: 'MODEL', type: 'MODEL' }]
    })
    const n2 = createMockNode({
      id: 2,
      type: 'KSampler',
      title: 'Sampler',
      inputs: [{ name: 'model', type: 'MODEL' }]
    })
    const { adapter } = createMockAdapter([n1, n2])
    const dispatch = createCanvasCommandDispatcher(adapter)

    // #10: NaN limit/offset must not yield empty slice
    const outline = (await dispatch('canvas_outline', { limit: 'abc', offset: 'xyz' })) as { nodes: unknown[] }
    expect(outline.nodes).toHaveLength(2)

    // #11a: canvas_edit_nodes validates all ops before mutating (2nd op invalid -> 1st op NOT applied)
    await expect(
      dispatch('canvas_edit_nodes', {
        operations: [
          { op: 'update', node_id: 2, title: 'MutatedBeforeFail' },
          { op: 'update', node_id: 999, title: 'Missing' }
        ]
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(n2.title).toBe('Sampler')

    // #11b: canvas_wire validates all ops before mutating
    await expect(
      dispatch('canvas_wire', {
        operations: [
          { op: 'connect', from_node_id: 1, from_slot: 'MODEL', to_node_id: 2, to_slot: 'model' },
          { op: 'connect', from_node_id: 1, from_slot: 'NOPE', to_node_id: 2, to_slot: 'model' }
        ]
      })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
    expect(n1.connect).not.toHaveBeenCalled()

    // #11c: canvas_click_control rejects ambiguous duplicate label without explicit index
    await expect(
      dispatch('canvas_click_control', { node_id: 1, label: '应用预设' })
    ).rejects.toMatchObject({ code: 'VALIDATION_ERROR' })
  })

  it('supports_comfyui_nodes2_string_node_ids', async () => {
    const strNode = createMockNode({
      id: '7' as unknown as number,
      type: 'UIL86Task',
      title: '② 这次想做什么？',
      widgets: [{ name: 'choice', type: 'combo', value: '纯文生图' }]
    })
    const { adapter } = createMockAdapter([strNode])
    const dispatch = createCanvasCommandDispatcher(adapter)

    const inspectedByStr = (await dispatch('canvas_inspect_node', { node_ids: ['7'] })) as {
      nodes: Array<{ id: string | number; title: string }>
    }
    expect(inspectedByStr.nodes).toHaveLength(1)
    expect(inspectedByStr.nodes[0]?.id).toBe('7')

    const inspectedByNum = (await dispatch('canvas_inspect_node', { node_ids: [7] })) as {
      nodes: Array<{ id: string | number }>
    }
    expect(inspectedByNum.nodes).toHaveLength(1)

    await dispatch('canvas_set_widgets', {
      updates: [{ node_id: '7', widget: 'choice', value: '参考图生成' }]
    })
    expect(strNode.widgets[0]?.value).toBe('参考图生成')
  })
})
