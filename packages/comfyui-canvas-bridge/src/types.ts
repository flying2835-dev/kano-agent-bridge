export interface LiteGraphWidget {
  name: string
  type?: string
  value: unknown
  options?: {
    values?: unknown[] | (() => unknown[])
    hidden?: boolean
    [key: string]: unknown
  }
  element?: HTMLElement | null
  callback?: (value: unknown, ...args: unknown[]) => unknown
}

export interface LiteGraphSlot {
  name: string
  type?: string | number
  link?: number | null
  links?: number[] | null
}

export type NodeId = number | string

export interface LiteGraphNode {
  id: NodeId
  type: string
  comfyClass?: string
  title?: string
  pos: [number, number]
  size: [number, number]
  mode?: number
  color?: string
  bgcolor?: string
  widgets: LiteGraphWidget[]
  inputs?: LiteGraphSlot[]
  outputs?: LiteGraphSlot[]
  subgraph?: LiteGraphGraph
  setDirtyCanvas?: (fg?: boolean, bg?: boolean) => void
  connect?: (slot: number, targetNode: LiteGraphNode, targetSlot: number) => unknown
  disconnectInput?: (slot: number) => boolean
  disconnectOutput?: (slot: number, targetNode?: LiteGraphNode) => boolean
}

export interface LiteGraphGroup {
  title?: string
  bounding: [number, number, number, number]
}

export interface LiteGraphLink {
  id: number
  origin_id: number
  origin_slot: number
  target_id: number
  target_slot: number
}

export interface LiteGraphGraph {
  _nodes: LiteGraphNode[]
  _groups?: LiteGraphGroup[]
  links?: Record<number, LiteGraphLink>
  beforeChange?: () => void
  afterChange?: () => void
  change?: () => void
  getNodeById?: (id: NodeId) => LiteGraphNode | null
  add?: (node: LiteGraphNode) => LiteGraphNode
  remove?: (node: LiteGraphNode) => void
  clear?: () => void
  serialize?: () => unknown
}

export interface ScreenshotResult {
  dataUrl: string
  width: number
  height: number
  mode: 'dom' | 'canvas-fallback'
}

export interface ViewportState {
  scale: number
  offset: [number, number]
}

export interface ComfyAppAdapter {
  getGraph(): LiteGraphGraph
  getWorkflowName(): string
  getLastError(): Record<string, unknown> | null
  createNode(classType: string): LiteGraphNode | null
  queuePrompt(batchCount?: number): Promise<{ promptId?: string; error?: unknown }>
  interrupt(): Promise<{ interrupted: boolean }>
  loadGraphData(data: unknown): Promise<void>
  listWorkflows(): Promise<string[]>
  openWorkflow(name: string): Promise<void>
  saveWorkflow(name?: string): Promise<{ saved: boolean; name?: string }>
  newWorkflow(): Promise<void>
  setViewport(opts: { action: 'fit' | 'center_node' | 'zoom'; node?: LiteGraphNode; scale?: number }): ViewportState
  getViewport(): ViewportState
  captureScreenshot(opts?: { node?: LiteGraphNode }): Promise<ScreenshotResult>
  listSubgraphs(): Array<{ nodeId: NodeId; title: string; type: string; innerNodeCount: number }>
  enterSubgraph(nodeId: NodeId): boolean
  exitSubgraph(): boolean
}
