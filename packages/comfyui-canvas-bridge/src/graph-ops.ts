import { BridgeError } from '@kano-agent-bridge/protocol'
import type {
  ComfyAppAdapter,
  LiteGraphGroup,
  LiteGraphNode,
  LiteGraphWidget,
  NodeId
} from './types.js'

const MODE_TO_NAME: Record<number, 'active' | 'mute' | 'bypass'> = {
  0: 'active',
  2: 'mute',
  4: 'bypass'
}

const NAME_TO_MODE: Record<string, number> = {
  active: 0,
  mute: 2,
  bypass: 4
}

function clampInt(raw: unknown, fallback: number, min: number, max: number): number {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

function getNodes(adapter: ComfyAppAdapter): LiteGraphNode[] {
  return adapter.getGraph()._nodes ?? []
}

function isValidNodeId(val: unknown): val is NodeId {
  return (typeof val === 'number' && Number.isFinite(val)) || (typeof val === 'string' && val.trim().length > 0)
}

function getNodeById(adapter: ComfyAppAdapter, id: NodeId): LiteGraphNode | null {
  const graph = adapter.getGraph()
  if (typeof graph.getNodeById === 'function') {
    const direct = graph.getNodeById(id)
    if (direct) return direct
    if (typeof id === 'string' && /^\d+$/.test(id)) {
      const asNum = graph.getNodeById(Number(id))
      if (asNum) return asNum
    } else if (typeof id === 'number') {
      const asStr = graph.getNodeById(String(id))
      if (asStr) return asStr
    }
  }
  const wanted = String(id)
  return getNodes(adapter).find((n) => String(n.id) === wanted) ?? null
}

function nodeModeName(mode?: number): 'active' | 'mute' | 'bypass' {
  return MODE_TO_NAME[mode ?? 0] ?? 'active'
}

function isNodeInGroup(node: LiteGraphNode, group: LiteGraphGroup): boolean {
  const [gx, gy, gw, gh] = group.bounding
  const [nx, ny] = node.pos
  return nx >= gx && nx <= gx + gw && ny >= gy && ny <= gy + gh
}

function readWidgetOptions(widget: LiteGraphWidget): unknown[] | undefined {
  const raw = widget.options?.values
  if (typeof raw === 'function') {
    try {
      const val = raw()
      return Array.isArray(val) ? val.slice(0, 100) : undefined
    } catch {
      return undefined
    }
  }
  return Array.isArray(raw) ? raw.slice(0, 100) : undefined
}

function extractDomControls(node: LiteGraphNode): Array<{
  widgetName: string
  label: string
  index: number
  tag: string
  disabled: boolean
  element: HTMLElement
}> {
  const controls: Array<{
    widgetName: string
    label: string
    index: number
    tag: string
    disabled: boolean
    element: HTMLElement
  }> = []

  for (const w of node.widgets ?? []) {
    if (!w.element || typeof w.element.querySelectorAll !== 'function') continue
    const elements = Array.from(
      w.element.querySelectorAll('button, [role="button"], [role="tab"], input[type="button"]')
    ) as HTMLElement[]
    elements.forEach((el, idx) => {
      const label = (el.textContent || el.getAttribute('aria-label') || (el as HTMLInputElement).value || '').trim()
      if (!label) return
      controls.push({
        widgetName: w.name,
        label,
        index: idx,
        tag: el.tagName.toLowerCase(),
        disabled: Boolean((el as HTMLButtonElement).disabled || el.getAttribute('aria-disabled') === 'true'),
        element: el
      })
    })
  }
  return controls
}

function summarizeWidgetValue(val: unknown): unknown {
  if (typeof val === 'string' && val.length > 160) {
    return `${val.slice(0, 160)}...(${val.length} chars)`
  }
  return val
}

function inspectSingleNode(node: LiteGraphNode) {
  const widgets = (node.widgets ?? []).map((w) => ({
    name: w.name,
    type: w.type ?? 'unknown',
    value: w.value,
    hidden: Boolean(w.options?.hidden),
    ...(readWidgetOptions(w) ? { options: readWidgetOptions(w) } : {})
  }))

  const domControls = extractDomControls(node).map(({ element: _el, ...rest }) => rest)

  return {
    id: node.id,
    title: node.title ?? node.type,
    type: node.comfyClass ?? node.type,
    pos: node.pos,
    size: node.size,
    mode: nodeModeName(node.mode),
    widgets,
    domControls,
    inputs: (node.inputs ?? []).map((inp, idx) => ({
      index: idx,
      name: inp.name,
      type: inp.type,
      link: inp.link ?? null
    })),
    outputs: (node.outputs ?? []).map((out, idx) => ({
      index: idx,
      name: out.name,
      type: out.type,
      links: out.links ?? []
    }))
  }
}

function resolveUniqueNode(
  adapter: ComfyAppAdapter,
  selector: { node_id?: unknown; title?: unknown }
): LiteGraphNode {
  if (isValidNodeId(selector.node_id)) {
    const found = getNodeById(adapter, selector.node_id)
    if (!found) {
      throw new BridgeError('VALIDATION_ERROR', `Node ID ${selector.node_id} not found on active canvas`, {
        nodeId: selector.node_id
      })
    }
    return found
  }

  if (typeof selector.title === 'string' && selector.title.trim()) {
    const target = selector.title.trim()
    const nodes = getNodes(adapter)
    const exact = nodes.filter((n) => (n.title ?? n.type) === target)
    const matches =
      exact.length > 0
        ? exact
        : nodes.filter((n) => (n.title ?? n.type).toLowerCase().includes(target.toLowerCase()))

    if (matches.length === 0) {
      throw new BridgeError('VALIDATION_ERROR', `No node found matching title "${target}"`, {
        title: target
      })
    }
    if (matches.length > 1) {
      throw new BridgeError(
        'VALIDATION_ERROR',
        `Ambiguous node title "${target}" matches ${matches.length} nodes; specify node_id explicitly`,
        {
          title: target,
          matchingNodeIds: matches.map((m) => m.id),
          matches: matches.map((m) => ({ id: m.id, title: m.title ?? m.type, type: m.type }))
        }
      )
    }
    return matches[0]!
  }

  throw new BridgeError('VALIDATION_ERROR', 'Either node_id or title must be specified')
}

function resolveSlotIndex(
  slots: Array<{ name: string }> | undefined,
  slot: string | number,
  direction: 'input' | 'output'
): number {
  const list = slots ?? []
  if (typeof slot === 'number') {
    if (slot < 0 || slot >= list.length) {
      throw new BridgeError('VALIDATION_ERROR', `${direction} slot index ${slot} out of range (0..${list.length - 1})`)
    }
    return slot
  }
  const idx = list.findIndex((s) => s.name === slot || s.name.toLowerCase() === slot.toLowerCase())
  if (idx === -1) {
    throw new BridgeError('VALIDATION_ERROR', `${direction} slot "${slot}" not found`, {
      availableSlots: list.map((s, i) => ({ index: i, name: s.name }))
    })
  }
  return idx
}

export function createCanvasCommandDispatcher(adapter: ComfyAppAdapter) {
  return async function dispatchCanvasCommand(
    tool: string,
    params: Record<string, unknown> = {}
  ): Promise<unknown> {
    const graph = adapter.getGraph()
    const nodes = getNodes(adapter)
    const groups = graph._groups ?? []

    switch (tool) {
      case 'canvas_status': {
        return {
          workflowName: adapter.getWorkflowName(),
          nodeCount: nodes.length,
          groupCount: groups.length,
          viewport: adapter.getViewport(),
          lastError: adapter.getLastError()
        }
      }

      case 'canvas_outline': {
        const search = typeof params.search === 'string' ? params.search.trim().toLowerCase() : ''
        const groupFilter = typeof params.group === 'string' ? params.group.trim().toLowerCase() : ''
        const typeFilter = typeof params.node_type === 'string' ? params.node_type.trim().toLowerCase() : ''
        const interactiveOnly = Boolean(params.interactive_only)
        const limit = clampInt(params.limit, 40, 1, 100)
        const offset = clampInt(params.offset, 0, 0, 100000)

        const matchedGroups = groupFilter
          ? groups.filter((g) => (g.title ?? '').toLowerCase().includes(groupFilter))
          : []

        const filtered = nodes.filter((node) => {
          if (groupFilter && !matchedGroups.some((g) => isNodeInGroup(node, g))) {
            return false
          }
          const title = (node.title ?? node.type).toLowerCase()
          const type = (node.comfyClass ?? node.type).toLowerCase()
          if (typeFilter && !type.includes(typeFilter)) {
            return false
          }
          if (interactiveOnly && (node.widgets ?? []).length === 0) {
            return false
          }
          if (search) {
            const widgetMatch = (node.widgets ?? []).some(
              (w) =>
                w.name.toLowerCase().includes(search) ||
                (typeof w.value === 'string' && w.value.toLowerCase().includes(search))
            )
            if (!title.includes(search) && !type.includes(search) && !widgetMatch) {
              return false
            }
          }
          return true
        })

        const slice = filtered.slice(offset, offset + limit).map((node) => ({
          id: node.id,
          title: node.title ?? node.type,
          type: node.comfyClass ?? node.type,
          mode: nodeModeName(node.mode),
          widgetSummary: (node.widgets ?? []).slice(0, 6).map((w) => ({
            name: w.name,
            value: summarizeWidgetValue(w.value)
          })),
          hasDomControls: extractDomControls(node).length > 0
        }))

        return {
          workflowName: adapter.getWorkflowName(),
          totalNodes: nodes.length,
          matchedNodes: filtered.length,
          offset,
          limit,
          hasMore: offset + slice.length < filtered.length,
          groups: groups.map((g) => g.title ?? 'Untitled Group'),
          nodes: slice
        }
      }

      case 'canvas_inspect_node': {
        const selected: LiteGraphNode[] = []
        if (Array.isArray(params.node_ids) && params.node_ids.length > 0) {
          for (const rawId of params.node_ids.slice(0, 10)) {
            if (isValidNodeId(rawId)) {
              const found = getNodeById(adapter, rawId)
              if (found) selected.push(found)
            }
          }
        } else if (typeof params.title_query === 'string' && params.title_query.trim()) {
          const q = params.title_query.trim().toLowerCase()
          for (const node of nodes) {
            if ((node.title ?? node.type).toLowerCase().includes(q)) {
              selected.push(node)
              if (selected.length >= 10) break
            }
          }
        } else {
          throw new BridgeError('VALIDATION_ERROR', 'Provide node_ids or title_query to inspect nodes')
        }

        return {
          workflowName: adapter.getWorkflowName(),
          nodes: selected.map(inspectSingleNode)
        }
      }

      case 'canvas_set_widgets': {
        if (!Array.isArray(params.updates) || params.updates.length === 0) {
          throw new BridgeError('VALIDATION_ERROR', 'updates must be a non-empty array')
        }

        // Validate every target node & widget before mutating anything (atomic pre-check).
        const resolved = params.updates.map((raw) => {
          const item = raw as { node_id?: unknown; title?: unknown; widget?: unknown; value?: unknown }
          const node = resolveUniqueNode(adapter, item)
          const widgetName = typeof item.widget === 'string' ? item.widget : ''
          const widget = (node.widgets ?? []).find((w) => w.name === widgetName)
          if (!widget) {
            throw new BridgeError(
              'VALIDATION_ERROR',
              `Widget "${widgetName}" not found on node ${node.id} (${node.title ?? node.type})`,
              { nodeId: node.id, availableWidgets: (node.widgets ?? []).map((w) => w.name) }
            )
          }
          return { node, widget, value: item.value }
        })

        const touchedNodes = new Set<LiteGraphNode>()
        const updated: Array<{ nodeId: NodeId; title: string; widget: string; value: unknown }> = []

        graph.beforeChange?.()
        try {
          for (const { node, widget, value } of resolved) {
            widget.value = value
            widget.callback?.(value)
            touchedNodes.add(node)
            updated.push({
              nodeId: node.id,
              title: node.title ?? node.type,
              widget: widget.name,
              value: widget.value
            })
          }
        } finally {
          graph.afterChange?.()
          graph.change?.()
          for (const node of touchedNodes) {
            node.setDirtyCanvas?.(true, true)
          }
        }

        return { updated }
      }

      case 'canvas_click_control': {
        const node = resolveUniqueNode(adapter, params)
        const controls = extractDomControls(node)
        if (controls.length === 0) {
          throw new BridgeError(
            'VALIDATION_ERROR',
            `Node ${node.id} (${node.title ?? node.type}) has no custom DOM widget controls`
          )
        }

        const labelQuery = typeof params.label === 'string' ? params.label.trim() : ''
        const explicitIndex = typeof params.index === 'number' ? params.index : undefined

        let matches = controls
        if (labelQuery) {
          const exact = controls.filter((c) => c.label === labelQuery)
          matches =
            exact.length > 0
              ? exact
              : controls.filter((c) => c.label.toLowerCase().includes(labelQuery.toLowerCase()))
        }

        if (!labelQuery && explicitIndex === undefined) {
          throw new BridgeError('VALIDATION_ERROR', 'Specify label or index to click a DOM control', {
            availableControls: controls.map(({ element: _el, ...rest }) => rest)
          })
        }
        if (labelQuery && explicitIndex === undefined && matches.length > 1) {
          throw new BridgeError(
            'VALIDATION_ERROR',
            `Ambiguous control label "${labelQuery}" matches ${matches.length} controls inside node ${node.id}; specify index explicitly`,
            {
              label: labelQuery,
              matchingControls: matches.map((m, idx) => ({
                matchIndex: idx,
                widgetName: m.widgetName,
                label: m.label,
                domIndex: m.index
              }))
            }
          )
        }
        const target = explicitIndex !== undefined ? matches[explicitIndex] : matches[0]
        if (!target) {
          throw new BridgeError(
            'VALIDATION_ERROR',
            `Control "${labelQuery || String(explicitIndex)}" not found inside node ${node.id}`,
            { availableControls: controls.map(({ element: _el, ...rest }) => rest) }
          )
        }
        if (target.disabled) {
          throw new BridgeError('VALIDATION_ERROR', `Control "${target.label}" is currently disabled`)
        }

        target.element.click()
        node.setDirtyCanvas?.(true, true)

        return {
          nodeId: node.id,
          clickedLabel: target.label,
          widgetName: target.widgetName,
          widgets: (node.widgets ?? []).map((w) => ({ name: w.name, value: w.value }))
        }
      }

      case 'canvas_edit_nodes': {
        if (!Array.isArray(params.operations) || params.operations.length === 0) {
          throw new BridgeError('VALIDATION_ERROR', 'operations must be a non-empty array')
        }

        // Atomic pre-validation before mutating graph
        type PreparedEditOp =
          | { kind: 'add'; classType: string; created: LiteGraphNode; op: Record<string, unknown> }
          | { kind: 'remove'; node: LiteGraphNode }
          | { kind: 'update'; node: LiteGraphNode; op: Record<string, unknown> }

        const prepared: PreparedEditOp[] = params.operations.map((rawOp) => {
          const op = rawOp as Record<string, unknown>
          if (op.op === 'add') {
            const classType = typeof op.class_type === 'string' ? op.class_type : ''
            if (!classType) throw new BridgeError('VALIDATION_ERROR', 'add operation requires class_type')
            const created = adapter.createNode(classType)
            if (!created) {
              throw new BridgeError('VALIDATION_ERROR', `Unknown ComfyUI node class "${classType}"`)
            }
            return { kind: 'add', classType, created, op }
          }
          if (op.op === 'remove') {
            return { kind: 'remove', node: resolveUniqueNode(adapter, op) }
          }
          if (op.op === 'update') {
            return { kind: 'update', node: resolveUniqueNode(adapter, op), op }
          }
          throw new BridgeError('VALIDATION_ERROR', `Unsupported edit op: ${String(op.op)}`)
        })

        const results: Array<Record<string, unknown>> = []
        graph.beforeChange?.()
        try {
          for (const item of prepared) {
            if (item.kind === 'add') {
              const { created, op, classType } = item
              if (typeof op.title === 'string') created.title = op.title
              if (Array.isArray(op.pos) && op.pos.length === 2) created.pos = [Number(op.pos[0]), Number(op.pos[1])]
              if (Array.isArray(op.size) && op.size.length === 2) created.size = [Number(op.size[0]), Number(op.size[1])]
              if (typeof op.color === 'string') created.color = op.color
              if (typeof op.bgcolor === 'string') created.bgcolor = op.bgcolor
              if (typeof op.mode === 'string' && op.mode in NAME_TO_MODE) created.mode = NAME_TO_MODE[op.mode]
              graph.add?.(created)
              results.push({ op: 'add', nodeId: created.id, classType, title: created.title })
            } else if (item.kind === 'remove') {
              graph.remove?.(item.node)
              results.push({ op: 'remove', nodeId: item.node.id })
            } else {
              const { node, op } = item
              if (typeof op.title === 'string') node.title = op.title
              if (Array.isArray(op.pos) && op.pos.length === 2) node.pos = [Number(op.pos[0]), Number(op.pos[1])]
              if (Array.isArray(op.size) && op.size.length === 2) node.size = [Number(op.size[0]), Number(op.size[1])]
              if (typeof op.color === 'string') node.color = op.color
              if (typeof op.bgcolor === 'string') node.bgcolor = op.bgcolor
              if (typeof op.mode === 'string' && op.mode in NAME_TO_MODE) node.mode = NAME_TO_MODE[op.mode]
              node.setDirtyCanvas?.(true, true)
              results.push({ op: 'update', nodeId: node.id, title: node.title, mode: nodeModeName(node.mode) })
            }
          }
        } finally {
          graph.afterChange?.()
          graph.change?.()
        }

        return { results }
      }

      case 'canvas_wire': {
        if (!Array.isArray(params.operations) || params.operations.length === 0) {
          throw new BridgeError('VALIDATION_ERROR', 'operations must be a non-empty array')
        }

        // Atomic pre-validation before mutating any wire
        type PreparedWireOp =
          | { kind: 'connect'; fromNode: LiteGraphNode; fromIdx: number; toNode: LiteGraphNode; toIdx: number }
          | { kind: 'disconnect'; toNode: LiteGraphNode; toIdx: number }

        const prepared: PreparedWireOp[] = params.operations.map((rawOp) => {
          const op = rawOp as {
            op: string
            from_node_id?: number
            from_slot?: string | number
            to_node_id: number
            to_slot: string | number
          }
          const toNode = resolveUniqueNode(adapter, { node_id: op.to_node_id })
          const toIdx = resolveSlotIndex(toNode.inputs, op.to_slot, 'input')
          if (op.op === 'connect') {
            const fromNode = resolveUniqueNode(adapter, { node_id: op.from_node_id })
            if (op.from_slot === undefined) {
              throw new BridgeError('VALIDATION_ERROR', 'connect requires from_slot')
            }
            const fromIdx = resolveSlotIndex(fromNode.outputs, op.from_slot, 'output')
            return { kind: 'connect', fromNode, fromIdx, toNode, toIdx }
          }
          if (op.op === 'disconnect') {
            return { kind: 'disconnect', toNode, toIdx }
          }
          throw new BridgeError('VALIDATION_ERROR', `Unsupported wire op: ${String(op.op)}`)
        })

        const results: Array<Record<string, unknown>> = []
        graph.beforeChange?.()
        try {
          for (const item of prepared) {
            if (item.kind === 'connect') {
              item.fromNode.connect?.(item.fromIdx, item.toNode, item.toIdx)
              results.push({
                op: 'connect',
                fromNodeId: item.fromNode.id,
                fromIdx: item.fromIdx,
                toNodeId: item.toNode.id,
                toIdx: item.toIdx
              })
            } else {
              item.toNode.disconnectInput?.(item.toIdx)
              results.push({ op: 'disconnect', toNodeId: item.toNode.id, toIdx: item.toIdx })
            }
          }
        } finally {
          graph.afterChange?.()
          graph.change?.()
        }
        return { results }
      }

      case 'canvas_subgraph': {
        const action = String(params.action ?? '')
        if (action === 'list') {
          return { subgraphs: adapter.listSubgraphs() }
        }
        if (action === 'inspect') {
          const node = resolveUniqueNode(adapter, params)
          if (!node.subgraph) {
            throw new BridgeError('VALIDATION_ERROR', `Node ${node.id} is not a subgraph node`)
          }
          const inner = node.subgraph._nodes ?? []
          return {
            nodeId: node.id,
            title: node.title ?? node.type,
            innerNodeCount: inner.length,
            nodes: inner.slice(0, 60).map((n) => ({
              id: n.id,
              title: n.title ?? n.type,
              type: n.comfyClass ?? n.type,
              mode: nodeModeName(n.mode)
            }))
          }
        }
        if (action === 'enter') {
          if (!isValidNodeId(params.node_id)) {
            throw new BridgeError('VALIDATION_ERROR', 'enter requires node_id')
          }
          const ok = adapter.enterSubgraph(params.node_id)
          if (!ok) throw new BridgeError('VALIDATION_ERROR', `Unable to enter subgraph node ${params.node_id}`)
          return { entered: true, nodeId: params.node_id }
        }
        if (action === 'exit') {
          return { exited: adapter.exitSubgraph() }
        }
        throw new BridgeError('VALIDATION_ERROR', `Unsupported subgraph action: ${action}`)
      }

      case 'canvas_workflow': {
        const action = String(params.action ?? '')
        if (action === 'list') {
          return { workflows: await adapter.listWorkflows() }
        }
        if (action === 'open') {
          const name = typeof params.name === 'string' ? params.name : ''
          if (!name) throw new BridgeError('VALIDATION_ERROR', 'open requires workflow name')
          await adapter.openWorkflow(name)
          return { opened: name, workflowName: adapter.getWorkflowName() }
        }
        if (action === 'load_json') {
          if (!params.workflow_json || typeof params.workflow_json !== 'object') {
            throw new BridgeError('VALIDATION_ERROR', 'load_json requires workflow_json object')
          }
          await adapter.loadGraphData(params.workflow_json)
          return { loaded: true, nodeCount: getNodes(adapter).length }
        }
        if (action === 'save') {
          return await adapter.saveWorkflow(typeof params.name === 'string' ? params.name : undefined)
        }
        if (action === 'new') {
          await adapter.newWorkflow()
          return { created: true }
        }
        if (action === 'clear') {
          graph.beforeChange?.()
          try {
            graph.clear?.()
          } finally {
            graph.afterChange?.()
            graph.change?.()
          }
          return { cleared: true }
        }
        throw new BridgeError('VALIDATION_ERROR', `Unsupported workflow action: ${action}`)
      }

      case 'canvas_run': {
        const batchCount = typeof params.batch_count === 'number' ? params.batch_count : 1
        return await adapter.queuePrompt(batchCount)
      }

      case 'canvas_interrupt': {
        return await adapter.interrupt()
      }

      case 'canvas_viewport': {
        const action = String(params.action ?? '') as 'fit' | 'center_node' | 'zoom'
        const node = isValidNodeId(params.node_id) ? resolveUniqueNode(adapter, { node_id: params.node_id }) : undefined
        const scale = typeof params.scale === 'number' ? params.scale : undefined
        return adapter.setViewport({ action, node, scale })
      }

      case 'canvas_screenshot': {
        const node = isValidNodeId(params.node_id) ? resolveUniqueNode(adapter, { node_id: params.node_id }) : undefined
        return await adapter.captureScreenshot({ node })
      }

      default:
        throw new BridgeError('TOOL_NOT_FOUND', `Unknown canvas command: ${tool}`)
    }
  }
}
