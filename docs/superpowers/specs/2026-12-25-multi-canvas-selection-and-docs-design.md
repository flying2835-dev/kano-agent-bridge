# Multi-Canvas Selection & Comprehensive User Documentation Design

**Date:** 2026-12-25  
**Author:** flying (with Antigravity)  
**Branch:** `feat/kano-agent-bridge`  
**Status:** Approved by user (Option A)

## 1. Intent & Why

Users often run multiple specialized ComfyUI workflows in parallel (e.g., generation workflow + upscaler workflow + inpainting workflow) either as multiple workflow tabs inside Kano's embedded ComfyUI WebUI (`app.extensionManager.workflow.openWorkflows`) or across multiple ComfyUI windows/instances.

Previously, `Kano Agent Bridge` tracked only one active canvas per WebUI window and exposed all connected windows with no UI selection control. Users want to:
1. See **all currently open ComfyUI canvases** (both multi-tab workflows inside the same window and multi-window/multi-instance sessions) directly inside the Kano plugin UI.
2. Check/uncheck one or more canvases to authorize AI access for multi-workflow collaboration while isolating unselected canvases from AI inspection or modification.
3. Have thorough, beginner-friendly documentation and push all completed work to GitHub (`https://github.com/flying2835-dev/kano-agent-bridge`) so anyone adopting the project can install and use it smoothly.

## 2. Goals, Non-Goals & Anti-Goals

- **Goals:**
  - Unify multi-tab ComfyUI workflows (`openWorkflows`) and multi-window/multi-instance sessions into a single selectable list in `OverviewTab.vue`.
  - Implement **Option A (Smart Default + Explicit Allowlist)**:
    - `active_only` (default): automatically authorizes currently active canvas tab(s) for zero-friction onboarding.
    - `custom`: strict allowlist — AI can ONLY discover and operate on user-checked `targetId` entries.
    - `none`: explicitly disconnects AI from all canvases.
  - Enforce selection isolation at the MCP/REST bridge layer (`CanvasHub` + `ToolRouter`), hiding unauthorized canvases from `canvas_status` / `kano_get_status` and rejecting direct calls with `PERMISSION_DENIED`.
  - Support automatic tab switching + per-window command serialization in `kano-agent-canvas` so AI can collaborate safely across multiple checked workflow tabs inside one ComfyUI window without racing.
  - Provide complete, clear installation, agent-connection, multi-canvas collaboration, and troubleshooting guides (`README.md` + `docs/USER_GUIDE.md`), then merge to `main` and push to GitHub.
- **Non-Goals:**
  - Persisting cross-session canvas selections across completely new random browser tabs (per-tab `sessionStorage` preserves `canvasId` across page reloads only).
  - Running two ComfyUI graphs simultaneously in the same single-threaded frontend tab (tab switching runs commands sequentially per window).
- **Anti-Goals:**
  - Never leak unauthorized canvas names/paths in AI error payloads or status responses.
  - Never break Kano Marketplace plugin rules (`peerDependencies` only `"vue": "^3.4.0"`, zero `dependencies`, zero `api.rpc`, `kano-plugin check --dist` green).

## 3. Approaches Considered

1. **Approach 1 (Chosen — Unified Window + Workflow-Tab Target Selection via Option A):**
   - `kano-agent-canvas` reports `openWorkflows` + `activeWorkflowPath`, persists `canvasId` in `sessionStorage`, serializes commands per window, and switches open tabs automatically when targeted via `${canvasId}::${workflowPath}`.
   - Kano plugin (`BridgeStore`) is the SSOT for `canvasSelection` (`mode: 'active_only' | 'custom' | 'none'`, `allowedTargetIds`), pushed via `KanoStateSnapshot` to the daemon, and `CanvasHub` enforces filtering/isolation.
   - *Why chosen:* Covers both ComfyUI's real multi-tab UX inside Kano and multi-window/multi-instance setups with zero friction for first-time users.
2. **Approach 2 (Window-Only WebSocket Selection):**
   - Only filter `CanvasHub` WebSocket sessions.
   - *Rejected:* In Kano, users normally open multiple workflows as tabs inside the single embedded ComfyUI WebUI view; window-only filtering would still only show 1 canvas.
3. **Approach 3 (Strict Manual Opt-In Only — Option B):**
   - Require manual checkbox opt-in for every opened canvas before AI can connect.
   - *Rejected by user:* Adds onboarding friction; Option A provides both zero-friction default and strict custom/none isolation.

## 4. Constraints

- **Kano Marketplace compliance:** `packages/kano-plugin/package.json` has zero `dependencies`, only `peerDependencies: { "vue": "^3.4.0" }`, zero `api.rpc`, passes `npx kano-plugin check --dist` and `npx kano-plugin pack`.
- **Vue testing constraint:** Avoid `v-model` in Kano plugin Vue components (use `:value`/`:checked` + `@input`/`@change`) for `happy-dom` + `HostNode` compatibility.
- **Backwards compatibility:** Existing bare `canvas_id` calls, single-tab ComfyUI instances without `extensionManager.workflow.openWorkflows`, and existing 48 tests must continue to pass.
- **Security:** Unauthorized canvases must never be listed or executable by AI; fail-closed rules (`paused`, `kanoConnected`, dual tokens, Host/Origin) remain unchanged.
