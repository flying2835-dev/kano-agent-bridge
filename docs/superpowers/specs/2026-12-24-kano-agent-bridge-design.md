# Kano Agent Bridge — 架构设计文档（定稿）

- **日期**: 2026-12-24
- **作者**: `flying`
- **状态**: 待用户最终确认（确认后进入实施计划与开发）
- **目标工作区**: `e:\kano-agent-bridge\`
- **永久插件标识**: `plugin.json` `id: "agent-bridge"`；Kano 插件包 `kano-plugin-agent-bridge`；本地桥接 CLI 包 `kano-agent-bridge-mcp`；ComfyUI 画布扩展目录 `kano-agent-canvas`（注册名 `Kano.AgentCanvasBridge`）
- **本轮交付范围**: 完整三件套开发 + 通过 `kano-plugin check --dist` 市场合规校验 + 打出可发布 `.tgz` 包 + 本机接入 Antigravity / DeepSeek(`dsh`) / WorkBuddy 实测跑通；**本地全链路验证通过后**，再在用户已登录的 Chrome 中协助发布至 GitHub 仓库并回填仓库地址。

---

## 1. 背景与意图（Intent & Why）

用户使用 **Kano** 启动并管理 ComfyUI，并在 Kano 内嵌的 **WebUI** 页签中操作复杂工作流（例如含 138 个节点、`UIL_SmartLoRA_UI` 自定义前端交互面板与 Nodes 2.0 自由画框的 `Universal_Image_Lab_V8_7_Full`）。

目标是通过一套符合 **Kano 扩展市场规范** 的插件与本地桥接架构，让用户现有的外部 AI Agent（**Antigravity**、**DeepSeek Harness (`dsh`)**、**WorkBuddy**）以及未来从扩展市场下载本插件的其他用户的**任意 Agent**，像浏览器插件操控 Chrome 一样直接操控 **Kano 启动器** 及其内部的 **ComfyUI 活画布、节点扩展、模型下载、启动参数与输出图库**。

---

## 2. 目标、非目标与反目标

### 2.1 目标（Goals）
1. **Kano 启动器全链路管控**（严格使用 `@syncshio/kano-plugin-sdk` 官方公开门面，零 `api.rpc`）：
   - 应用发现、启停/重启、切换 Kano 页签（`webui`/`models`/`extensions`/`gallery`/`workflows`/`config`）、读取实时运行会话状态与日志（`api.sessions.launch.get`）。
   - 通过官方 `PluginLaunchParticipant`（`launchPipeline` 权限）为 ComfyUI 注入可持久化、可一键清除的「附加启动参数 / 环境变量覆盖」。
   - 读取实时 CPU / 内存 / GPU 显存、利用率与温度（`api.system.getSnapshot`）。
   - 本地模型列表查询（`api.models.list`）、在线检索 HuggingFace / Civitai 模型、并推入 **Kano 原生断点续传下载器**（`api.downloads.enqueue` / `list`）。
   - ComfyUI 节点扩展管理：市场检索（ComfyUI Registry / Manager 源）、已装扫描、启停（`api.extensions.toggle`）、以及通过公开 `api.git.clone` + `api.python.getAppEnvironment` + `api.python.installWithArgs` 安装节点及 `requirements.txt`（检测到 `install.py` 时默认不自动执行，向用户清晰提示或交由运行中的 ComfyUI-Manager 协同处理）。
   - 输出图库检索、生成参数与工作流元数据读取、收藏与标签管理（`api.gallery`）。
2. **Kano 内嵌 WebUI 活画布实时操控**：
   - 在 Kano 的 `WebUI` 页签中直接读写活跃的 ComfyUI 画布；提供按分组/标题/类型过滤的低 Token 摘要视图与按需节点详查（适配 100+ 节点大型工作流）。
   - 批量设置 widget 时严格包裹 `graph.beforeChange()` → `w.value = v; w.callback?.(v)` → `afterChange()` → `change()` → `setDirtyCanvas(true, true)`，完整兼容 `UIL_SmartLoRA_UI` 等自定义前端组件与原生 `Ctrl+Z` 撤销。
   - 安全点击自定义 DOM 控件内按钮/选项（固定白名单，零 `eval`），并支持合成 DOM 叠层 + LiteGraph `<canvas>` 的可视化截图。
   - 增删/移动/连线/静音/绕过节点、子图（Nodes 2.0 Subgraph）进入与检查、工作流列表/打开/加载/保存、点击运行并监听实时进度与报错、无画布时的 ComfyUI REST API 兜底（上传参考图、查节点定义、提交 API 工作流、取回成品图）。
3. **面向市场用户的通用 Agent 接入接口**：
   - 单一本地回环守护进程同时提供：**标准 MCP Streamable HTTP**（多 Agent 并发）、**MCP `--stdio` 自动代理**、以及 **通用 HTTP Tool API + OpenAPI 3.1 + OpenAI Function Calling Tools JSON 导出**。
   - Kano 插件内内置 **一键安装/更新 ComfyUI 画布桥**（自动写入选中 ComfyUI 的 `custom_nodes/kano-agent-canvas/`）与 **接入 Agent 配置中心**（Antigravity、DeepSeek `dsh`、WorkBuddy、Claude/Cursor、通用 MCP 与 HTTP API）。
   - 通过 `api.services.provide(AgentBridgeServiceToken, ...)` 暴露跨插件服务接口，允许其他 Kano 插件向外部 Agent 动态注册扩展工具。
4. **严格本地安全与可控性**：仅绑定 `127.0.0.1`、双 Token 权限隔离、Kano 顶栏一键暂停总开关、高危操作支持「需确认 / 全自动 / 禁用」分级策略。

### 2.2 非目标（Non-Goals）
- **不静默安装/卸载 Kano 桌面商店自身插件**：`@syncshio/kano-plugin-sdk` 未向第三方插件开放此特权接口（仅控制 ComfyUI 扩展与模型下载，并可引导打开 Kano 市场页）。
- **v1 不开放局域网或公网远程访问**：严格限定 `127.0.0.1` 回环通信。
- **不在 Kano 内自建 LLM 对话窗口**：外部 Agent 作为大脑，Kano 作为安全受控的执行宿主。

### 2.3 反目标（Anti-Goals）
- 倾倒 100+ 节点原始 LiteGraph JSON 撑爆 Agent 上下文。
- 绕过 `widget.callback` 或图变更事务导致 `UIL_SmartLoRA_UI` 失同步或破坏 `Ctrl+Z`。
- 在画布扩展中暴露 `eval` 或任意 JS 执行接口。
- 通过 ComfyUI HTTP 接口泄露主控 Bearer Token。
- 使用 `api.rpc`、运行时 `dependencies` 或硬编码个人路径（如 `E:\ComfyUI`）导致无法上架 Kano 市场。

---

## 3. 约束与合规要求（Constraints）

- **宿主与 SDK**：Kano `^1.0.5`，`@syncshio/kano-plugin-sdk` `^1.5.0`（`manifestVersion: 1`）。
- **市场包硬性约束（`kano-plugin check --dist` 校验项）**：
  - `kano-plugin/package.json` 省略 `dependencies` 与 `optionalDependencies`，`peerDependencies` 仅声明 `vue: "^3.4.0"`；共享协议与工具库全部置于 `devDependencies` 由 Vite 打包进 `dist/`。
  - `plugin.json` `permissions` 声明（全部为官方公开权限）：
    ```json
    {
      "storage": true,
      "http": true,
      "fs": ["read", "write"],
      "git": true,
      "python": true,
      "launchPipeline": true,
      "systemMetrics": true,
      "gallery": true,
      "shell": ["openExternal", "openFolder", "showItemInFolder"]
    }
    ```
  - 严禁调用 `api.rpc`；所有路径通过 `api.apps.list('comfyui')`、`api.python.getAppEnvironment(appId)`、`api.sessions.launch.get(appId)` 动态获取。
- **跨插件权限边界应对**（已对照 SDK `1.5.1` 与本地 Kano 运行时验证）：
  - `api.apps.getRuntime` / `getParams` / `setParam` 与 `api.extensions.installBatch` 受跨插件归属校验限制，**一律不使用**；改用完全开放的 `api.sessions.launch.get(appId)`、`PluginLaunchParticipant.afterCompile`、`api.extensions.toggle`、`api.git.clone` + `api.python.getAppEnvironment` + `api.python.installWithArgs`。
- **与已有扩展共存**：独立默认端口 **`19527`**（避开 `comfyui-agent-panel` 的 `9199`/`9180`），独立节点目录 `kano-agent-canvas` 与扩展名 `Kano.AgentCanvasBridge`。
- **运行环境**：Node.js ≥ 22（本机已验证 `v24.20.0`），脚本与文档兼容 Windows（`node` / `npx.cmd`）与 macOS/Linux。

---

## 4. 技术路线对比（Approaches）

| 方案 | 说明 | 优劣权衡 | 结论 |
| :--- | :--- | :--- | :--- |
| **路线 1：统一自研三件套（`Kano Agent Bridge`）** | 自研 Kano 插件 + 统一本地 MCP/HTTP Bridge + 专属 ComfyUI 画布桥扩展 | 单一端点同时服务多 Agent；完整闭环打通 Kano 与活画布；针对 `UIL_SmartLoRA_UI` 和 Nodes 2.0 定制优化；可直接发布 Kano 市场与 npm | **已选定** |
| 路线 2：Kano 插件 + 社区 `comfyui-mcp` 混合 | 自研 Kano 侧插件，ComfyUI 侧挂接 `artokun/comfyui-mcp` | 需维护两套割裂 MCP；`comfyui-agent-panel` 强绑定自带 Claude/Codex 编排器，难以让 Antigravity/DeepSeek/WorkBuddy 统一接管画布 | 放弃 |
| 路线 3：纯现成 ComfyUI MCP（无 Kano 插件） | 仅配置 `comfy-mcp` / `comfyui-mcp` | 无法操控 Kano 启停、启动参数覆盖、显存监控、下载器、扩展与图库，也无法上架 Kano 市场 | 放弃 |

---

## 5. 系统架构与核心通信协议

```mermaid
flowchart LR
    subgraph Agents["外部 AI Agents（多端并发共享同一桥接）"]
        A1["Antigravity (MCP HTTP / stdio)"]
        A2["DeepSeek Harness dsh (MCP HTTP / stdio)"]
        A3["WorkBuddy (MCP HTTP / stdio)"]
        A4["其他市场用户的任意 Agent (MCP / HTTP REST / OpenAI Tools)"]
    end

    subgraph Bridge["① 本地 MCP Bridge 守护进程 (127.0.0.1:19527)"]
        MCP["MCP Streamable HTTP (/mcp)\n+ --stdio 自动代理模式"]
        REST["通用 HTTP Tool API\n(/api/v1/tools, openapi.json, openai-tools.json)"]
        Router["工具路由 / 会话注册表 / 权限与离线门控"]
    end

    subgraph Kano["② Kano 插件 (kano-plugin-agent-bridge, id: agent-bridge)"]
        UI["顶栏状态灯 + 侧边栏控制台\n(总览 / 接入 Agent / 权限与覆盖参数 / 活动日志)"]
        Policy["总暂停开关 + 分级确认门控 (api.ui.confirm)"]
        LP["PluginLaunchParticipant\n(afterCompile 注入启动参数覆盖)"]
        KanoAPI["官方 PluginApi\n(apps/sessions/system/models/downloads/git/python/extensions/gallery/fs)"]
        Svc["跨插件服务 defineService('kano:agent-bridge')"]
    end

    subgraph Comfy["ComfyUI 实例（动态发现路径与 webUrl）"]
        Canvas["③ 画布桥扩展 (kano-agent-canvas)\n单文件自包含 JS，自动运行在 Kano WebUI 内"]
        RestAPI["ComfyUI 原生 REST/WS API\n(/object_info /upload/image /prompt /history /view)"]
    end

    A1 & A2 & A3 & A4 <--> MCP & REST
    MCP & REST <--> Router
    Router -- "WS /bridge/kano (masterToken)\n下行指令" --> Policy
    Policy -- "POST /bridge/kano/reply & /state\n上行回报" --> Router
    Policy --> KanoAPI & LP
    UI --- Policy & LP
    Svc --- Router
    Router <== "WS /bridge/canvas (canvasToken)\n双向全双工" ==> Canvas
    Router <--> RestAPI
