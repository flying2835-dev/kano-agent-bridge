# Kano Agent Bridge

> 让 **Antigravity**、**DeepSeek Harness (`dsh`)**、**WorkBuddy**、**Claude Desktop / Claude Code**、**Cursor** 以及任意支持 **MCP** 或 **HTTP Tool API** 的外部 AI Agent 安全连接并操控 **Kano 启动器** 及其内嵌的 **ComfyUI 活画布**。

## 核心能力

- **Kano 启动器管控（100% 官方 `@syncshio/kano-plugin-sdk` 公开门面，零 `api.rpc`）**：
  - 应用发现、启停/重启、页签切换、运行日志查看（`api.sessions.launch`）
  - 通过官方 `launchPipeline` 为 ComfyUI 注入可持久化、可一键清除的启动参数与环境变量覆盖
  - 实时 CPU / 内存 / GPU 显存与温度监控
  - 本地模型清单 + HuggingFace / Civitai 模型检索 + 推入 Kano 原生断点续传下载器
  - ComfyUI 节点市场检索、启停、以及基于公开 Git + Python 环境的节点安装（安全规则：永不自动执行 `install.py`）
  - 输出图库检索、Prompt/工作流元数据读取、收藏与标签管理
- **ComfyUI 活画布实时操控（`kano-agent-canvas`）**：
  - 自动运行在 Kano 内嵌 WebUI 画布中；支持 100+ 节点大图的分页/关键词摘要（防止上下文爆炸）
  - 批量修改 widget 严格包裹 LiteGraph `beforeChange` / `callback` / `afterChange` 事务，原生支持 `Ctrl+Z` 撤销与 `UIL_SmartLoRA_UI` 等自定义 DOM 交互面板
  - 支持 Nodes 2.0 子图检查/进入/退出、节点增删连线、DOM+Canvas 合成截图与无画布 ComfyUI REST API 兜底
- **面向市场用户的通用 Agent 接入接口**：
  - **MCP Streamable HTTP**（`http://127.0.0.1:<port>/mcp`）——多 Agent 并发直连共享同一桥接守护进程
  - **MCP `stdio` 自动代理**（`kano-agent-bridge-mcp --stdio`）——自动并发收敛并拉起单一守护进程
  - **通用 HTTP Tool API + OpenAPI 3.1 + OpenAI Function Calling Tools Schema**（`/api/v1/tools`、`/api/v1/openapi.json`、`/api/v1/openai-tools.json`）——支持 Dify、Coze、自定义 Python/JS Agent
  - **跨插件服务扩展**：通过 `defineService('kano:agent-bridge')` 允许其他 Kano 插件向外部 Agent 注册自定义工具

## 安全设计

- 仅监听 `127.0.0.1`（默认端口 `19527`），严格校验 `Host`（含 IPv6 `[::1]`）与 `/bridge/canvas` `Origin`
- **双 Token 隔离（Kano 插件为唯一事实来源 SSOT）**：`masterToken` 仅用于 Agent / Kano 控制面，`canvasToken` 仅限画布 WebSocket 首帧握手，绝不泄露主控 Token 到 ComfyUI
- ComfyUI 出站请求仅限本机回环（防 SSRF），模型下载与节点安装路径强制校验边界（防目录穿越）
- Kano 顶栏常驻实时状态灯与**一键暂停总开关**；高危操作支持「弹窗确认 / 全自动 / 禁用」策略，确认后二次复核暂停态消除 TOCTOU 窗口

## 前置要求

- **Kano Desktop** `>= 1.0.5`
- **Node.js** `>= 22`（用于运行本地 `kano-agent-bridge-mcp` 守护进程）

## 快速开始

### 1. 安装 Kano 插件
- **从 Kano 插件市场安装**：搜索 `Agent Bridge` 安装启用；
- **或本地开发/离线包导入**：在 Kano「设置 → 桌面客户端」开启 **插件开发者模式**，在「市场 → 插件扩展 → 开发调试」中链接 `packages/kano-plugin` 或导入构建产物 `kano-plugin-agent-bridge-0.1.0.tgz`。

### 2. 一键安装 ComfyUI 画布桥
在 Kano 左侧打开 **Agent Bridge → 总览与画布桥**，选择你的 ComfyUI 实例并点击 **「一键安装画布桥」**，随后重启 ComfyUI（或刷新已重启的 WebUI 页签）。

### 3. 接入你的 Agent
打开 **Agent Bridge → 接入 Agent**，复制对应模板即可：
- **Antigravity**：复制 `mcp_config.json`（支持 `Streamable HTTP` 或 `stdio`）
- **DeepSeek Harness (`dsh`)**：复制 `@deepseek-ai/dsh-mcp-client` YAML 到 `cordis.patch.yml`
- **WorkBuddy / Claude / Cursor / Windsurf**：直接复制标准 MCP JSON
- **非 MCP 平台 / 脚本**：使用 `/api/v1/openapi.json` 或 `/api/v1/openai-tools.json` + Bearer Token

## 从源码构建与测试

```bash
npm install
npm run build
npm test
npm run typecheck

# Kano 插件市场合规校验与打包
cd packages/kano-plugin
npx kano-plugin check --dist
npx kano-plugin pack
```

## 开源许可

MIT © flying
