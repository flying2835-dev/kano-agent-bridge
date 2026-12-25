# Multi-Canvas Selection & User Documentation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans (Native mode, user-approved) to implement this plan task-by-task with strict TDD. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Enable users to view and multi-select open ComfyUI canvases (both workflow tabs and windows) for AI collaboration in the Kano plugin UI, add comprehensive user documentation, and ship all changes to GitHub.

**Architecture:** Extend `@kano-agent-bridge/protocol` with `CanvasOpenWorkflowTab`, `CanvasSelectionPolicy`, `SelectableCanvasInfo`, and deterministic target-ID helpers; update `kano-agent-canvas` to report open workflow tabs, preserve tab `canvasId` across reloads via `sessionStorage`, and serialize/switch tabs cleanly; enforce strict canvas authorization filtering in `CanvasHub` + `ToolRouter`; add the interactive multi-canvas selector panel to `packages/kano-plugin`; write full documentation in `README.md` and `docs/USER_GUIDE.md`; verify, deploy locally, merge to `main`, and push to GitHub.

**Tech Stack:** TypeScript 5, Vitest, Vue 3, Vite, `@syncshio/kano-plugin-sdk`, `@modelcontextprotocol/sdk`.

**Spec:** `docs/superpowers/specs/2026-12-25-multi-canvas-selection-and-docs-design.md`

## Global Constraints

- `packages/kano-plugin/package.json`: zero `dependencies`, only `peerDependencies: { "vue": "^3.4.0" }`, zero `api.rpc`, must pass `npx.cmd kano-plugin check --dist` and `npx.cmd kano-plugin pack`.
- Kano plugin Vue components must use `:checked`/`:value` + `@change`/`@input` (no `v-model`).
- Unauthorized canvases must NEVER appear in AI-facing status/error payloads and must be rejected with `BridgeError('PERMISSION_DENIED', ...)`.
- All 48 existing tests plus all new tests must pass (`npm.cmd test`, `npm.cmd run typecheck`, `npm.cmd run build`).
- Windows PowerShell 5.1 commands (`npm.cmd` / `npx.cmd`).

## Review Focus

1. **Closing all selected canvases while in `custom` mode:** Must prune stale IDs and revert to `active_only` when no selected targets remain open, whereas explicit `none` mode must stay `none` even as canvases open/close.
2. **Unauthorized canvas isolation (no info leak):** When AI passes an unauthorized `canvas_id`, bridge rejects with `PERMISSION_DENIED` and returns only authorized canvases in error details (never leaking unauthorized tab names/paths).
3. **Parallel AI calls to two different tabs in the SAME ComfyUI window:** Must execute sequentially via per-window execution queue in `entry.ts` so tab switching never clobbers an in-flight edit on another tab.
4. **Legacy / single-tab ComfyUI without `openWorkflows` + bare `canvas_id` compatibility:** Must continue expanding to a single active `SelectableCanvasInfo` with `targetId === canvasId`, and accept bare `canvasId` whenever unambiguous among authorized targets in that window.
5. **ComfyUI WebUI reload (`↻`):** Persisting `canvasId` in `window.sessionStorage` keeps the same tab ID across reloads without colliding across two separate browser tabs.

---

### Task 1: Protocol Types & Canvas Selection Expansion Helpers (`@kano-agent-bridge/protocol`)

**Files:**
- Modify: `packages/protocol/src/types.ts`
- Modify: `packages/protocol/src/tools.ts`
- Modify: `packages/protocol/src/index.ts`
- Test: `packages/protocol/tests/protocol.test.ts`

**Interfaces:**
- Produces:
  - `CanvasOpenWorkflowTab`, `CanvasSelectionMode`, `CanvasSelectionPolicy`, `DEFAULT_CANVAS_SELECTION`, `SelectableCanvasInfo`
  - Extended `CanvasRegistration` (`openWorkflows?`, `activeWorkflowPath?`) and `KanoStateSnapshot` (`canvasSelection?`)
  - `buildCanvasTargetId(canvasId: string, workflowPath?: string): string`
  - `parseCanvasTargetId(targetId: string): { canvasId: string; workflowPath?: string }`
  - `expandSelectableCanvases(canvases: CanvasRegistration[], selection?: CanvasSelectionPolicy): SelectableCanvasInfo[]`

- [ ] **Step 1: Write failing tests in `packages/protocol/tests/protocol.test.ts`**
  - `test_canvas_target_id_roundtrip_and_selection_modes`: verifies `buildCanvasTargetId` / `parseCanvasTargetId` (with and without `workflowPath`), `expandSelectableCanvases` under `active_only` (only `isActive` tab authorized in multi-tab window; legacy window without `openWorkflows` authorized), `custom` (only listed `targetId`s authorized across windows/tabs), and `none` (0 authorized).
- [ ] **Step 2: Run test to verify RED**
  - `npm.cmd test --workspace=@kano-agent-bridge/protocol` -> FAIL (missing exports).