```

### 5.1 仓库与包结构（`e:\kano-agent-bridge\`）

| 目录 | 包名 | 职责 |
| :--- | :--- | :--- |
| `packages/protocol/` | `@kano-agent-bridge/protocol`（内部共享） | 桥接协议信封、32 个工具 Schema、错误码、权限分类、多 Agent 配置模板生成器（纯 TS 无运行时依赖） |
| `packages/comfyui-canvas-bridge/` | `kano-agent-canvas` | ComfyUI 自定义节点：`__init__.py`（注册 `WEB_DIRECTORY` 与 `/kano-agent-bridge/config` 路由，零第三方 Python 依赖）+ 经 Vite/esbuild 打包的单文件自包含 `web/kano_agent_canvas.js`（内联至 `kano-plugin` 供一键部署） |
| `packages/mcp-server/` | `kano-agent-bridge-mcp` | 本地守护进程 CLI：MCP Streamable HTTP + `--stdio` 自动代理转发器 + 通用 HTTP Tool API / OpenAPI / OpenAI Tools + ComfyUI 后端 API / HuggingFace / Civitai / Registry 检索客户端 |
| `packages/kano-plugin/` | `kano-plugin-agent-bridge` | Kano 市场插件（`id: "agent-bridge"`，Vue 3 + `kanoTailwindPreset`），实现 Kano 侧桥接执行、安全门控、启动参数覆盖管道、一键装画布桥、接入配置中心与跨插件服务 |

### 5.2 凭证来源、首次配对与双 Token 隔离（`[设计决策 / Builder Call]`）

为彻底避免「未启动 Bridge 先装画布桥」的鸡生蛋问题、跨平台 `~` 路径限制以及 `--enable-cors-header` 泄露主控权限，采用 **Kano 插件优先（Kano-plugin-first）+ 双 Token 隔离**：

1. **双 Token 自动签发**：
   - Kano 插件首次激活时，自动生成并持久化两把独立的 256-bit 随机 Token（存储于 `api.storage`）及默认端口 `19527`（存储于 `api.settings`）：
     - **`masterToken`**：仅用于 `/mcp`、`/api/v1/*`、`/bridge/kano`（Kano 控制面与 Agent 接入面），**绝不写入 ComfyUI 目录或暴露给浏览器**。
     - **`canvasToken`**：严格限定仅允许注册 `/bridge/canvas` WebSocket，无权访问 `/mcp`、`/api/v1/*` 或 `/bridge/kano`。
   - 支持在 Kano 侧边栏一键轮换 Token（轮换后自动同步更新已安装画布桥的 `bridge_config.json` 与配置模板）。
2. **零配置启动与同步**：
   - 用户点击 Kano 插件里的 **「一键安装/更新画布桥到 ComfyUI」** 时，插件写入 `<comfyPath>/custom_nodes/kano-agent-canvas/` 并在同目录写入仅含 `{ "bridgeUrl": "ws://127.0.0.1:19527/bridge/canvas", "canvasToken": "<canvasToken>" }` 的 `bridge_config.json`。
   - 插件内「接入 Agent」页面生成的 Bridge 启动命令 / `--stdio` 配置模板会自动携带环境变量（`KANO_BRIDGE_PORT`、`KANO_BRIDGE_TOKEN`、`KANO_BRIDGE_CANVAS_TOKEN`），守护进程首次启动时直接采纳并写入 `~/.kano-agent-bridge/config.json`，实现 **装完即连通、零手动配对**。
   - 同时保留「配置模式切换」（**本地开发路径模式** vs **市场发布 `npx -y kano-agent-bridge-mcp` 模式**），确保本机开发验证与未来市场发布无缝衔接。

### 5.3 双向桥接传输协议

1. **Kano 插件 ⇄ Bridge（100% 官方门面）**：
   - 插件通过 `api.http.websocket({ url: "ws://127.0.0.1:<port>/bridge/kano", headers: { Authorization: "Bearer <masterToken>" } }, handlers, signal)` 建立下行指令通道，断线自动指数退避重连，停用时由 `api.onDispose()` 中止。
   - 收到 `{ type: "invoke", requestId, tool, params, caller, timeoutMs }` 后经安全门控执行，并通过 `api.http.postJson("http://127.0.0.1:<port>/bridge/kano/reply", ...)` 回传。
   - 状态变更与心跳通过 `POST /bridge/kano/state` 推送（包含应用列表、运行状态与 `webUrl`、暂停状态、权限策略、跨插件自定义工具列表）。
2. **ComfyUI 画布桥 ⇄ Bridge**：
   - `kano_agent_canvas.js` 请求同源 `GET /kano-agent-bridge/config` 获取 `bridgeUrl` 与 `canvasToken`，建立浏览器原生双向 `WebSocket`，并按 `canvasId` + `comfyUrl` + `workflowName` 注册（支持多页签/多实例）。
3. **单守护进程 + `--stdio` 自动代理**：
   - 守护进程持久化运行时信息到 `~/.kano-agent-bridge/config.json`（含 `pid`、`port`、`masterToken`、`canvasToken`）。
   - 当 Agent 以 `--stdio` 模式启动时，自动探测本机守护进程 `/api/v1/health`；未运行则以 detached 模式拉起同一守护进程并等待就绪，随后将 stdio MCP 消息透明转发至 `/mcp`（自动附带 `masterToken`）。

### 5.4 安全模型与离线姿态（`[设计决策 / Builder Call]`）

1. **回环与防劫持**：仅监听 `127.0.0.1`；强制校验 HTTP `Host` 为 `127.0.0.1:<port>` 或 `localhost:<port>`（防 DNS Rebinding）；`/bridge/canvas` 强制校验 `Origin` 仅允许 `http://127.0.0.1:*`、`http://localhost:*` 或空 Origin。
2. **Kano 离线时的安全姿态（Fail-Closed 默认策略）**：
   - 当 Kano 插件处于 **已暂停** 状态时，Bridge 拒绝所有修改与执行类工具（返回 `BRIDGE_PAUSED`）。
   - 当 Kano 插件 **未连接**（如 Kano 关闭或插件禁用）时，Bridge 默认对所有修改与执行类 `canvas_*` / `comfy_*` 工具采取 **Fail-Closed（返回 `KANO_DISCONNECTED`）**，仅允许只读状态检查，确保 Kano 的总开关与高危确认门控无法被绕过；高级用户如确需脱离 Kano 纯无头控制 ComfyUI，可显式传入 CLI 标志 `--allow-headless-without-kano` 放行。
3. **两级权限门控（Kano 侧执行）**：
   - **常规操作（默认 `allow`）**：状态/硬件/日志/模型/图库只读查询、画布读结构与检视节点、修改节点参数与点击控件、提交运行与中断、上传参考图、打标签收藏。
   - **高影响操作（默认 `confirm`，可在 Kano 侧边栏逐项切换为 `allow` 全自动或 `deny` 禁用）**：
     - `install_extension`：安装或启停 ComfyUI 节点扩展；
     - `download_model`：推入模型下载任务；
     - `app_lifecycle`：停止/重启应用、修改启动参数覆盖；
     - `destructive_file`：删除图库文件、清空整个画布（`canvas_workflow(clear)`）。
   - `confirm` 模式下由 Kano 弹出 `api.ui.confirm()` 明确展示「调用方 Agent + 操作摘要 + 目标对象」，用户拒绝或 60 秒超时返回 `USER_DENIED`。

### 5.5 节点安装、启动参数覆盖与活画布截图细节

1. **ComfyUI 节点安装（用户选定 1A）**：
   - 优先支持通过公开 `api.git.clone(repoUrl, "<comfyPath>/custom_nodes/<dirName>")` + `api.python.getAppEnvironment(appId)` + `api.python.installWithArgs` 安装 `requirements.txt`。
   - **安全规则**：若克隆后的仓库包含 `install.py`，默认**绝不自动执行**，在返回结果与 Kano 通知中明确标出 `hasInstallScript: true` 及路径，提示用户人工确认或使用运行中的 ComfyUI-Manager 处理。
   - 当检测到 ComfyUI 正在运行且内置 ComfyUI-Manager HTTP 接口可用时，支持在参数中可选协同调用 Manager 安装队列（默认走公开 Git + Python 路径，保持无 Manager 依赖）。
2. **ComfyUI 启动参数覆盖（用户选定 2A）**：
   - 插件注册 `api.contribute.launchParticipant({ id: 'agent-bridge-overrides', filter: { pluginIds: ['comfyui'] }, afterCompile })`。
   - `kano_launch_overrides` 工具读/写/清除本插件持久化存储中的 `{ extraArgs: string[], removeArgs: string[], env: Record<string, string> }`；每次通过 Kano 启动 ComfyUI 时，`afterCompile` 将覆盖项安全合并进 `draft.args` 与 `draft.env` 并输出可读日志。
   - Kano 侧边栏专门展示当前生效的启动参数覆盖列表并提供 **一键清空**，并明确标注「不修改 ComfyUI 原生配置表单」。
3. **Nodes 2.0 与 `UIL_SmartLoRA_UI` 活画布截图（`[设计决策 / Builder Call]`）**：
   - 鉴于 `UIL_SmartLoRA_UI` 使用 `addDOMWidget` HTML 叠层且 ComfyUI Nodes 2.0 以 Vue DOM 渲染节点，单纯 `<canvas>.toDataURL()` 会出现大面积空白。
   - `packages/comfyui-canvas-bridge/` 在构建期通过 Vite/esbuild 将轻量 DOM 截图库（`modern-screenshot`）打包进单一自包含文件 `web/kano_agent_canvas.js`，截取当前 ComfyUI 画布容器（自动合成 `<canvas>` 与 DOM 叠层），并在异常时自动降级为 `<canvas>.toDataURL()`；结构化节点交互始终以 `canvas_inspect_node` 的 widget + DOM 按钮清单为主，截图作为视觉校验辅助。对最终用户依然零外部 Python/运行时依赖。

---

## 6. 面向市场用户的通用 Agent 接入接口

1. **标准 MCP Streamable HTTP**：`http://127.0.0.1:<port>/mcp`（带 `Authorization: Bearer <masterToken>`），多 Agent 并发直连首选。
2. **标准 MCP `stdio`**：`kano-agent-bridge-mcp --stdio`（发布后 `npx -y kano-agent-bridge-mcp --stdio`），透明代理到单守护进程。
3. **通用 HTTP Tool API & Schema 导出**（服务非 MCP 平台如 Dify / Coze / FastGPT / 自定义脚本）：
   - `GET /api/v1/health`（无敏感信息健康检查）
   - `GET /api/v1/tools`（工具清单与 JSON Schema）
   - `GET /api/v1/openai-tools.json`（OpenAI / DeepSeek Function Calling 格式）
   - `GET /api/v1/openapi.json`（OpenAPI 3.1 文档）
   - `POST /api/v1/tools/:toolName`（单工具 JSON 调用接口）
4. **Kano 侧边栏「接入 Agent」配置中心**：
   - 内置一键复制配置卡片：**Antigravity**、**DeepSeek Harness (`dsh`, `cordis.patch.yml`)**、**WorkBuddy**、**Claude Desktop / Claude Code / Cursor**、**通用 MCP / HTTP API**（含一键「测试连通」与「本地开发 / 市场发布」命令切换）。
5. **跨插件服务扩展**：通过 `api.services.provide(AgentBridgeServiceToken, impl)` 允许其他 Kano 插件动态注册自定义工具并在停用时自动注销。

---

## 7. 精简高密度工具集（32 个工具）

保持正交精简（32 个工具），防止挤占 Agent Tool Budget，所有工具均带上下文长度保护：

### 7.1 Kano 启动器、模型与扩展管控（12 个）
| 工具名 | 能力与实现路径 |
| :--- | :--- |
| `kano_get_status` | Bridge、Kano、ComfyUI 实例、画布连接态、GPU 摘要、暂停态与活动覆盖参数总览 |
| `kano_list_apps` | `api.apps.list()` + `api.sessions.launch.get(appId)` 汇总所有应用及运行态、`webUrl` |
| `kano_control_app` | `start` / `stop` / `restart`（支持 `wait_ready` 等待就绪）/ `open_tab` 切换 Kano 页签 |
| `kano_get_app_logs` | 读取 `api.sessions.launch.get(appId).getState().logs` 最近 N 行（支持关键字过滤，上限 200 行） |
| `kano_launch_overrides` | `get` / `set` / `clear` ComfyUI 启动附加参数与环境变量覆盖（经 `PluginLaunchParticipant.afterCompile` 生效） |
| `kano_get_hardware` | `api.system.getSnapshot()` 实时 CPU / 内存 / GPU 显存、利用率与温度 |
| `kano_list_models` | `api.models.list(appId)` 列出本地模型（支持类型与关键字过滤、分页） |
| `kano_search_models` | 检索 HuggingFace / Civitai 公开模型目录（返回文件大小、版本与下载直链；可选打开 Kano 市场页） |
| `kano_download_model` | `api.downloads.enqueue()` 推入 Kano 断点续传下载器（支持 `model_type` 自动映射 ComfyUI 模型子目录） |
| `kano_list_downloads` | `api.downloads.list()` 查看实时下载进度与状态 |
| `kano_extensions` | `list`（扫描 `custom_nodes` 与 Git 信息）/ `search_market`（检索 ComfyUI Registry & Manager）/ `install`（1A：`api.git.clone` + `api.python.installWithArgs`，不自动执行 `install.py`）/ `toggle`（`api.extensions.toggle`） |
| `kano_gallery` | `query` / `detail`（读完整 Prompt 与工作流元数据）/ `favorite` / `tag` / `trash`（`api.gallery`） |

### 7.2 ComfyUI 活画布实时操控（13 个）
| 工具名 | 能力与要点 |
| :--- | :--- |
| `canvas_status` | 活跃画布实例清单、当前工作流名、节点数、分组数、视口与最近报错 |
| `canvas_outline` | 低 Token 结构摘要：按分组/标题/类型/仅交互节点分页过滤，适配 138+ 节点大图 |
| `canvas_inspect_node` | 深度查看 1–10 个节点：全部 widget（含下拉选项）、自定义 DOM 控件内可见按钮/状态、端口连线与模式 |
| `canvas_set_widgets` | 批量改值（支持 `node_id` 或 `title`），严格执行 `beforeChange` → `callback` → `afterChange` → `change` → `setDirtyCanvas` |
| `canvas_click_control` | 在目标节点 `widget.element` 内按文本/索引安全点击按钮或选项卡（如 `创作`、`参考图生成`），返回更新后的 widget 快照 |
| `canvas_edit_nodes` | 批量增删、移动、缩放、改标题/颜色、切换 `active`/`mute`/`bypass`（单步 `Ctrl+Z`） |
| `canvas_wire` | 批量按端口名或索引连接/断开节点 |
| `canvas_subgraph` | `list` / `inspect` / `enter` / `exit` Nodes 2.0 子图 |
| `canvas_workflow` | `list` / `open` / `load_json` / `save` / `new` / `clear`（对接 ComfyUI workflows 目录与 `app.loadGraphData`） |
| `canvas_run` | 调用活画布 `app.queuePrompt()`（走原生 `graphToPrompt()`），可选等待完成并返回输出文件与报错 |
| `canvas_interrupt` | 中断当前 ComfyUI 执行任务 |
| `canvas_screenshot` | 截取画布或指定节点区域 PNG（`modern-screenshot` 合成 DOM 叠层 + `<canvas>`，含回退机制） |
| `canvas_viewport` | 聚焦指定节点或适配全局视口 |

### 7.3 ComfyUI 后端 API、素材与生态扩展（7 个）
| 工具名 | 能力 |
| :--- | :--- |
| `comfy_node_info` | 按关键字或类名查询 `/object_info` 节点定义（严格限制返回条数） |
| `comfy_upload_image` | 上传本机图片至 ComfyUI `input/` 目录（支撑参考图生成 / 图生图 / ControlNet） |
| `comfy_queue_status` | 查询 `/queue` 与 `/system_stats` |
| `comfy_get_history` | 查询指定 `prompt_id` 或最近 N 条历史输出 |
| `comfy_run_api_workflow` | 无画布时的无头 API 工作流提交兜底（`/prompt`） |
| `comfy_get_output` | 获取生成产物在本地磁盘的绝对路径、分辨率与元信息 |
| `bridge_custom_tools` | `list` / `invoke` 其他 Kano 插件经 `defineService('kano:agent-bridge')` 注册的自定义工具 |

---

## 8. 交付验证与后续发布阶段

### 8.1 本轮本地交付验收标准
1. 单元测试与类型检查全绿（`protocol`、`mcp-server`、`comfyui-canvas-bridge`、`kano-plugin` 含 `@syncshio/kano-plugin-sdk/testing` 组件测试）。
2. Kano 市场规范检查全绿：`npx kano-plugin check --dist` 与 `npx kano-plugin pack` 产出合规 `.tgz` 包（零 `api.rpc`、零 `dependencies`、合法清单）。
3. 本地端到端实测通过：
   - 插件挂载到本机 Kano 1.0.5，顶栏状态灯、一键装画布桥、权限策略开关正常工作；
   - 在本机 `Universal_Image_Lab_V8_7_Full` 活画布上实测读取结构、检视 `UIL_SmartLoRA_UI`、修改提示词与控件、触发生成并取回结果，以及 `Ctrl+Z` 撤销；
   - 本机接入 **Antigravity**、**DeepSeek Harness (`dsh`)**、**WorkBuddy** 完成实际连通测试。

### 8.2 本地验收后的 GitHub 发布阶段
本地跑通并经你确认后，通过你的 Chrome 浏览器协助在已登录的 GitHub 账号下创建公开仓库、推送源码、回填 `package.json` / `plugin.json` 的 `homepage` / `repository` 地址并重新生成最终可上架版本。

---

## 9. 留给实施者的范围（What's Left to the Builder）

- 各子包内部文件组织、构建脚本细节与测试夹具划分。
- Kano 插件各页签 Vue 3 组件布局与基于 `kanoTailwindPreset`（`--kano-*` 变量）的视觉细节。
- WebSocket 心跳间隔、重连退避参数、活动日志环形缓存上限（默认 500 条）与输出截断阈值。
