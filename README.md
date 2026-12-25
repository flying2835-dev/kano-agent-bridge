# Kano Agent Bridge

> 让 **Antigravity**、**WorkBuddy**、**DeepSeek Harness (`dsh`)**、**Claude Desktop / Claude Code**、**Cursor / Windsurf** 以及任意支持 **MCP** 或 **HTTP Tool API / OpenAPI** 的外部 AI Agent，安全连接并实时操控 **Kano 启动器** 及其内嵌的 **ComfyUI 活画布**（支持多画布 / 多工作流标签自由勾选协同）。

📖 **新手零基础保姆级中文手册**：如果你不熟悉编程或终端命令，建议直接阅读 [**《完整中文使用指南 (docs/USER_GUIDE.md)》**](docs/USER_GUIDE.md)，按按钮一步步即可跑通。

---

## 核心特性

### 1. Kano 启动器全栈控制（100% 官方公开 SDK，零 `api.rpc`）
- **应用发现与生命周期**：发现 Kano 内的 ComfyUI 及其他应用，支持启动 / 停止 / 重启、切换页签、读取实时运行日志（`api.sessions.launch`）。
- **无侵入启动参数覆盖**：通过官方 `PluginLaunchParticipant`（`launchPipeline`）附加或移除 ComfyUI 启动参数与环境变量，不改写原生配置表单，插件页一键清空。
- **硬件实时监控**：查询 CPU、内存、多显卡型号、显存占用、GPU 负载、温度与功耗。
- **模型检索与原生下载**：列出本机已有模型；在线检索 HuggingFace / Civitai 模型，并直接推入 Kano 原生断点续传下载器。
- **ComfyUI 节点扩展管理**：查看/启停已装自定义节点，检索节点市场，通过官方 Git + Python 虚拟环境安装节点（**安全铁律：永不自动执行 `install.py`**，检测到会提示用户人工确认）。
- **输出图库管理**：按关键词/模型/收藏/标签检索历史成图，读取内嵌 Prompt 与工作流 JSON，支持收藏、打标签与安全移入回收站。

### 2. ComfyUI 活画布实时操控 & 多画布协同（`kano-agent-canvas`）
- **多画布自由勾选协同（新特性）**：
  - 自动统一识别 **同一个 ComfyUI 窗口内打开的多个工作流标签页**（ComfyUI v1.x 顶部标签栏）以及 **多个 ComfyUI 窗口/实例**。
  - 在 Kano 插件 **「总览与画布桥 → 画布协同授权」** 中支持一键 **「仅当前 / 全选 / 全部断开」** 或**逐个打勾**多选：
    - **默认「仅当前」模式（零配置）**：新用户装好即可用，自动跟随当前激活的画布；
    - **自定义多选白名单模式**：自由勾选 2 个或更多不同功能的工作流（例如“生图画布 + 高清放大画布 + 局部修复画布”），AI 可按画布 ID 独立读写、自动切换标签并串行协同执行，**未勾选的画布对 AI 完全隐藏、无法误改**；
    - **「全部断开」模式**：一键切断所有画布授权。
- **超大工作流友好 & Nodes 2.0 兼容**：支持 100+ 节点工作流的分页/关键词摘要（防上下文溢出），完整兼容 ComfyUI `0.49+` Nodes 2.0 字符串节点 ID 与子图（Subgraph）进入/退出。
- **真事务改参与 DOM 控件点击**：批量改参严格包裹 LiteGraph `beforeChange` / `callback` / `afterChange` 事务，原生支持 `Ctrl+Z` 撤销，兼容 `UIL_SmartLoRA_UI` 等自定义前端交互面板按钮点击。
- **画布实时截图 & 无画布 API 兜底**：支持 DOM + Canvas 合成截图，即使未打开 WebUI 也能通过 6 个 `comfy_*` 工具直连 ComfyUI REST API。