- [ ] **Step 3: Implement protocol types, helpers, and updated `canvas_id` descriptions**
  - Add types & pure helper functions in `packages/protocol/src/types.ts`, export from `packages/protocol/src/index.ts`, clarify `canvas_id` parameter description in `packages/protocol/src/tools.ts`.
- [ ] **Step 4: Build & run protocol tests to verify GREEN**
  - `npm.cmd run build --workspace=@kano-agent-bridge/protocol` and `npm.cmd test --workspace=@kano-agent-bridge/protocol` -> PASS.
- [ ] **Step 5: Commit**
  - `git commit -m "feat(protocol): add multi-canvas workflow tab types and selection policy helpers"`

---

### Task 2: ComfyUI Canvas Bridge Multi-Tab Reporting, Auto-Switch & Per-Window Serialization (`packages/comfyui-canvas-bridge`)

**Files:**
- Modify: `packages/comfyui-canvas-bridge/src/entry.ts`
- Test: `packages/comfyui-canvas-bridge/tests/tab-switch.test.ts`

**Interfaces:**
- Consumes: `CanvasOpenWorkflowTab` from `@kano-agent-bridge/protocol`
- Produces:
  - Exported pure helpers `collectOpenWorkflowTabs(app)` and `switchToWorkflowTab(app, targetPath)` and `createSerialTaskQueue()` for direct unit testing
  - `entry.ts`: `sessionStorage`-backed stable `canvasId`, `openWorkflows` & `activeWorkflowPath` in `buildRegistration()`, periodic diff-based `{ type: 'state', registration }` push (2.5s interval), per-window serialized dispatch that calls `switchToWorkflowTab` whenever `msg.workflowPath` is specified.

- [ ] **Step 1: Write failing tests in `packages/comfyui-canvas-bridge/tests/tab-switch.test.ts`**
  - `collects_open_workflow_tabs_with_active_flag_and_node_counts`
  - `switches_background_workflow_tab_via_command_or_openWorkflow_and_rejects_closed_tab`
  - `serializes_parallel_commands_targeting_different_tabs_without_interleaving`
- [ ] **Step 2: Run test to verify RED**
  - `npm.cmd test --workspace=kano-agent-canvas` -> FAIL.
- [ ] **Step 3: Implement helpers and wire into `packages/comfyui-canvas-bridge/src/entry.ts`**
- [ ] **Step 4: Build & test `kano-agent-canvas` to verify GREEN**
  - `npm.cmd run build --workspace=kano-agent-canvas` and `npm.cmd test --workspace=kano-agent-canvas` -> PASS.
- [ ] **Step 5: Commit**
  - `git commit -m "feat(canvas-bridge): report open workflow tabs, auto-switch targets, and serialize per-window commands"`

---

### Task 3: Bridge Daemon Canvas Authorization Enforcement (`packages/mcp-server`)

**Files:**
- Modify: `packages/mcp-server/src/canvas-hub.ts`
- Modify: `packages/mcp-server/src/router.ts`
- Modify: `packages/mcp-server/src/http-server.ts`
- Test: `packages/mcp-server/tests/canvas-selection.test.ts`

**Interfaces:**
- Consumes: `CanvasSelectionPolicy`, `DEFAULT_CANVAS_SELECTION`, `SelectableCanvasInfo`, `expandSelectableCanvases` from `@kano-agent-bridge/protocol`
- Produces:
  - `CanvasHub`: `getCanvasSelection` option, `listAllSelectableCanvases()`, `listAuthorizedCanvases()`, updated `resolveTargetSession()` returning `{ session, target }` and enforcing `PERMISSION_DENIED` without leaking unauthorized targets, `{ type: 'state', registration }` WS message handling, `workflowPath` forwarding on `invoke`.
  - `ToolRouter`: `getDetailedStatusSnapshot()` and `canvas_status` expose only authorized canvases + `canvasSelection`; `canvas_run` & `canvas_interrupt` respect authorized targets.
  - `http-server.ts`: wires `getCanvasSelection` from `kanoHub.getState()?.canvasSelection` and returns `selectableCanvases` in `POST /bridge/kano/state`.

- [ ] **Step 1: Write failing tests in `packages/mcp-server/tests/canvas-selection.test.ts`**
  - `enforces_active_only_default_for_multi_tab_window`
  - `allows_custom_multi_tab_and_multi_window_selection_and_forwards_workflowPath`
  - `blocks_unauthorized_canvas_with_permission_denied_and_no_info_leak`
  - `blocks_all_canvases_in_none_mode_and_hides_unauthorized_in_router_status`
  - `accepts_live_state_message_for_tab_changes`
- [ ] **Step 2: Run test to verify RED**
  - `npm.cmd test --workspace=kano-agent-bridge-mcp` -> FAIL.
- [ ] **Step 3: Implement `CanvasHub`, `ToolRouter`, and `http-server.ts` updates**
- [ ] **Step 4: Build & test `kano-agent-bridge-mcp` to verify GREEN**
  - `npm.cmd run build --workspace=kano-agent-bridge-mcp` and `npm.cmd test --workspace=kano-agent-bridge-mcp` -> PASS.
