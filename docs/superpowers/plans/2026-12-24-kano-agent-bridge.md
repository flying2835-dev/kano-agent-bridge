# Kano Agent Bridge Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `Kano Agent Bridge` (`e:\kano-agent-bridge`) — a Kano Marketplace-compliant plugin, unified local MCP/HTTP bridge daemon, and ComfyUI live-canvas extension enabling Antigravity, DeepSeek Harness (`dsh`), WorkBuddy, and any marketplace user's external AI agent to control Kano and ComfyUI end-to-end.

**Architecture:** Three coordinated TypeScript packages sharing a zero-dep protocol package (`packages/protocol`): (1) `packages/comfyui-canvas-bridge` builds a single self-contained ComfyUI frontend extension (`web/kano_agent_canvas.js`) + minimal `__init__.py` embedded into the Kano plugin for one-click deployment and clean uninstall; (2) `packages/mcp-server` runs a single loopback daemon (`127.0.0.1:19527`) serving MCP Streamable HTTP (`/mcp`), `--stdio` auto-spawn/proxy, universal REST/OpenAPI/OpenAI-Tools (`/api/v1/*`), and authenticated WebSocket hubs for Kano and ComfyUI; (3) `packages/kano-plugin` acts as the sole SSOT for dual tokens (`masterToken` + `canvasToken`), provides `PluginLaunchParticipant` launch overrides, public-API Kano executors, TOCTOU-safe confirmation gates, titlebar status pill, 4-tab UI, and `defineService('kano:agent-bridge')`.

**Tech Stack:** TypeScript 5.9, Node.js ≥ 22 (`v24.20.0`), npm workspaces, `@syncshio/kano-plugin-sdk` (`^1.5.1`), Vue 3 (`^3.5`), Vite, Tailwind CSS (`kanoTailwindPreset`), Vitest, `@modelcontextprotocol/sdk` (`^1.32`, peerDeps `zod: "^3.25 || ^4.0"`), `ws` (`^8.23`), `zod` (`^4.6`), `modern-screenshot` (`^4.7`).