### 3. 面向所有 Agent 的通用开放接口
- **MCP `stdio` 自动代理**（`kano-agent-bridge-mcp --stdio`）：适合 Antigravity / WorkBuddy / DeepSeek `dsh` / Claude / Cursor；启动时自动并发收敛，后台仅运行一个共享守护进程。
- **MCP Streamable HTTP**（`http://127.0.0.1:19527/mcp`）：多 Agent 并发直连，无需各自拉起进程。
- **通用 REST + OpenAPI 3.1 + OpenAI Tools Schema**：
  - `GET /api/v1/tools`（列出所有工具）
  - `POST /api/v1/tools/:name`（调用指定工具）
  - `GET /api/v1/openapi.json`（可直接导入 Dify / Coze / FastGPT / 自定义平台）
  - `GET /api/v1/openai-tools.json`（标准 OpenAI Function Calling 格式）
- **跨插件服务扩展**：通过 `defineService('kano:agent-bridge')`，允许其他 Kano 插件向外部 AI Agent 注册自定义工具。

---

## 整体架构

```mermaid
flowchart LR
  subgraph Agents["外部 AI Agents"]
    A1["Antigravity / WorkBuddy / DeepSeek dsh / Claude / Cursor"]
    A2["Dify / Coze / 自定义 Python·JS Agent"]
  end

  subgraph Daemon["本地桥接守护进程 127.0.0.1:19527"]
    M["MCP (/mcp & --stdio)"]
    R["REST / OpenAPI (/api/v1/*)"]
    S["SecurityGuard + CanvasSelection 隔离"]
  end

  subgraph Kano["Kano Desktop 插件 (SSOT)"]
    P["Agent Bridge 插件 (双 Token · 权限策略 · 多画布勾选 UI)"]
  end

  subgraph Comfy["ComfyUI 活画布 (kano-agent-canvas)"]
    C1["窗口 1: 标签 A / 标签 B / 标签 C"]
    C2["窗口 2 / 其他 ComfyUI 实例"]
  end

  A1 -- "MCP stdio / Streamable HTTP (masterToken)" --> M
  A2 -- "HTTP Bearer (masterToken)" --> R
  M --> S
  R --> S
  S <-- "WS /bridge/kano (masterToken)" --> P
  S <-- "WS /bridge/canvas 首帧鉴权 (canvasToken)" --> C1
  S <-- "WS /bridge/canvas 首帧鉴权 (canvasToken)" --> C2
```

---

## 环境要求