- [ ] **Step 5: Commit**
  - `git commit -m "feat(mcp-server): enforce multi-canvas authorization and workflow tab routing"`

---

### Task 4: Kano Plugin Store, Sync & Multi-Canvas Selector UI (`packages/kano-plugin`)

**Files:**
- Modify: `packages/kano-plugin/src/state/bridge-store.ts`
- Modify: `packages/kano-plugin/src/core/bridge-client.ts`
- Modify: `packages/kano-plugin/src/components/OverviewTab.vue`
- Test: `packages/kano-plugin/tests/core.test.ts`
- Test: `packages/kano-plugin/tests/ui.test.ts`

**Interfaces:**
- Consumes: `CanvasSelectionMode`, `CanvasSelectionPolicy`, `DEFAULT_CANVAS_SELECTION`, `SelectableCanvasInfo` from `@kano-agent-bridge/protocol`
- Produces:
  - `BridgeStore`: `state.canvasSelection`, `state.selectableCanvases`, `setCanvasSelectionMode`, `toggleCanvasTarget`, `selectAllCanvases`, `reconcileSelectableCanvases`.
  - `bridge-client.ts`: sends `canvasSelection` in `buildStateSnapshot()` and applies `data.selectableCanvases` from `/bridge/kano/state`.
  - `OverviewTab.vue`: 「画布协同授权」 panel with checkboxes, mode status, and `[仅当前]` / `[全选]` / `[全部断开]` buttons.

- [ ] **Step 1: Write failing tests in `packages/kano-plugin/tests/core.test.ts` and `packages/kano-plugin/tests/ui.test.ts`**
  - Store test: `test_canvas_selection_persistence_toggle_and_closed_tab_reconciliation` (covers `active_only` -> toggle to `custom`, unchecking last -> `none`, closing all selected tabs -> reverts to `active_only`, explicit `none` preserved when tabs exist).
  - UI test: `test_overview_multi_canvas_selector_toggles_and_syncs_state` (mounts `AgentBridgePage` with 3 open tabs across windows, checks/unchecks, clicks `全选`, `全部断开`, `仅当前`, verifies `client.pushStateNow` called and labels update).
- [ ] **Step 2: Run test to verify RED**
  - `npm.cmd test --workspace=kano-plugin-agent-bridge` -> FAIL.
- [ ] **Step 3: Implement store, bridge-client sync, and `OverviewTab.vue` multi-canvas selector UI**
- [ ] **Step 4: Build, typecheck, test, check & pack `kano-plugin-agent-bridge` to verify GREEN**
  - `npm.cmd run build --workspace=kano-plugin-agent-bridge`, `npm.cmd test --workspace=kano-plugin-agent-bridge`, `npx.cmd kano-plugin check --dist`, `npx.cmd kano-plugin pack` -> PASS.
- [ ] **Step 5: Commit**
  - `git commit -m "feat(kano-plugin): add interactive multi-canvas AI authorization selector"`

---

### Task 5: Comprehensive Documentation (`README.md` + `docs/USER_GUIDE.md`)

**Files:**
- Modify: `README.md`
- Create: `docs/USER_GUIDE.md`

- [ ] **Step 1: Rewrite `README.md` as a clear, complete project landing page**
  - Feature highlights, architecture diagram (ASCII/Mermaid), prerequisites, 2 installation tracks (Kano Marketplace vs GitHub local build), step-by-step setup for Antigravity / WorkBuddy / DeepSeek `dsh` / Claude / Cursor / generic HTTP/OpenAPI agents, Multi-Canvas Collaboration guide, complete 32-tool summary, security model, troubleshooting FAQ, dev & build instructions.
- [ ] **Step 2: Create `docs/USER_GUIDE.md` (beginner-friendly step-by-step Chinese handbook)**
  - Zero-jargon walkthrough from download/install to first AI-controlled generation, WorkBuddy `mcp.json` save button & local `node` tips, multi-workflow collaboration prompts & recipes, safety controls & pause button, troubleshooting table.
- [ ] **Step 3: Commit documentation**
  - `git commit -m "docs: add comprehensive README and beginner-friendly Chinese user guide"`

---

### Task 6: Full Verification, Local Live Deploy, Branch Merge & GitHub Push

- [ ] **Step 1: Run full monorepo build, typecheck, all unit tests, and `kano-plugin check --dist` + `pack`**
- [ ] **Step 2: Sync rebuilt `kano_agent_canvas.js` to `E:\ComfyUI\custom_nodes\kano-agent-canvas\web\kano_agent_canvas.js` and restart live bridge daemon if needed**
- [ ] **Step 3: Verify live MCP smoke test (`kano_get_status` + `canvas_status`)**
- [ ] **Step 4: Merge `feat/kano-agent-bridge` into `main` cleanly and push `main` to `origin` (`https://github.com/flying2835-dev/kano-agent-bridge`)** (if Windows Git Credential Manager needs interactive sign-in, guide the user clearly or check whether Chrome/gh auth is available).