**Spec:** [2026-12-24-kano-agent-bridge-design.md](file:///C:/Users/FLYING/.gemini/antigravity/brain/5c40dbe7-3da3-4e8b-9ee7-d6d7d81abd92/2026-12-24-kano-agent-bridge-design.md) (copied into `e:\kano-agent-bridge\docs\superpowers\specs\2026-12-24-kano-agent-bridge-design.md` in Task 1).

## Global Constraints

- **Workspace & Permanent Identifiers:** Repo at `e:\kano-agent-bridge\`; `plugin.json` `id: "agent-bridge"`, `author: "flying"`, `manifestVersion: 1`, `engines: { kano: "^1.0.5", pluginSdk: "^1.5.0" }`; Kano plugin package `kano-plugin-agent-bridge`; CLI package `kano-agent-bridge-mcp`; ComfyUI custom-node dir `kano-agent-canvas` with extension name `Kano.AgentCanvasBridge`.
- **Kano Marketplace Rules (`kano-plugin check --dist`):** `packages/kano-plugin/package.json` MUST omit `dependencies` and `optionalDependencies`; `peerDependencies` MUST ONLY list `"vue": "^3.4.0"`; ZERO usage of `api.rpc`; ZERO hardcoded user paths in any distributed or committed code; `kano_agent_canvas.js` bundle size MUST stay within `kano-plugin check --dist` limits.
- **Exact `plugin.json` Permissions:** `storage: true`, `http: true`, `fs: ["read", "write"]`, `git: true`, `python: true`, `launchPipeline: true`, `systemMetrics: true`, `gallery: true`, `shell: ["openExternal", "openFolder", "showItemInFolder"]`.
- **Cross-Plugin Runtime Lockout Compliance:** Never call ownership-locked `api.apps.getRuntime`, `api.apps.getParams`, `api.apps.setParam`, or `api.extensions.installBatch` on ComfyUI; use `api.sessions.launch.get(appId)`, `PluginLaunchParticipant.afterCompile`, `api.extensions.toggle`, `api.git.clone`, `api.python.getAppEnvironment`, and `api.python.installWithArgs`.
- **Token SSOT & Daemon Startup Lifecycle:**
  - **Kano plugin `api.storage` is the sole SSOT** for `masterToken` and `canvasToken`. `~/.kano-agent-bridge/config.json` is an exported runtime snapshot written by the daemon only when initialized from Kano-provided env/CLI tokens (or explicit `--standalone` / `--allow-headless-without-kano`). If the daemon starts with neither `config.json` nor provided tokens, it MUST NOT mint conflicting random tokens — it enters `unpaired` state (returning `BRIDGE_UNPAIRED` on `/mcp` and `/api/v1/*`) and prints Kano pairing instructions.
  - **Two verified daemon startup paths** (since `PluginShellApi` cannot spawn processes): (A) zero-step auto-spawn via any `--stdio` Agent config copied from Kano UI (which carries `KANO_BRIDGE_PORT` / `KANO_BRIDGE_TOKEN` / `KANO_BRIDGE_CANVAS_TOKEN`); (B) explicit one-click copyable CLI startup command (`npx -y kano-agent-bridge-mcp ...` / local path) + "检测连接" button in Kano Overview tab + Node.js ≥ 22 prerequisite in `README.md`.
- **Security & Coexistence:**
  - Bind ONLY `127.0.0.1` (default port `19527`, avoiding `comfyui-agent-panel`'s `9199`/`9180`).
  - Enforce `Host` allowlist (`127.0.0.1:<port>`, `localhost:<port>`, `[::1]:<port>`) and `/bridge/canvas` `Origin` allowlist (`http://127.0.0.1:*`, `http://localhost:*`, `http://[::1]:*`, or empty).
  - `/kano-agent-bridge/config` in ComfyUI MUST validate same-origin `Host` + `Origin`/`Sec-Fetch-Site` headers; `/bridge/canvas` MUST authenticate via **first-frame `{ type: "auth", canvasToken }` handshake (5s timeout)** rather than URL query strings (avoiding token leakage in logs).
  - `ComfyApiClient` outbound `webUrl` MUST be restricted to loopback (`127.0.0.1` / `localhost` / `[::1]`) or user-configured `trustedComfyHosts` with `redirect: 'error'` (blocking SSRF); file/download/extension paths MUST be normalized and bounded within target ComfyUI directories (blocking path traversal).
  - `allowNoAuth` and `--allow-headless-without-kano` default hard-off (`false`), log prominent security warnings when enabled, and NEVER bypass `Host`/`Origin` checks, Kano Master Pause, or destructive-op blocks.
  - WebSocket message size cap (`maxPayload`: 2 MiB control / 16 MiB screenshot reply) + JSON payload size cap (2 MiB) on HTTP endpoints; `GET /api/v1/health` returns ONLY `{ ok, version, paired }` (no paths/tokens).
  - ZERO `eval()` in canvas bridge; never auto-execute `install.py` when installing ComfyUI custom nodes.
- **Tool Budget & Canvas Safety:** `CORE_TOOL_CATALOG` defines exactly 32 core tools (12 `kano_*`, 13 `canvas_*`, 6 `comfy_*`, 1 `bridge_custom_tools`) with a single shared `mutating: boolean` + `policyCategory?: PolicyCategory` classification table consumed by both Bridge and Kano plugin. Dynamic cross-plugin tools registered via `defineService('kano:agent-bridge')` live in a separate registry exposed through `bridge_custom_tools(action="list"|"invoke")` so the static 32-tool budget stays stable. Widget edits MUST invoke `graph.beforeChange()` → `w.value = v; w.callback?.(v)` → `afterChange()` → `change()` → `setDirtyCanvas(true, true)`.
- **Windows Toolchain Note:** Use `npm.cmd` / `npx.cmd` in Windows PowerShell 5.1 shells when `npm.ps1` is blocked by ExecutionPolicy; keep published CLI templates cross-platform.

## Review Focus

1. **Ambiguous or missing node titles in 138+ node workflows:** Calling `canvas_set_widgets` or `canvas_inspect_node` with a duplicated title (e.g. `"字符串"`) must return `VALIDATION_ERROR` listing matching node IDs instead of silently editing the wrong node (pinned in Task 2).
2. **Token scope, SSRF, path traversal, IPv6 Host & cross-origin isolation:** Presenting `canvasToken` to `/mcp` or `/api/v1/*`, foreign `Origin` on `/bridge/canvas`, bad `Host` (while allowing `[::1]`), non-loopback SSRF `webUrl`, or `..` directory traversal must strictly fail with `401`/`403`/`VALIDATION_ERROR`; `allowNoAuth` must not bypass `Host`/`Origin`/Pause (pinned in Task 3, Task 4, Task 5).
3. **TOCTOU window & Kano pause/disconnect mid-flight:** Pausing or disconnecting Kano while a `confirm()` dialog is open or a request is in-flight must re-check `store.paused` & connection state post-confirm and immediately reject with `BRIDGE_PAUSED` / `KANO_DISCONNECTED` (pinned in Task 3, Task 6, Task 7).
4. **Token SSOT, rotation revocation & `install.py` safety:** Daemon without tokens must enter `unpaired` state (never mint conflicting tokens); `rotateTokens()` must push new tokens to Bridge, revoke old tokens, disconnect stale sockets, and sync `bridge_config.json`; `kano_extensions(install)` must never run `install.py` (pinned in Task 3, Task 6, Task 7).
5. **Concurrent `--stdio` startup lock & multi-canvas ambiguity:** Two concurrent `--stdio` launches must serialize config init via atomic lock file (`wx`) and converge cleanly onto one daemon; when 2+ canvases are connected without explicit `canvas_id`, `CanvasHub` must return `VALIDATION_ERROR` listing available canvases rather than routing ambiguously (pinned in Task 3, Task 5).

---

### Task 1: Monorepo Bootstrap & Shared Protocol (`packages/protocol`)

**Files:**
- Create: `e:\kano-agent-bridge\package.json`, `e:\kano-agent-bridge\tsconfig.base.json`, `e:\kano-agent-bridge\.gitignore`
- Create: `e:\kano-agent-bridge\docs\superpowers\specs\2026-12-24-kano-agent-bridge-design.md`, `e:\kano-agent-bridge\docs\superpowers\plans\2026-12-24-kano-agent-bridge.md`
- Create: `e:\kano-agent-bridge\packages\protocol\package.json`, `tsconfig.json`, `vitest.config.ts`
- Create: `e:\kano-agent-bridge\packages\protocol\src\errors.ts`, `src\types.ts`, `src\tools.ts`, `src\templates.ts`, `src\index.ts`
- Test: `e:\kano-agent-bridge\packages\protocol\tests\protocol.test.ts`

**Interfaces:**
- Consumes: none
- Produces (`@kano-agent-bridge/protocol`):
  - `BridgeErrorCode` (includes `BRIDGE_PAUSED`, `BRIDGE_UNPAIRED`, `KANO_DISCONNECTED`, `CANVAS_DISCONNECTED`, `USER_DENIED`, `UNAUTHORIZED`, `ORIGIN_FORBIDDEN`, `HOST_FORBIDDEN`, `SSRF_BLOCKED`, `PATH_FORBIDDEN`, `VALIDATION_ERROR`, `TIMEOUT`, `TOOL_NOT_FOUND`, `EXECUTION_ERROR`), `BridgeError`, `serializeBridgeError(err: unknown)`
  - `PolicyCategory` (`'install_extension' | 'download_model' | 'app_lifecycle' | 'destructive_file'`), `PolicyAction` (`'allow' | 'confirm' | 'deny'`), `PolicyConfig`, `DEFAULT_POLICY_CONFIG`
  - `InvokeRequest`, `InvokeReply`, `KanoStateSnapshot`, `KanoAppSummary`, `CanvasRegistration`, `ActivityLogEntry`, `LaunchOverrides`, `ConnectedAgentInfo`, `CustomPluginToolDef`
  - `ToolDefinition` (with mandatory `mutating: boolean` and optional `policyCategory?: PolicyCategory`), `CORE_TOOL_CATALOG` (32 tools), `getCoreToolDefinition(name)`, `isToolMutating(name)`, `getToolPolicyCategory(name)`, `toOpenAiTools(tools)`, `toOpenApiSpec(options: { port: number; version: string; tools: ToolDefinition[] })`
  - `buildCanvasBridgeConfig(options: { port: number; canvasToken: string; version: string })` (ONLY `{ bridgeUrl, canvasToken, version }`)
  - `generateAgentConfigs(options: { port: number; masterToken: string; canvasToken: string; mode: 'local' | 'npx'; localCliPath?: string; allowNoAuth?: boolean })` returning templates for `daemon_start`, `antigravity`, `deepseek_dsh`, `workbuddy`, `claude_cursor`, `generic_mcp`, `generic_http`

- [ ] **Step 1: Initialize monorepo root, git repo, and copy spec + plan into `docs/superpowers/`**
  Create `e:\kano-agent-bridge`, run `git init`, create root `package.json` with workspaces `["packages/*"]`, `tsconfig.base.json`, `.gitignore`, and copy spec & plan into `docs/superpowers/`. Install root `typescript` and `vitest` devDependencies via `npm.cmd install`.

- [ ] **Step 2: Write failing tests for protocol catalog, shared mutability table, schema exporters, and token-safe templates**
  In `packages/protocol/tests/protocol.test.ts`:
  - Assert `CORE_TOOL_CATALOG.length === 32` (12 `kano_*`, 13 `canvas_*`, 6 `comfy_*`, 1 `bridge_custom_tools`), all names unique, and EVERY tool declares boolean `mutating` (and high-impact tools declare exact `policyCategory`).
  - Assert `toOpenAiTools(CORE_TOOL_CATALOG)` produces valid OpenAI tool definitions and `toOpenApiSpec(...)` produces OpenAPI `3.1.0` with Bearer auth & `/api/v1/tools/{toolName}`.
  - Assert `buildCanvasBridgeConfig(...)` returns ONLY `{ bridgeUrl, canvasToken, version }` and NEVER contains `masterToken`.
  - Assert `generateAgentConfigs(...)` in both `'local'` and `'npx'` modes outputs `daemon_start` + all 6 client presets (`antigravity`, `deepseek_dsh` containing `@deepseek-ai/dsh-mcp-client`, `workbuddy`, `claude_cursor`, `generic_mcp`, `generic_http`), passing `KANO_BRIDGE_TOKEN` / `KANO_BRIDGE_CANVAS_TOKEN` cleanly in daemon/stdio launch commands while never leaking `canvasToken` into HTTP-only agent configs.

- [ ] **Step 3: Run test to verify failure**
  Run: `npm.cmd test --workspace=@kano-agent-bridge/protocol`
  Expected: FAIL with missing module/exports.

- [ ] **Step 4: Implement `errors.ts`, `types.ts`, `tools.ts`, `templates.ts`, and `index.ts`**
  Keep `packages/protocol` strictly zero-runtime-dependency pure TypeScript so Vite bundles it cleanly into `kano-plugin`.

- [ ] **Step 5: Run tests and typecheck to verify pass**
  Run: `npm.cmd test --workspace=@kano-agent-bridge/protocol` and `npx.cmd tsc --noEmit -p packages/protocol/tsconfig.json`
  Expected: PASS (0 errors).

- [ ] **Step 6: Commit**
  ```powershell
  git add package.json tsconfig.base.json .gitignore docs packages/protocol
  git commit -m "feat(protocol): bootstrap monorepo and shared 32-tool bridge protocol"
  ```

---

### Task 2: ComfyUI Live Canvas Bridge Extension (`packages/comfyui-canvas-bridge`)

**Files:**
- Create: `packages/comfyui-canvas-bridge/package.json`, `tsconfig.json`, `vitest.config.ts`, `vite.config.ts`
- Create: `packages/comfyui-canvas-bridge/__init__.py`
- Create: `packages/comfyui-canvas-bridge/src/types.ts`, `src/graph-ops.ts`, `src/screenshot.ts`, `src/entry.ts`
- Test: `packages/comfyui-canvas-bridge/tests/graph-ops.test.ts`, `tests/screenshot.test.ts`

**Interfaces:**
- Consumes: `@kano-agent-bridge/protocol` (`BridgeError`, `BridgeErrorCode`, `CanvasRegistration`)
- Produces:
  - `packages/comfyui-canvas-bridge/__init__.py` (`WEB_DIRECTORY = "./web"`, hardened aiohttp `GET /kano-agent-bridge/config` validating `Host` + `Origin`/`Sec-Fetch-Site` before returning sibling `bridge_config.json`)
  - Built single-file self-contained `packages/comfyui-canvas-bridge/web/kano_agent_canvas.js` registering `Kano.AgentCanvasBridge` (using first-frame `{ type: "auth", canvasToken }` WebSocket auth, never query-string tokens)
  - `createCanvasCommandDispatcher(adapter: ComfyAppAdapter): (tool: string, params: Record<string, unknown>) => Promise<unknown>` handling all 13 `canvas_*` commands without `eval()`

- [ ] **Step 1: Scaffold package & write failing unit tests (including Review Focus #1)**
  In `tests/graph-ops.test.ts` and `tests/screenshot.test.ts`:
  - `test_outline_paginates_150_node_graph`: Given 150 mock nodes across 4 groups, `canvas_outline({ limit: 30, search: '写画面' })` returns bounded results with `totalNodes: 150` and filtered items.
  - `test_inspect_node_discovers_dom_widget_buttons`: Given a `UIL_SmartLoRA_UI`-like node with standard widgets + an `addDOMWidget` containing `<button>创作</button><button>参考图生成</button>`, `canvas_inspect_node` returns both `widgets` (with `options.values`) and `domControls`.
  - `test_set_widgets_fires_transaction_and_callback`: Verifies `canvas_set_widgets` calls `graph.beforeChange()`, sets `w.value`, calls `w.callback(val)`, calls `graph.afterChange()`, `graph.change()`, and `node.setDirtyCanvas(true, true)` in exact order.
  - `test_set_widgets_rejects_ambiguous_title` (**Review Focus #1**): Given two nodes both titled `"字符串"`, `canvas_set_widgets({ updates: [{ title: '字符串', widget: 'text', value: 'hi' }] })` throws `BridgeError('VALIDATION_ERROR')` listing both matching node IDs without mutating either node.
  - `test_click_control_scoped_to_node_dom_only`: Clicking `"参考图生成"` triggers `.click()` on the matched button inside that node's `widget.element` and returns updated widget values; unknown label throws `VALIDATION_ERROR`.
  - `test_edit_nodes_single_undo_transaction_and_wire`: Batch add/move/set_mode wraps in one `beforeChange`/`afterChange`; `canvas_wire` connects/disconnects by slot name and index.
  - `test_screenshot_composites_dom_and_falls_back_to_canvas`: Verifies `captureCanvasScreenshot` uses `domToPng` first and falls back cleanly to `canvasEl.toDataURL('image/png')` when `domToPng` rejects.

- [ ] **Step 2: Run tests to verify failure**
  Run: `npm.cmd test --workspace=kano-agent-canvas`
  Expected: FAIL with missing modules.

- [ ] **Step 3: Implement `__init__.py`, `src/graph-ops.ts`, `src/screenshot.ts`, `src/entry.ts`, and Vite single-file bundle config**
  - `__init__.py`: Zero external Python deps; registers `PromptServer.instance.routes.get("/kano-agent-bridge/config")`; rejects requests with non-loopback `Host`, cross-site `Sec-Fetch-Site` (must be `same-origin` or omitted), or foreign `Origin` (must match loopback or be omitted); returns ONLY `{ bridgeUrl, canvasToken, version }` from sibling `bridge_config.json`.
  - `src/graph-ops.ts`: Implements all 13 `canvas_*` operations cleanly against `ComfyAppAdapter`.
  - `src/screenshot.ts`: Uses `modern-screenshot` (`domToPng`) on the ComfyUI graph container with timeout & graceful fallback to `<canvas>.toDataURL('image/png')`.
  - `src/entry.ts`: Resolves ComfyUI `app` via standard `../../scripts/app.js` (verified on real ComfyUI extensions) with `window.comfyAPI?.app?.app` fallback; registers `Kano.AgentCanvasBridge`; loads `/kano-agent-bridge/config`; connects to `ws://127.0.0.1:<port>/bridge/canvas` and sends first-frame `{ type: "auth", canvasToken, registration }` immediately on `open` (zero token in URL); responds to bridge heartbeats (`ping` → `pong`) and auto-reconnects with exponential backoff.
  - `vite.config.ts`: Bundles `src/entry.ts` + `modern-screenshot` into single self-contained `web/kano_agent_canvas.js`; assert built JS file stays well under 150 KB minified (keeping Kano plugin bundle well inside marketplace limits).

- [ ] **Step 4: Run tests, typecheck, build `web/kano_agent_canvas.js`, and check bundle size & Python syntax**
  Run: `npm.cmd test --workspace=kano-agent-canvas`, `npm.cmd run build --workspace=kano-agent-canvas`, `python -m py_compile packages/comfyui-canvas-bridge/__init__.py`
  Expected: All tests PASS, `web/kano_agent_canvas.js` emitted cleanly and within size budget, Python syntax valid.

- [ ] **Step 5: Commit**
  ```powershell
  git add packages/comfyui-canvas-bridge
  git commit -m "feat(canvas-bridge): add ComfyUI live canvas extension with hardened config and DOM widget support"
  ```

---

### Task 3: MCP Bridge Server Core — Token SSOT Config, Security Guard & Kano/Canvas Hubs (`packages/mcp-server`)

**Files:**
- Create: `packages/mcp-server/package.json`, `tsconfig.json`, `vitest.config.ts`
- Create: `packages/mcp-server/src/config.ts`, `src/security.ts`, `src/kano-hub.ts`, `src/canvas-hub.ts`
- Test: `packages/mcp-server/tests/security-and-hubs.test.ts`

**Interfaces:**
- Consumes: `@kano-agent-bridge/protocol` (`CORE_TOOL_CATALOG`, `isToolMutating`, `getToolPolicyCategory`, `BridgeError`)
- Produces:
  - `BridgeRuntimeConfig`, `loadBridgeConfig(argv, env)` (honors SSOT: enters `paired: false` if neither `config.json` nor env/CLI tokens are supplied unless `--standalone` / `--allow-headless-without-kano` is passed), `saveBridgeConfigAtomic(cfg)` (exclusive lock file `wx` + atomic rename), `updateTokensRuntime(masterToken, canvasToken)`
  - `SecurityGuard`: `assertValidHost(hostHeader, port)` (supports `127.0.0.1`, `localhost`, `[::1]`), `assertValidCanvasOrigin(originHeader)`, `assertMasterAuth(headers, allowNoAuth)`, `assertCanvasToken(token)`, `assertAllowedComfyUrl(rawUrl, trustedHosts)` (SSRF guard), `assertPathWithinRoots(targetPath, allowedRoots)` (path traversal guard), `assertExecutionAllowed(tool, kanoState, allowHeadlessWithoutKano)`
  - `KanoHub`: `attachSocket(ws)`, `handleReply(reply)`, `updateState(snapshot)`, `invoke(tool, params, caller, timeoutMs)`, `getState()`, `isConnected()`, `disconnectAll(reason)`
  - `CanvasHub`: `attachSocket(ws)` (enforces 5s first-frame `{ type: "auth", canvasToken, registration }` handshake + 30s heartbeat TTL sweep), `listCanvases()`, `invoke(tool, params, target?, timeoutMs)`, `disconnectAll(reason)`

- [ ] **Step 1: Scaffold `packages/mcp-server` & write failing tests (including Review Focus #2, #3, #4, #5)**
  In `packages/mcp-server/tests/security-and-hubs.test.ts`:
  - `test_daemon_unpaired_without_kano_tokens` (**Review Focus #4**): Starting `loadBridgeConfig` with empty config dir and no env/CLI tokens yields `paired: false` without minting conflicting random tokens; passing `KANO_BRIDGE_TOKEN` + `KANO_BRIDGE_CANVAS_TOKEN` yields `paired: true` and persists snapshot.
  - `test_host_check_blocks_dns_rebinding_and_allows_ipv6` (**Review Focus #2**): `evil.com:19527` throws `HOST_FORBIDDEN`; `127.0.0.1:19527`, `localhost:19527`, and `[::1]:19527` pass.
  - `test_canvas_token_rejected_on_master_endpoints_and_allowNoAuth_boundaries` (**Review Focus #2**): Presenting `canvasToken` to `assertMasterAuth` throws `UNAUTHORIZED`; enabling `allowNoAuth` still enforces `Host`, `Origin`, and Kano Master Pause (`BRIDGE_PAUSED`).
  - `test_ssrf_and_path_traversal_blocked` (**Review Focus #2**): `assertAllowedComfyUrl('http://169.254.169.254/latest')` and `http://192.168.1.10:8188` throw `SSRF_BLOCKED`; `assertPathWithinRoots('E:/ComfyUI/models/../../Windows', ['E:/ComfyUI'])` throws `PATH_FORBIDDEN`.
  - `test_fail_closed_when_kano_paused_or_disconnected_and_headless_flag` (**Review Focus #3**): Mutating tools fail with `BRIDGE_PAUSED` when Kano paused and `KANO_DISCONNECTED` when disconnected; with `allowHeadlessWithoutKano: true`, non-destructive `canvas_*`/`comfy_*` pass when disconnected while destructive `canvas_workflow(clear)` stays blocked and Kano-connected Pause STILL blocks.
  - `test_kano_hub_rejects_inflight_on_disconnect` (**Review Focus #3**): Closing Kano WS while `invoke()` is pending rejects immediately with `KANO_DISCONNECTED`.
  - `test_canvas_hub_first_frame_auth_multi_canvas_ambiguity_and_heartbeat_ttl` (**Review Focus #5**): Rejects unauthenticated first frame; auto-routes when 1 canvas connected; throws `VALIDATION_ERROR` listing available `canvasId`s when 2 canvases are connected and `canvas_id` is omitted; evicts stale canvas after missed heartbeat TTL.

- [ ] **Step 2: Run tests to verify failure**
  Run: `npm.cmd test --workspace=kano-agent-bridge-mcp`
  Expected: FAIL.

- [ ] **Step 3: Implement `config.ts`, `security.ts`, `kano-hub.ts`, and `canvas-hub.ts`**
  Use `crypto.timingSafeEqual` for token comparison; enforce `maxPayload` on WS hubs; log explicit `[SECURITY WARNING]` when `allowNoAuth` or `--allow-headless-without-kano` is enabled.

- [ ] **Step 4: Run tests to verify pass**
  Run: `npm.cmd test --workspace=kano-agent-bridge-mcp`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```powershell
  git add packages/mcp-server
  git commit -m "feat(mcp-server): add SSOT bridge config, SSRF/path/token security guard, and Kano/Canvas hubs"
  ```

---

### Task 4: ComfyUI Headless Client, Market Search Clients & 32-Tool Router (`packages/mcp-server`)

**Files:**
- Create: `packages/mcp-server/src/comfy-client.ts`, `src/market-client.ts`, `src/router.ts`
- Test: `packages/mcp-server/tests/router-and-clients.test.ts`

**Interfaces:**
- Consumes: Task 1 (`CORE_TOOL_CATALOG`, `BridgeError`), Task 3 (`SecurityGuard`, `KanoHub`, `CanvasHub`)
- Produces:
  - `ComfyApiClient`: `getNodeInfo(baseUrl, query)`, `uploadImage(baseUrl, filePath, opts)`, `getQueueStatus(baseUrl)`, `getHistory(baseUrl, promptId?, limit?)`, `runApiWorkflow(baseUrl, workflow, wait?, timeoutMs?)`, `interrupt(baseUrl)`, `resolveOutput(baseUrl, comfyPath, filename, subfolder, type)` (every request checked by `assertAllowedComfyUrl` with `redirect: 'error'`)
  - `MarketSearchClient`: `searchModels({ source: 'huggingface' | 'civitai' | 'all', query, type?, limit? })` (supports optional `CIVITAI_API_KEY` env var & graceful degradation on 401/429/timeout), `searchCustomNodes({ query, limit? })`
  - `ToolRouter`: `listCoreTools()`, `invokeTool(name, params, caller)`, `getActivityLog(limit?)`, `getConnectedAgents()`, `getHealthSnapshot()`, `getDetailedStatusSnapshot()`

- [ ] **Step 1: Write failing tests for ComfyUI client, market clients, and 32-tool router**
  In `packages/mcp-server/tests/router-and-clients.test.ts`:
  - Spin up local mock HTTP servers for ComfyUI, HuggingFace, Civitai (including a 429/401 degradation test), and ComfyUI-Manager custom-node registry.
  - Verify `ComfyApiClient` rejects SSRF non-loopback `comfy_url` and blocks HTTP redirects.
  - Verify `comfy_node_info` bounds result count; `comfy_upload_image` sends valid `multipart/form-data`.
  - Verify `kano_search_models` normalizes HuggingFace & Civitai results and degrades gracefully when Civitai requires an API key or times out (returning partial results + warning instead of crashing).
  - Verify `canvas_screenshot` saves PNG base64 to temp directory (`os.tmpdir()/kano-agent-bridge-screenshots/`) and returns `{ path, width, height, mode }`.
  - Verify `ToolRouter` dispatches all 32 core tools + dynamic custom tools via `bridge_custom_tools`, enforces `SecurityGuard` (including `BRIDGE_UNPAIRED` when daemon is unpaired), validates params with `zod`, tracks connected agent sessions, and caps activity ring buffer at 500 entries.

- [ ] **Step 2: Run tests to verify failure**
  Run: `npm.cmd test --workspace=kano-agent-bridge-mcp`
  Expected: FAIL.

- [ ] **Step 3: Implement `comfy-client.ts`, `market-client.ts`, and `router.ts`**
  Dynamically resolve ComfyUI `webUrl` from explicit param → active Canvas `comfyUrl` → Kano running ComfyUI session `webUrl` → fallback `http://127.0.0.1:8188`, validating EVERY candidate through `assertAllowedComfyUrl`.

- [ ] **Step 4: Run tests to verify pass**
  Run: `npm.cmd test --workspace=kano-agent-bridge-mcp`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```powershell
  git add packages/mcp-server/src/comfy-client.ts packages/mcp-server/src/market-client.ts packages/mcp-server/src/router.ts packages/mcp-server/tests/router-and-clients.test.ts
  git commit -m "feat(mcp-server): implement SSRF-safe ComfyUI client, resilient market search, and 32-tool router"
  ```

---

### Task 5: MCP Streamable HTTP Server, Universal HTTP Tool API & `--stdio` Proxy (`packages/mcp-server`)

**Files:**
- Create: `packages/mcp-server/src/mcp-handler.ts`, `src/http-server.ts`, `src/stdio-proxy.ts`, `src/cli.ts`, `src/index.ts`
- Test: `packages/mcp-server/tests/server-and-stdio.test.ts`

**Interfaces:**
- Consumes: Task 1, Task 3, Task 4
- Produces:
  - `startBridgeServer(config: BridgeRuntimeConfig): Promise<{ server, port, close(), router, kanoHub, canvasHub }>`
  - Authenticated `POST /bridge/kano/rotate-tokens` endpoint allowing Kano plugin (authenticated with OLD `masterToken`) to atomically rotate `masterToken`/`canvasToken`, save `config.json`, and drop stale sockets
  - `ensureDaemonAndProxyStdio(config, options?)` (uses exclusive lock file `wx` + retry convergence)
  - Executable CLI bin `kano-agent-bridge-mcp` (`packages/mcp-server/dist/cli.js`)

- [ ] **Step 1: Write failing integration tests (including Review Focus #2, #4, #5)**
  In `packages/mcp-server/tests/server-and-stdio.test.ts`:
  - `test_mcp_streamable_http_session_lifecycle_and_rest_endpoints`: Starts server on `port: 0`, connects `@modelcontextprotocol/sdk` `StreamableHTTPClientTransport` to `/mcp` with `Authorization: Bearer <masterToken>`, checks `listTools()` (32 core tools), calls `kano_get_status`, tests `Mcp-Session-Id` + `DELETE /mcp` clean session termination; verifies `GET /api/v1/health` returns ONLY `{ ok, version, paired }`, and `GET /api/v1/tools`, `/api/v1/openapi.json`, `/api/v1/openai-tools.json`, `POST /api/v1/tools/kano_get_status` all succeed with `masterToken`.
  - `test_security_enforcement_and_token_rotation_over_http_ws` (**Review Focus #2 & #4**): Verifies `401` on missing/`canvasToken` at `/mcp` and `/api/v1/tools`, `403` on bad `Host` and foreign `/bridge/canvas` `Origin`, `413` on >2 MiB JSON body; then calls `POST /bridge/kano/rotate-tokens` and verifies old `masterToken` immediately gets `401` while new `masterToken` succeeds!
  - `test_concurrent_stdio_proxy_atomic_lock_convergence` (**Review Focus #5**): Spawns two concurrent `ensureDaemonAndProxyStdio` calls targeting the same ephemeral port & temp config dir with Kano-provided tokens; asserts atomic lock prevents conflicting config writes, only one daemon survives (no `EADDRINUSE` crash), and both clients invoke `kano_get_status` successfully.

- [ ] **Step 2: Run tests to verify failure**
  Run: `npm.cmd test --workspace=kano-agent-bridge-mcp`
  Expected: FAIL.

- [ ] **Step 3: Implement `mcp-handler.ts`, `http-server.ts`, `stdio-proxy.ts`, `cli.ts`, and build script**
  - Enforce 2 MiB JSON body limit on HTTP routes and `maxPayload` (2 MiB / 16 MiB) on WS servers.
  - Implement atomic file lock (`fs.openSync(lockPath, 'wx')` with stale-lock cleanup > 15s) in `stdio-proxy.ts` before spawning daemon & writing `config.json`.
  - Add `#!/usr/bin/env node` shebang and `bin: { "kano-agent-bridge-mcp": "./dist/cli.js" }` in `packages/mcp-server/package.json`.

- [ ] **Step 4: Run full `mcp-server` test suite and build**
  Run: `npm.cmd test --workspace=kano-agent-bridge-mcp` and `npm.cmd run build --workspace=kano-agent-bridge-mcp`
  Expected: PASS and `dist/cli.js` built cleanly.

- [ ] **Step 5: Commit**
  ```powershell
  git add packages/mcp-server
  git commit -m "feat(mcp-server): add Streamable HTTP MCP, universal REST/OpenAPI API, token rotation, and stdio lock proxy"
  ```

---

### Task 6: Kano Plugin Core — Marketplace Scaffold, SSOT Dual-Token Store, TOCTOU-Safe Policy Gate & Launch Participant (`packages/kano-plugin`)

**Files:**
- Create: `packages/kano-plugin/package.json`, `plugin.json`, `vite.config.ts`, `tailwind.config.js`, `tsconfig.json`, `vitest.config.ts`, `src/style.css`
- Create: `packages/kano-plugin/src/state/bridge-store.ts`, `src/core/policy-gate.ts`, `src/core/launch-overrides.ts`, `src/core/service.ts`
- Test: `packages/kano-plugin/tests/core.test.ts`

**Interfaces:**
- Consumes: `@syncshio/kano-plugin-sdk`, `@kano-agent-bridge/protocol`
- Produces:
  - `createBridgeStore(api: PluginApi)`: SSOT reactive store for `port`, `masterToken`, `canvasToken`, `paused`, `policy`, `allowNoAuth`, `bridgeConnected`, `canvasConnected`, `connectedAgents`, `activityLog`, `launchOverrides`, `needsAgentReconfig`, `init()`, `rotateTokens()`, `setPaused()`, `setPolicy()`, `setLaunchOverrides()`
  - `evaluateAndConfirmPolicy(api, store, tool, params, caller): Promise<void>` (re-checks `store.paused` & connection state AFTER `api.ui.confirm()` to eliminate TOCTOU!)
  - `createLaunchOverridesParticipant(store): PluginLaunchParticipant`
  - `AgentBridgeServiceToken` (`defineService('kano:agent-bridge')`) & `createAgentBridgeService(store)`

- [ ] **Step 1: Scaffold marketplace-compliant `packages/kano-plugin` & write failing tests (including Review Focus #3 & #4)**
  - Ensure `package.json` has NO `dependencies`/`optionalDependencies`, `peerDependencies: { "vue": "^3.4.0" }`, `kano: { manifest: "plugin.json" }`, `version: "0.1.0"` synced with `plugin.json`.
  - Write `packages/kano-plugin/tests/core.test.ts` using `createMockPluginApi`:
    - `test_first_activation_mints_distinct_ssot_tokens`: Verifies `store.init()` generates two distinct 64-hex tokens (`masterToken`, `canvasToken`), persists them in `api.storage`, and reloads them deterministically on re-activation.
    - `test_policy_gate_eliminates_toctou_when_paused_during_confirm` (**Review Focus #3**): Starts `evaluateAndConfirmPolicy` for a `confirm`-policy tool; while `api.ui.confirm()` promise is pending, flips `store.paused = true`, then resolves confirm with `true`; asserts `evaluateAndConfirmPolicy` STILL rejects with `BRIDGE_PAUSED`! Also verifies deny, timeout (60s → `USER_DENIED`), and `allow`.
    - `test_launch_participant_merges_and_removes_args_and_env`: Verifies `afterCompile` appends `extraArgs`, removes `removeArgs`, merges `env`, and logs overrides.
    - `test_cross_plugin_service_register_and_dispose`: Registers a custom tool via `AgentBridgeService`, verifies it appears in dynamic registry (distinct from 32 static core tools), invokes it, disposes token, and verifies cleanup.

- [ ] **Step 2: Run tests to verify failure**
  Run: `npm.cmd test --workspace=kano-plugin-agent-bridge`
  Expected: FAIL.

- [ ] **Step 3: Implement `bridge-store.ts`, `policy-gate.ts`, `launch-overrides.ts`, and `service.ts`**
  Zero `api.rpc`; all timers/watchers registered with `api.onDispose()`.

- [ ] **Step 4: Run tests to verify pass**
  Run: `npm.cmd test --workspace=kano-plugin-agent-bridge`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```powershell
  git add packages/kano-plugin
  git commit -m "feat(kano-plugin): scaffold marketplace plugin with SSOT dual-token store, TOCTOU-safe policy gate, and launch overrides"
  ```

---

### Task 7: Kano Plugin Executors, 1A Node Installer, Versioned Canvas Deployer/Uninstaller & WS Client (`packages/kano-plugin`)

**Files:**
- Create: `packages/kano-plugin/src/core/kano-executors.ts`, `src/core/canvas-installer.ts`, `src/core/bridge-client.ts`
- Test: `packages/kano-plugin/tests/executors-and-bridge.test.ts`

**Interfaces:**
- Consumes: Task 2 built artifacts (`__init__.py` & `web/kano_agent_canvas.js` via Vite `?raw` import), Task 6 (`bridge-store`, `policy-gate`, `service`)
- Produces:
  - `executeKanoTool(api, store, tool, params, caller): Promise<unknown>` (all Kano-side executors + `bridge_custom_tools`)
  - `getCanvasBridgeInstallStatus(api, appId)` (reads `manifest.json` version), `installOrUpdateCanvasBridge(api, appId, store)`, `uninstallCanvasBridge(api, appId)`, `syncCanvasBridgeConfig(api, store)`
  - `startKanoBridgeClient(api, store): { stop(), reconnectNow(), pushStateNow(), rotateTokensAndSync() }`

- [ ] **Step 1: Write failing tests (including Review Focus #3 & #4)**
  In `packages/kano-plugin/tests/executors-and-bridge.test.ts`:
  - `test_apps_and_logs_use_sessions_api_not_owned_runtime`: Verifies `kano_list_apps` and `kano_get_app_logs` use `api.sessions.launch.get(appId)` (never `api.apps.getRuntime`) and cap logs at 200 lines.
  - `test_download_model_blocks_path_traversal` (**Review Focus #2**): Passing `directory: "../../Windows"` to `kano_download_model` throws `PATH_FORBIDDEN`.
  - `test_1a_extension_installer_never_executes_install_py` (**Review Focus #4**): Mocks `api.git.clone`, `api.fs.exists` returning `true` for `requirements.txt` and `install.py`, `api.python.getAppEnvironment`, `api.python.installWithArgs`; verifies `requirements.txt` installs, `install.py` is NEVER executed, and result returns `hasInstallScript: true` + `installScriptPath` + user guidance warning.
  - `test_canvas_installer_version_manifest_scoped_token_and_uninstall`: Verifies `installOrUpdateCanvasBridge` writes `__init__.py`, `web/kano_agent_canvas.js`, `manifest.json` (version), and `bridge_config.json` (ONLY `bridgeUrl` + `canvasToken`, NEVER `masterToken`), reports `up-to-date` / `outdated`, and `uninstallCanvasBridge` cleanly removes `kano-agent-canvas/`.
  - `test_rotate_tokens_revokes_old_and_syncs_config` (**Review Focus #4**): Calling `rotateTokensAndSync()` sends `POST /bridge/kano/rotate-tokens` with OLD `masterToken`, rewrites `bridge_config.json` for installed ComfyUI apps, updates store tokens, flags `needsAgentReconfig: true`, and reconnects WS with NEW `masterToken`.
  - `test_bridge_client_ws_downstream_post_reply_and_pause` (**Review Focus #3**): Simulates incoming WS `invoke`, checks policy gate, sends `POST /bridge/kano/reply`, and returns `BRIDGE_PAUSED` when paused.

- [ ] **Step 2: Run tests to verify failure**
  Run: `npm.cmd test --workspace=kano-plugin-agent-bridge`
  Expected: FAIL.

- [ ] **Step 3: Implement `kano-executors.ts`, `canvas-installer.ts`, and `bridge-client.ts`**
  - Validate every filesystem write path (`kano_download_model`, `kano_extensions(install)`, `canvas-installer`) against ComfyUI `app.path` to prevent traversal.
  - Support `kano_extensions(install)` optional `use_manager: true` coordination when ComfyUI-Manager is running, defaulting to 1A public `api.git.clone` + `api.python.installWithArgs`.
  - `bridge-client.ts`: `api.http.websocket()` downstream listener + `api.http.postJson()` reply/state sender with exponential backoff (1s → 15s), clean `AbortController` teardown via `api.onDispose()`, and `rotateTokensAndSync()`.

- [ ] **Step 4: Run tests to verify pass**
  Run: `npm.cmd test --workspace=kano-plugin-agent-bridge`
  Expected: PASS.

- [ ] **Step 5: Commit**
  ```powershell
  git add packages/kano-plugin/src/core packages/kano-plugin/tests/executors-and-bridge.test.ts
  git commit -m "feat(kano-plugin): implement Kano executors, 1A node installer, versioned canvas deployer, and WS client"
  ```

---

### Task 8: Kano Plugin UI, Entry Wiring & Marketplace Compliance Verification (`packages/kano-plugin`)

**Files:**
- Create: `packages/kano-plugin/src/components/TitlebarStatusPill.vue`
- Create: `packages/kano-plugin/src/components/OverviewTab.vue`
- Create: `packages/kano-plugin/src/components/ConnectAgentsTab.vue`
- Create: `packages/kano-plugin/src/components/PermissionsTab.vue`
- Create: `packages/kano-plugin/src/components/ActivityLogTab.vue`
- Create: `packages/kano-plugin/src/AgentBridgePage.vue`, `src/entry.ts`
- Test: `packages/kano-plugin/tests/ui.test.ts`

**Interfaces:**
- Consumes: Task 6, Task 7, `@syncshio/kano-plugin-sdk/host`, `@syncshio/kano-plugin-sdk/tailwind`
- Produces: Complete Kano plugin entry `dist/entry.js`, `dist/style.css`, and marketplace-verified `.tgz` archive passing `npx kano-plugin check --dist`.

- [ ] **Step 1: Write failing Vue component tests using `@syncshio/kano-plugin-sdk/testing`**
  In `packages/kano-plugin/tests/ui.test.ts`:
  - `test_titlebar_pill_toggles_pause_state`: Mounts `TitlebarStatusPill`, clicks pause toggle, verifies `store.paused` flips and UI badge updates to `"已暂停"`.
  - `test_overview_installs_updates_and_uninstalls_canvas_bridge_and_shows_daemon_guide`: Verifies one-click install/update/uninstall of `kano-agent-canvas` + visible daemon startup command & "检测连接" button when bridge is disconnected.
  - `test_connect_agents_switches_local_and_npx_modes_and_rotates_token`: Verifies Antigravity / DeepSeek(`dsh`) / WorkBuddy / Claude/Cursor / Generic MCP / HTTP API configs render with current port & `masterToken`, mode toggle works, and token rotation triggers `rotateTokensAndSync` + shows re-copy notice banner.
  - `test_permissions_tab_updates_policy_and_clears_launch_overrides`: Updates `install_extension` policy and clears ComfyUI launch overrides.

- [ ] **Step 2: Run tests to verify failure**
  Run: `npm.cmd test --workspace=kano-plugin-agent-bridge`
  Expected: FAIL.

- [ ] **Step 3: Implement all Vue 3 components and `src/entry.ts`**
  - Use `kanoTailwindPreset` (`--kano-*` tokens) for native dark/light theme parity.
  - Register `titlebar:status` slot, sidebar `page` (`id: 'agent-bridge'`), command palette actions, `launchParticipant`, `AgentBridgeServiceToken`, and `bridgeClient` with `api.onDispose()`.

- [ ] **Step 4: Run tests, typecheck, build, `kano-plugin check --dist`, and `kano-plugin pack`**
  Run:
  - `npm.cmd test --workspace=kano-plugin-agent-bridge`
  - `npm.cmd run typecheck --workspace=kano-plugin-agent-bridge`
  - `npm.cmd run build --workspace=kano-plugin-agent-bridge`
  - `npx.cmd kano-plugin check --dist` (inside `packages/kano-plugin`)
  - `npx.cmd kano-plugin pack` (inside `packages/kano-plugin`)
  Expected: All tests pass, `check --dist` reports 0 errors (zero `api.rpc`, zero `dependencies`, bundle size within limit), `.tgz` created cleanly!

- [ ] **Step 5: Commit**
  ```powershell
  git add packages/kano-plugin
  git commit -m "feat(kano-plugin): complete UI console, titlebar status pill, and marketplace packaging"
  ```

---

### Task 9: Local Deployment, Multi-Agent Integration & Real E2E Verification

**Files:**
- Create: `e:\kano-agent-bridge\README.md`, `e:\kano-agent-bridge\scripts\verify-e2e.mjs` (parameterized via `KANO_BRIDGE_PORT`, `KANO_BRIDGE_TOKEN`, `COMFYUI_HOME`, `E2E_WORKFLOW` env vars — zero hardcoded user paths!)
- Local machine runtime setup (outside repo, backed up before edit):
  - Mount `packages/kano-plugin` into local Kano 1.0.5 via Developer Mode & deploy `kano-agent-canvas` via Kano plugin's one-click installer
  - Wire local MCP configs for Antigravity, DeepSeek Harness (`dsh`), and WorkBuddy

**Interfaces:**
- Consumes: Built `kano-agent-bridge-mcp`, built `kano-plugin-agent-bridge`, live Kano + ComfyUI instance
- Produces: Running, verified local deployment across Kano, ComfyUI live canvas, Antigravity, DeepSeek (`dsh`), and WorkBuddy.

- [ ] **Step 1: Run full monorepo build and automated test suite**
  Run: `npm.cmd run build --workspaces` and `npm.cmd test --workspaces`
  Expected: Every workspace builds and passes with 0 failures.

- [ ] **Step 2: Mount plugin into local Kano, pair daemon via SSOT tokens & deploy ComfyUI canvas bridge**
  - Enable/verify Kano Developer Mode and link `e:\kano-agent-bridge\packages\kano-plugin` (or import `.tgz`).
  - Copy Kano plugin's SSOT tokens & start local Bridge daemon (`node e:\kano-agent-bridge\packages\mcp-server\dist\cli.js`), verifying `test_daemon_and_plugin_share_single_token_source` against real Kano.
  - Click one-click install in Kano plugin to deploy `kano-agent-canvas` into local ComfyUI `custom_nodes/kano-agent-canvas/` and verify `Kano.AgentCanvasBridge` connects from Kano's embedded WebUI tab.

- [ ] **Step 3: Execute live E2E verification (`scripts/verify-e2e.mjs`)**
  Run against live Kano + active ComfyUI canvas (non-destructive, restoring edited text via undo/restore):
  1. `kano_get_status`, `kano_list_apps`, `kano_get_hardware`, `kano_list_models`, `kano_gallery(query, limit=3)`.
  2. `canvas_status`, `canvas_outline(limit=25)`, `canvas_inspect_node` on prompt node and custom DOM UI node.
  3. `canvas_set_widgets` (temporary test value → verify live change → restore original value) + `canvas_screenshot` confirming non-blank PNG capturing DOM widgets.
  4. Universal HTTP Tool API (`GET /api/v1/health`, `/api/v1/openapi.json`, `/api/v1/openai-tools.json`) & `--stdio` proxy smoke check.
  5. Pause switch test: toggle Pause → confirm mutating call returns `BRIDGE_PAUSED` → resume.

- [ ] **Step 4: Wire local Antigravity, DeepSeek Harness (`dsh`), and WorkBuddy MCP configs**
  Inspect actual local config paths for Antigravity, `dsh`, and WorkBuddy; back up each file before editing; register `kano-agent-bridge` MCP entry and verify config validity (e.g., `dsh --profile web --dump-config` where available).

- [ ] **Step 5: Write `README.md` (Marketplace, Node.js ≥ 22 Prerequisite & Universal Agent Onboarding Guide) and commit**
  ```powershell
  git add README.md scripts/verify-e2e.mjs
  git commit -m "docs: add marketplace README and parameterized E2E verification script"
  ```

---

### Task 10 (Optional Post-Verification Release): GitHub Repository Creation & Publishing

*Decoupled from core delivery: executed ONLY after Task 9 local E2E and `.tgz` marketplace checks fully pass and user confirms repository name & visibility.*

**Files:**
- Modify: `e:\kano-agent-bridge\package.json`, `packages\kano-plugin\package.json`, `packages\kano-plugin\plugin.json`, `packages\mcp-server\package.json`, `README.md` (backfill real GitHub `repository` & `homepage` URLs)

- [ ] **Step 1: Confirm repo name (default `kano-agent-bridge`) & public visibility with user**
- [ ] **Step 2: Create GitHub repository via `antigravity-chrome` on user's logged-in GitHub (with manual / `gh repo create` fallback if unavailable)**
  Capture exact repository URL (`https://github.com/<user>/kano-agent-bridge`).
- [ ] **Step 3: Backfill `homepage` & `repository` metadata, re-run full test suite + `kano-plugin check --dist` + `pack`, and push `main`**
  Expected: Public repo live on GitHub, all tests & final `.tgz` marketplace archive verified clean.