- **Kano Desktop**：`>= 1.0.5`（已验证 `1.1.2`）
- **Node.js**：`>= 22.0.0`（[nodejs.org](https://nodejs.org/) 下载安装）
- **ComfyUI**：已在 Kano 中导入或安装（已验证 `0.49.3` / Nodes 2.0 及经典前端）

> **Windows PowerShell 用户提示**：如果系统拦截 `npm.ps1` 脚本执行（报 `PSSecurityException`），把下面所有命令里的 `npm` / `npx` 替换为 `npm.cmd` / `npx.cmd` 即可正常运行。

---

## 快速开始（从 GitHub 源码部署 · 当前推荐）

> **注意**：在 `kano-agent-bridge-mcp` 尚未正式发布到公共 npm 仓库之前，**请务必使用本机 `node` 路径启动**（不要用 `npx -y kano-agent-bridge-mcp`，否则会报 npm 404）。正式发布到 Kano 插件市场与 npm 后可直接使用 `npx` 模式。

### 第 1 步：拉取代码并构建

```bash
git clone https://github.com/flying2835-dev/kano-agent-bridge.git
cd kano-agent-bridge

# Windows PowerShell 请使用 npm.cmd / npx.cmd
npm install
npm run build

# 打包 Kano 插件离线安装包 (.tgz)
cd packages/kano-plugin
npx kano-plugin check --dist
npx kano-plugin pack
```

打包完成后会生成：`packages/kano-plugin/kano-plugin-agent-bridge-0.1.0.tgz`。

### 第 2 步：在 Kano 中加载 Agent Bridge 插件

1. 打开 **Kano Desktop → 设置 → 桌面客户端**，开启 **「插件开发者模式」**。
2. 进入 **市场 → 插件扩展 → 底部开发调试控制台 → 开发会话**：
   - 点击 **「导入 .tgz」**，选择刚刚生成的 `packages/kano-plugin/kano-plugin-agent-bridge-0.1.0.tgz`（或点击「关联本地目录」指向 `packages/kano-plugin`）。
3. 启用后，Kano 左侧导航栏会出现 **CPU 芯片图标（Agent Bridge）**，顶部栏会出现状态指示条。

### 第 3 步：一键安装 ComfyUI 画布桥

1. 点击 Kano 左侧 **Agent Bridge → 总览与画布桥**。
2. 在下方 **「ComfyUI 活画布桥接扩展 (kano-agent-canvas)」** 区域，选择你的 ComfyUI 实例，点击 **「一键安装画布桥」**（后续升级点击「更新画布桥」）。
3. 重启一次 ComfyUI（如果只是升级画布桥且 ComfyUI 已运行，直接在 Kano 的 ComfyUI WebUI 页面点击刷新按钮 `↻` 即可）。

### 第 4 步：首次配对本地桥接服务（仅需一次）

1. 在 Kano 的 **Agent Bridge → 总览与画布桥** 中，找到 **「启动本地桥接服务」** 卡片：
   - 点击右上角切换为 **「本地源码 (node)」**；
   - 将 **本地 CLI 路径** 改成你电脑上的绝对路径，例如：`E:/kano-agent-bridge/packages/mcp-server/dist/cli.js`（macOS/Linux 如 `/Users/you/kano-agent-bridge/packages/mcp-server/dist/cli.js`）；
   - 点击 **「复制 PowerShell 命令」**（Windows）或 **「复制启动命令」**（macOS/Linux），粘贴到终端运行一次。
2. 运行后，桥接服务会自动把 Kano 签发的双 Token 持久化写入 `~/.kano-agent-bridge/config.json`，Kano 顶栏状态灯会在几秒内变绿并显示 **「Agent 就绪」**！
3. **以后重启电脑无需再手动输命令**：任意已配置的 `--stdio` Agent 会在调用工具时自动读取 `~/.kano-agent-bridge/config.json` 并在后台拉起桥接服务。

### 第 5 步：接入你的 AI Agent

打开 **Agent Bridge → 接入 Agent**，顶部切换为 **「本地开发路径」** 并填入你电脑上 `packages/mcp-server/dist/cli.js` 的绝对路径，然后按你的客户端操作：

#### A. Antigravity
编辑 `~/.gemini/config/mcp_config.json`（或使用面板复制的 `stdio` / `HTTP` 配置）：
```json
{
  "mcpServers": {
    "kano-agent-bridge": {
      "command": "node",
      "args": ["<你的路径>/kano-agent-bridge/packages/mcp-server/dist/cli.js", "--stdio"],
      "env": {
        "KANO_AGENT_CLIENT_NAME": "antigravity"
      }
    }
  }
}
```
重载 MCP 后即可直接对 Antigravity 说：“检查一下我的 Kano 和 ComfyUI 画布状态”。

#### B. WorkBuddy
1. 打开 WorkBuddy 的 **「MCP 服务管理 → + 添加 MCP」**（对应配置文件 `C:\Users\<用户名>\.workbuddy\mcp.json`）。
2. 将 Kano 面板 **「本地开发路径 → WorkBuddy → 复制 stdio」** 生成的 JSON 粘贴进去（注意确认 `"command"` 是 `"node"` 而不是 `"npx"`，且文件编码为无 BOM 的 UTF-8）。
3. **提示**：如果刚打开编辑器时右上角 **「保存」** 是灰色的，在末尾随便加一个空格/回车即可点亮「保存」。保存后返回列表，对 `kano-agent-bridge` 点击 **「信任 / 启用」**（如未刷新列表，彻底退出重开一次 WorkBuddy 即可）。

#### C. DeepSeek Harness (`dsh`)
将 Kano 面板生成的 `@deepseek-ai/dsh-mcp-client` YAML 片段追加到 `~/.dsh/profiles/desktop/cordis.patch.yml`，重启 DeepSeek 桌面端即可：
```yaml
- insert:
    - id: mcp-kano-agent-bridge
      name: "@deepseek-ai/dsh-mcp-client"
      config:
        serverName: kano_agent_bridge
        transport: stdio
        command: node
        args:
          - "<你的路径>/kano-agent-bridge/packages/mcp-server/dist/cli.js"
          - "--stdio"
        env:
          KANO_AGENT_CLIENT_NAME: "deepseek-dsh"
```

#### D. Claude Desktop / Claude Code / Cursor / Windsurf
直接从 **「接入 Agent → 通用 MCP 客户端」** 复制 `stdio` 或 `Streamable HTTP`（`http://127.0.0.1:19527/mcp` + `Authorization: Bearer <masterToken>`）配置粘贴到对应客户端的 MCP 配置文件即可。

#### E. 非 MCP 平台（Dify / Coze / Python 脚本 / 自定义 Agent）
使用通用 HTTP Tool API（`Authorization: Bearer <masterToken>`）：
- 获取 OpenAPI 3.1 Schema：`GET http://127.0.0.1:19527/api/v1/openapi.json`
- 获取 OpenAI Function Calling Tools：`GET http://127.0.0.1:19527/api/v1/openai-tools.json`
- 调用任意工具：`POST http://127.0.0.1:19527/api/v1/tools/<tool_name>`（`Content-Type: application/json`，Body 为参数 JSON）

---

## 多画布协同使用指南

当你想让多个不同功能的工作流协同配合时（例如：画布 1 负责文生图，画布 2 负责高清放大，画布 3 负责局部修复）：

1. 在 Kano 的 ComfyUI WebUI 中打开你需要的多个工作流（**支持在同一个 ComfyUI 网页顶部开多个工作流标签，也支持开多个 ComfyUI 窗口或实例**）。
2. 切到 Kano 左侧 **Agent Bridge → 总览与画布桥 → 画布协同授权**，你会看到所有已打开的画布与标签实时列出：
   - 默认处于 **「仅当前」** 模式，AI 只能看到你当前正在看的那 1 个激活画布；
   - 直接勾选你希望交给 AI 联动的 2~N 个画布（或点 **「全选」**），立即切换为 **自定义多选白名单**——未勾选的画布对 AI 完全不可见；
   - 想临时隔离所有画布时，点 **「全部断开」** 即可。
3. 接下来直接用自然语言让你的 Agent 协同干活，例如：
   > “先查看我授权的几个画布，把生图画布里的提示词改成赛博朋克雨夜并运行生成；出图后把结果传给高清放大画布做 2 倍放大并运行。”
   AI 会先通过 `canvas_status` 获取所有已授权画布的 `targetId`，再按 `canvas_id` 分别读写和运行，桥接层会自动在对应工作流标签之间顺序切换，不会互相覆盖。

---

## 32 个核心工具一览

| 分类 | 工具列表 |
| :--- | :--- |
| **Kano 启动器管控 (12)** | `kano_get_status`、`kano_list_apps`、`kano_control_app`、`kano_get_app_logs`、`kano_launch_overrides`、`kano_get_hardware`、`kano_list_models`、`kano_search_models`、`kano_download_model`、`kano_list_downloads`、`kano_extensions`、`kano_gallery` |
| **ComfyUI 活画布操控 (13)** | `canvas_status`、`canvas_outline`、`canvas_inspect_node`、`canvas_set_widgets`、`canvas_click_control`、`canvas_edit_nodes`、`canvas_wire`、`canvas_subgraph`、`canvas_viewport`、`canvas_screenshot`、`canvas_workflow`、`canvas_run`、`canvas_interrupt` |
| **ComfyUI 无画布 API (6)** | `comfy_node_info`、`comfy_upload_image`、`comfy_queue_status`、`comfy_run_api_workflow`、`comfy_get_history`、`comfy_get_output` |
| **跨插件扩展 (1)** | `bridge_custom_tools`（查询和调用其他 Kano 插件注册的自定义工具） |

---

## 安全与风控机制

- **严格本地回环**：仅监听 `127.0.0.1`，校验 `Host`（含 `[::1]`，防 DNS Rebinding）与 `Origin`（防跨站 CSRF）。
- **双 Token 隔离（Kano 插件为唯一事实来源 SSOT）**：`masterToken` 仅用于外部 Agent 与 Kano 控制面；`canvasToken` 仅限画布 WebSocket 首帧握手，绝不写入或泄露 `masterToken` 到 ComfyUI 目录。
- **画布白名单隔离**：未勾选授权的画布/标签不会出现在 `kano_get_status` / `canvas_status` 返回中，直接指定 ID 调用也会被 `USER_DENIED` 拒绝。
- **高危操作防线**：下载模型、安装/启停扩展、启停/重启应用、修改启动覆盖、清空画布、移入回收站均支持在 **「权限与参数」** 页独立配置「弹窗确认 / 全自动 / 禁用」，并结合顶栏 **一键暂停开关** 做了防 TOCTOU 二次复核。
- **拒绝自动执行 `install.py`**：节点安装仅通过官方 Git 克隆与 Python 依赖安装，绝不自动运行第三方 `install.py`。

---

## 常见问题排错（FAQ）

| 现象 | 原因与解决方法 |
| :--- | :--- |
| `npx -y kano-agent-bridge-mcp` 报 **npm 404** | 本项目尚未发到 npm 公共仓库。在「总览与画布桥」和「接入 Agent」中切到 **「本地开发路径 / 本地源码 (node)」**，用 `node` 启动本机 `packages/mcp-server/dist/cli.js`。 |
| Windows 运行 `npm` 报 **无法加载脚本 / PSSecurityException** | PowerShell 执行策略限制了 `npm.ps1`，改用 `npm.cmd` 和 `npx.cmd` 即可。 |
| WorkBuddy 添加 MCP 时 **「保存」按钮灰色** 或列表空白 | ① 编辑框加载了硬盘现有内容，未修改前「保存」是灰色的——末尾敲一个空格即可点亮保存；② 确认 `command` 为 `"node"` 而非 `"npx"` 且文件无 UTF-8 BOM；③ 彻底重启一次 WorkBuddy 并在列表点击「信任」。 |
| Kano 顶栏显示 **「桥接未启动」** | 尚未运行首次配对命令，或本地守护进程未启动。按第 4 步复制本地 `node` 启动命令运行一次写入 `~/.kano-agent-bridge/config.json` 后即自动变绿。 |
| 画布列表为空或新开工作流标签没出现 | ① 确认已在「总览与画布桥」点击过「一键安装 / 更新画布桥」；② 刷新一次 Kano 内的 ComfyUI WebUI 页面（点 `↻`）；③ 等待 2~3 秒即会自动同步所有打开的标签。 |
| 升级代码后 ComfyUI 行为未更新 | 重新执行 `npm run build` 后，在 Kano 开发会话点击插件刷新 `↻`，并在「总览与画布桥」点击「更新画布桥」，最后刷新 ComfyUI WebUI 页面 `↻`。 |

---

## 开发、测试与市场校验

```bash
# 安装依赖与全工作区构建（Windows PowerShell 用 npm.cmd / npx.cmd）
npm install
npm run build
npm run typecheck
npm test

# Kano 插件市场合规校验与打包
cd packages/kano-plugin
npx kano-plugin check --dist
npx kano-plugin pack

# 实机端到端自检（需 Kano 与 ComfyUI 正在运行）
cd ../..
node scripts/verify-e2e.mjs
```

### 仓库结构

- `packages/protocol` (`@kano-agent-bridge/protocol`)：零依赖共享协议、32 个工具 Schema、OpenAPI/OpenAI 导出器、多画布目标 ID 与选择策略、多 Agent 模板生成器
- `packages/comfyui-canvas-bridge` (`kano-agent-canvas`)：ComfyUI 自定义节点扩展（Python 回环配置路由 + Vite 单文件前端脚本，支持 Nodes 2.0、DOM 控件、多标签自动切换与串行队列）
- `packages/mcp-server` (`kano-agent-bridge-mcp`)：本地 MCP Streamable HTTP / `--stdio` 锁收敛代理 / 通用 REST & OpenAPI 守护进程与安全网关
- `packages/kano-plugin` (`kano-plugin-agent-bridge`)：Kano 桌面端 Vue 3 插件（SSOT 双 Token、多画布授权界面、权限策略、启动参数覆盖、画布桥一键部署）

## 开源许可

MIT © flying
