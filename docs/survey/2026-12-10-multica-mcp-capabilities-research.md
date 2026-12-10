# Multica MCP 能力全景深度调研

> 调研日期：2026-12-10
> 一手源码来源：
> - **Multica 源码仓**：`/Users/yujianjia/workspace/open/coding/multica`（文中简记为 `multica/...`）
> - **本机运行环境实证**：`/usr/local/bin/multica`（`multica 0.2.17`，commit `141c294c`，built `2026-04-26T03:34:39Z`）与 `~/.multica/profiles/desktop-multica-cn01.inner.chj.cloud/`
> - **关联调研**：关于对外业务同步、Skill 交接、任务调度与多 Agent 小队方案对比，见 [Multica 流程集成、任务调度与多 Agent 方案调研](./2026-12-10-multica-workflow-integration-dispatch-and-multi-agent-research.md) 与 [2026-12-08 Multica/Orca 调研](./2026-12-08-multica-orca-agent-team-and-handoff-research.md)。

---

## 结论摘要

1. **Multica 对外「作为 MCP Server」给外部 Agent（如 RedWhisk / Claude Code / Codex）操作 Issue/Project/Squad：❌ 未提供。**
   - 对 `multica/server/cmd/server/router.go`、`multica/server/cmd/multica/*.go`、`multica/CLI_AND_DAEMON.md` 与 `multica/README.md` 的全仓检索证实：**不存在** `multica mcp` CLI 子命令，也**不存在**面向外部个人访问令牌（`mul_` PAT）或外部客户端的 MCP Server（stdio / SSE / Streamable HTTP）端点。
   - 外部工作台或外部 Skill 若要向 Multica 读写 Issue、项目、评论与团队状态，**只能通过 HTTP REST API（`/api/*`）或 `multica` CLI**（以及面向已安装插件沙盒且默认受限的 Plugin Action `/v1/*` API，见 `multica/server/internal/handler/plugin_action.go:321-906`）。
2. **Multica 对内「作为 MCP 控制面 / Client / 运行时注入与代理网关」为平台内执行的 Agent 提供工具：✅ 能力极其完备，共分 6 层。**
   - 从高到低依次为：① **Workspace 共享 MCP 库与 Agent 显式绑定**；② **Agent 私有 `mcp_config` + Per-Task 运行时 Overlay 浅合并**；③ **跨 31 种 Runtime 的差异化配置/ACP 原生协议注入**；④ **Apps MCP Gateway（Composio 聚合网关 + Remote OAuth MCP）**；⑤ **Daemon 本地 Remote MCP Broker（按连接取凭证）**；⑥ **Daemon 本地 Plugin Hook MCP Server + 本机 MCP 摘要上报**。
3. **对 RedWhisk 与独立 Skill 的实务结论**：
   - 不要围绕“Multica 提供 MCP Server”设计集成链路；无论是平台内原生集成还是独立外置 Skill，均应直接调用 **Multica HTTP REST API**（持 `mul_` PAT），并在可能的情况下优先避免强依赖本机旧版 CLI（本机 `multica 0.2.17` 缺少最新源码才有的 `project resources` / `squad` / `workflow` / `workspace mcp` / `agent mcp` 子命令）。
   - 如果后续 RedWhisk 自建 Agent 调度也需要给本地 Agent 托管配置 MCP，Multica 的「`{"mcpServers": ...}` 规范信封 + Per-Task Overlay 覆盖 + ACP `session/new` 协议直传 + 不改本机全局用户配置文件」是一手可抄的成熟参考。

---

## 一、对外 MCP Server 能力核查与替代集成入口

### 1.1 “Multica 是否对外提供 MCP Server”的源码证伪

逐一核查 Multica 服务端路由、CLI 命令入口与文档，结论如下：

| 核查维度 | 检索范围 | 核查结果 | 一手源码出处 |
| --- | --- | --- | --- |
| **HTTP MCP 端点** | 全量检索 `multica/server/cmd/server/router.go` | 全路由中仅有的两个 HTTP MCP 端点为 `POST /api/apps/mcp` 与 `POST /api/apps/mcp/{app}`。二者均位于鉴权组外，**强制校验运行中任务的 `Bearer` Run Token**（且校验任务必须处于 `dispatched` / `running` 状态，参见 `loadRun`），**不接受用户会话或 `mul_` PAT**，暴露的是连接外部 SaaS App 的 `apps_*` 工具而非 Multica 自身 Issue/Project CRUD。 | `multica/server/cmd/server/router.go:1803-1804`<br>`multica/server/internal/handler/connected_apps.go:1501-1507`<br>`multica/server/internal/connectedapps/gateway.go:61-106` |
| **CLI MCP 子命令** | 全量检索 `multica/server/cmd/multica/*.go` | 不存在 `multica mcp` 或 `--mcp`（stdio server）入口。与 MCP 相关的唯一 CLI 命令文件为 `cmd_agent_mcp.go` 与 `cmd_workspace.go` 中的 `mcp-servers` 管理子命令，用于在平台上给 Workspace / Agent 增删改查外部 MCP Server。 | `multica/server/cmd/multica/cmd_agent_mcp.go:37-62`<br>`multica/server/cmd/multica/cmd_workspace.go:105-153` |
| **Plugin 桥接** | 全量检索 `multica/server/internal/daemon/plugin_hook_mcp.go` | Daemon 确实会起一个本地 HTTP JSON-RPC MCP Server，但它仅在某个任务生命周期内临时监听随机本地端口，用于把 Workspace 已安装插件的 HTTP Hook 暴露给本次执行的 Agent 子进程，并非常驻对外服务。 | `multica/server/internal/daemon/plugin_hook_mcp.go:11-50,148-235` |
| **官方说明文档** | 全量检索 `multica/CLI_AND_DAEMON.md`、`multica/README.md` | 文档全部篇幅围绕「如何把外部 MCP Server 通过 `mcp_config` / ACP 注入到各 Runtime」，没有任何章节提及将 Multica 接入为外部 MCP Client 的数据源。 | `multica/CLI_AND_DAEMON.md:504-515` |

### 1.2 外部集成（RedWhisk / Skill）的真实可用接口与本地版本差异

既然没有外部 MCP Server，外部工具与 Multica 通信共有三条路径：

| 接口路径 | 认证方式 | 适用场景 | 核心能力与限制 | 出处 |
| --- | --- | --- | --- | --- |
| **1. HTTP REST API (`/api/*`) + `/ws`** | `Authorization: Bearer mul_...`（PAT） | **最推荐**：RedWhisk 后端及独立脚本直连 | 一把 `mul_` PAT 打通 Workspace、Project、ProjectResource、Issue、Sub-issue、Comment、Attachment、Agent、Squad、Workflow 全量读写；支持 `expected_revision`、`Idempotency-Key` 与 `/ws` 实时推送。 | `multica/server/cmd/server/router.go:2340-2735` |
| **2. `multica` CLI** | `~/.multica/profiles/<name>/` 本地凭证（`auth login`） | **仅推荐用于本机交互调试或已升级新版二进制时** | **实测版本陷阱**：本机 `/usr/local/bin/multica` 为 `0.2.17`（2026-04-26 构建），实测缺乏源码中新增的 `project resources`、`squad`、`workflow`、`workspace mcp`、`agent mcp` 等子命令，`issue create` 亦无 `--stage` / `--blocked-by` 参数；而源码最新 CLI（`multica/server/cmd/multica/*.go`）已支持完整参数。 | 本机 `multica version` 与 `multica issue create --help` 实测；对比源码 `multica/server/cmd/multica/cmd_issue.go:740-754` |
| **3. Plugin Action API (`/v1/*`)** | `mpi_` / `mpc_` Plugin Bearer Token | 仅限 Multica 平台内托管插件 | `GET /v1/context`、`GET/PATCH /v1/issues/{issue_ref}`、`GET/POST /v1/issues/{issue_ref}/comments`、`GET /v1/tasks/{task_id}/messages` 及 KV `/v1/storage/*`，不适合独立外部工作台或 `mul_` PAT 调用。 | `multica/server/cmd/server/router.go:145-155,1870-1895`<br>`multica/server/internal/handler/plugin_action.go:321-906` |

---

## 二、Multica 对内 6 层 MCP 能力源码级全解

Multica 内部围绕「让多租户/多机器上的异构 Agent 安全、隔离、无状态漂移地使用外部工具」设计了完整的 6 层 MCP 架构：

```mermaid
flowchart TB
    subgraph ControlPlane["Multica 控制面 (PostgreSQL + Go API)"]
        L1["层 1: workspace_mcp_server 库 + agent_mcp_server 显式绑定"]
        L2["层 2: agent.mcp_config + 任务入队期 runtime_mcp_overlay 浅合并"]
        L4["层 4: /api/apps/mcp (Composio 5 元工具) & /api/apps/mcp/{app} (OAuth Remote App)"]
    end

    subgraph Daemon["本机/远端 Daemon 运行时代理"]
        L5["层 5: remote_mcp_broker.go (按连接取凭证, 限 256 次/8 并发)"]
        L6["层 6: plugin_hook_mcp.go (插件 HTTP Hook 合成 MCP) + runtime_mcp.go (本地清单上报)"]
    end

    subgraph Runtime["层 3: 异构 Agent 子进程注入"]
        R1["Claude / CodeBuddy / Qwen: --mcp-config JSON (+ --strict-mcp-config)"]
        R2["Codex: 改写临时 CODEX_HOME config.toml [mcp_servers.*]"]
        R3["ACP 家族 (Hermes/Kimi/Grok/Qoder/Dim 等): session/new 与 resume 直接传 McpServer[]"]
        R4["Cursor / OpenCode / OpenClaw / OMP: sidecar 配置与独立 Auth 镜像"]
    end

    L1 --> L2
    L2 -->|"ClaimTask 下发合并后 mcp_config"| Daemon
    L4 -.->|"AuthorizeOverlay 注入 bearer"| L2
    L5 --> Runtime
    L6 --> Runtime
    Daemon --> R1
    Daemon --> R2
    Daemon --> R3
    Daemon --> R4
```

### 层 1：Workspace 共享 MCP 库与 Agent 显式绑定

- **设计原则（拒绝隐式全局继承）**：`workspace_mcp_server` 取代了早期隐式全员继承的 `314` 号迁移设计，改为类似 `skill` + `agent_skill` 的**库 + 显式绑定**模型——管理员在工作区创建 MCP Server 不会自动给任何 Agent，必须显式绑定到具体 Agent 且支持单绑定独立开关 `enabled`（`multica/server/migrations/315_workspace_mcp_server.up.sql`）。
- **数据库迁移**：
  - `multica/server/migrations/315_workspace_mcp_server.up.sql`（建表 `workspace_mcp_server` 与 `agent_mcp_server`）
  - `multica/server/migrations/316_workspace_mcp_server_name_unique.up.sql`（唯一索引 `idx_workspace_mcp_server_workspace_name` 按 `(workspace_id, name)` 防重名）
  - `multica/server/migrations/317_agent_mcp_server_server_index.up.sql`（反向索引 `idx_agent_mcp_server_server` 用于删除清扫）
- **HTTP API 与权限隔离**：
  - 工作区级库管理：`GET /api/workspaces/{id}/mcp-servers`（普通成员可见非敏感列表），`POST/PUT/DELETE /api/workspaces/{id}/mcp-servers`（仅管理员且必须人类操作 `RequireHumanActor`，防止运行中的 Agent 借管理员之手篡改所有 Agent 的 MCP，见 `multica/server/cmd/server/router.go:2016,2049-2051`）。
  - Agent 绑定管理：`GET/POST /api/agents/{id}/mcp-servers`、`PUT /api/agents/{id}/mcp-servers/{serverId}/enabled`、`DELETE /api/agents/{id}/mcp-servers/{serverId}`（`multica/server/cmd/server/router.go:2729-2732`、`multica/server/internal/handler/workspace_mcp_api.go:90-537`）。
- **非敏感响应模型与无损传输识别**：
  - 列表响应 `WorkspaceMcpServerResponse` 故意剥离 `url`、`command`、`args`、`headers`、`env`（仅返回 `id`、`name`、`transport`、`enabled`、`agent_count`，`multica/server/internal/handler/workspace_mcp_api.go:16-36`），因为会话 URL 与参数往往自带 Bearer 凭据。
  - `mcpTransportOf`（`multica/server/internal/handler/workspace_mcp_api.go:47-74`）将 `local`/`stdio` 归为 `stdio`，`remote`/`http`/`streamable-http` 归为 `http`，而对未识别的显式 `type`（如 `sse` 或新协议）原样返回，防止前端表单误判并在保存时有损覆写成 `http`。
- **源码 CLI 命令**：`multica workspace mcp list|add|update|remove`（`multica/server/cmd/multica/cmd_workspace.go:105-153`）与 `multica agent mcp list|add|enable|disable|remove`（`multica/server/cmd/multica/cmd_agent_mcp.go:37-62`）。

### 层 2：Agent 私有 `mcp_config` + Per-Task `RuntimeMcpOverlay` 浅合并

- **三层优先级叠加链**：
  1. **Workspace 绑定层**（基础）：由 `ResolveAgentMcpConfig`（`multica/server/internal/handler/workspace_mcp.go:57`）把绑定的工作区服务器规范化组装为标准 `{"mcpServers": ...}`；
  2. **Agent 私有 `agent.mcp_config` 层**（`multica/server/migrations/046_agent_mcp_config.up.sql`）：同名 server 时 **Agent 私有配置胜出**；普通非权限查看者读取时字段置 `null` 且标记 `mcp_config_redacted: true`（`multica/server/internal/handler/agent.go:106,2020-2043`）；CLI 支持 `--mcp-config-stdin` / `--mcp-config-file`（`multica/server/cmd/multica/cmd_agent.go:174,204`）防密钥进入 shell history；
  3. **Per-Task `runtime_mcp_overlay` 层**（`multica/server/migrations/128_agent_task_queue_runtime_mcp_overlay.up.sql`）：入队时按发起人身份写入临时会话 URL，并在任务进入 `completed`/`failed`/`cancelled` 时通过数据库触发器 `trg_clear_runtime_mcp_overlay` 自动擦除，防止历史表留存密钥；Daemon `ClaimTask` 时通过 `mergeMCPOverlay`（`multica/server/internal/handler/daemon.go:3378`、`multica/server/internal/handler/mcp_overlay.go:36`）浅合并，同名时 **Task Overlay 胜出**。
- **规范 JSON 信封与三态语义**：
  - 必须采用 Claude 风格的 `{"mcpServers": {"<name>": {...}}}`；把服务器包在 `servers`、`mcp`、`mcp_servers` 下虽可存入数据库但不会被识别为有效服务器（`multica/CLI_AND_DAEMON.md:514`）。
  - 区分 **`null`/未设置**（不接管，保留 CLI 本机原有 MCP 配置）与 **`{}` / `{"mcpServers": {}}`**（显式接管为空集合，屏蔽本机原有 MCP）。

### 层 3：多 Runtime 投递与 ACP 协议穿透矩阵

Daemon 根据目标 Runtime 的能力采用完全不同的配置下发策略，并且严格避免修改用户在宿主机器上的全局配置文件：

| Runtime / 协议家族 | 注入方式与隔离机制 | 托管为空 `{}` 时行为 | 不支持 / 特殊限制 | 一手出处 |
| --- | --- | --- | --- | --- |
| **Claude Code (`claude`)** | 生成 0600 临时 `mcp-config.json` 并传 `--mcp-config <path>`，同时加 `--strict-mcp-config` 屏蔽用户本地 MCP；退出清理 | 仅传 `--strict-mcp-config`（零 MCP） | — | `multica/server/pkg/agent/claude.go:1528,1558,1900-1903`<br>`multica/server/pkg/agent/claude_process.go:197-214` |
| **Codex (`codex`)** | 剥离用户参数中的 `-c mcp_servers...`，在隔离 `CODEX_HOME/config.toml` 中重写 `[mcp_servers.*]` 段落（对齐 `--strict-mcp-config` 语义） | 清空 `config.toml` 中的 `[mcp_servers.*]` | — | `multica/server/pkg/agent/codex.go:389,511,602-654,1113` |
| **Qwen Code (`qwen`)** | 写 0600 临时 JSON 并传 `--mcp-config <path>`，进程退出即删 | 清空托管项 | `null` 时保留原生 MCP | `multica/CLI_AND_DAEMON.md:504`<br>`multica/server/pkg/agent/qwen.go:42,94-106` |
| **CodeBuddy (`codebuddy`)** | 仅传 `--mcp-config <path>`（**故意不传 `--strict-mcp-config`**，保留用户本地配置并与托管配置合并） | 保留用户自身 MCP | — | `multica/server/pkg/agent/codebuddy.go:62-68,111-129` |
| **ACP 家族**（Hermes / Kimi / Kiro / Grok / Qoder / Reasonix / Trae / QwenPaw / MiniMax Code / Dim / `dsh`） | **不落本机 `~/.hermes/` 等文件**；翻译为 ACP `McpServer[]` 数组直接随 `session/new` 及 `session/resume` / `session/load` 下发 | 下发空数组 | `http`/`sse` 传输受 `initialize` 返回的 `agentCapabilities.mcpCapabilities` 门控（未声明即丢弃并记告警；**仅内置 `hermes` 二进制例外豁免**）；`stdio` 不门控。MiniMax Code 0.1.2 无 `loadSession`，续跑退回新会话 | `multica/CLI_AND_DAEMON.md:506-515`<br>`multica/server/pkg/agent/traecli.go:105`<br>`multica/server/pkg/agent/qoder.go:95`<br>`multica/server/pkg/agent/dim.go:184`<br>`multica/server/pkg/agent/dsh.go:152,219` |
| **Cursor (`cursor-agent`)** | 生成隔离的 project MCP 配置与 Auth 镜像（`prepareCursorMcpConfigMirror`），支持同步外部 MCP OAuth 登录态 | 覆盖为空配置 | — | `multica/server/internal/daemon/execenv/cursor_mcp.go:123-239,313-374` |
| **OpenCode / OpenClaw / OMP / ZCode** | 转换生成 sidecar 配置文件（如 `openclaw_config.go`、`omp_mcp.go`、`opencode_v2.go`）；ZCode 走 `buildZcodeMcpServers` | 覆盖为空 | 兼容旧版 OpenCode 顶层 `mcp` 键迁移 | `multica/server/internal/daemon/execenv/openclaw_config.go:189-310`<br>`multica/server/internal/daemon/execenv/omp_mcp.go:10`<br>`multica/server/pkg/agent/opencode_v2.go:103-153`<br>`multica/server/pkg/agent/zcode.go:426,502` |
| **Amp / Factory Droid / ZeroClaw** | **不支持 Multica 托管 MCP** | — | ZeroClaw 显式隐藏 MCP 配置页；Amp/Droid 文档声明不支持托管 MCP | `multica/CLI_AND_DAEMON.md:300-301`<br>`multica/server/pkg/agent/zeroclaw.go:237-240` |

### 层 4：Apps MCP Gateway（Composio 聚合网关 + Remote OAuth MCP）

当运行启用外部应用集成（如 GitHub、Linear、Slack、Notion、Mobbin 等）时，Multica 服务端本身直接充当一层 **Streamable HTTP MCP 网关**：

1. **聚合网关 `POST /api/apps/mcp`**（`multica/server/cmd/server/router.go:1803`、`multica/server/internal/handler/connected_apps.go:1501`、`multica/server/internal/connectedapps/gateway.go:25-39`）：
   - 协议版本：`2025-03-26`，单请求体上限 `1 MiB`，单工具结果上限 `60,000` bytes。
   - 不把上百个 SaaS 工具全量塞进上下文，而是仅暴露 **5 个渐进式元工具**：
     - `apps_list`：列出当前 Agent 已开启与可请求的应用；
     - `apps_search_tools`：按意图检索目标应用的工具（单次上限 `40` 条）；
     - `apps_get_tool`：按需获取指定工具的完整 JSON Schema；
     - `apps_run_tool`：受配额、策略与人类审批门控执行工具调用；
     - `apps_request_connection`：当发起人尚未授权该 App 时发起连接审批请求并结束本轮，用户授权后由 `ResumeAfterDecision` 自动入队唤醒继续执行（`multica/server/internal/handler/connected_apps.go:1538-1565`）。
2. **远端 OAuth MCP 直连代理 `POST /api/apps/mcp/{app}`**（`multica/server/cmd/server/router.go:1804`、`multica/server/internal/handler/connected_apps_remote.go:23`、`multica/server/internal/connectedapps/remote.go:27-44`、`multica/server/internal/connectedapps/remote_gateway.go:20-31`）：
   - 内置支持如 `mobbin`（`https://api.mobbin.com/mcp`），实现 RFC 9728 / RFC 8414 OAuth 元数据发现与动态客户端注册，回调挂载于 `GET /api/apps/oauth/callback`（`multica/server/cmd/server/router.go:1807`）。
   - 工具名与 Schema 透传上游 MCP Server，但鉴权令牌由服务端密文代持，所有调用经 Multica 的权限、限流与审计拦截后转发。
3. **强制任务级鉴权**：`ClaimTask` 时调用 `ConnectedApps.AuthorizeOverlay` 现签短时 Run Bearer Token（`multica/server/internal/handler/daemon.go:3369-3377`），任务一旦进入终态立即失效（`multica/server/internal/connectedapps/gateway.go:130-137`）。

### 层 5：Daemon 本地 Remote MCP Broker

针对工作区插件声明的远端 MCP 贡献（Plugin Remote MCP），Multica 避免将第三方凭据直接下发进任务队列或环境变量：

- **源码**：`multica/server/internal/daemon/remote_mcp_broker.go:29-80`、`multica/server/cmd/server/router.go:1827`。
- **机制**：Daemon 在本机监听临时回环端口起本地 Broker，仅在连接建立时刻向服务端请求 `GET /api/daemon/tasks/{id}/plugin-mcp/{contributionId}/credential` 获取动态请求头（密钥不落 `agent_task_queue` 表也不落磁盘配置文件）。
- **硬保护上限**：单次运行最多允许 `remoteMCPMaxCalls = 256` 次调用、并发上限 `remoteMCPMaxConcurrency = 8`、单请求体上限 `1 MiB`（`multica/server/internal/daemon/remote_mcp_broker.go:29-33`）。

### 层 6：Daemon 本地 Plugin Hook MCP Server & 本机 MCP 摘要盘点

1. **Plugin Hook 合成 MCP（`plugin_hook_mcp.go`）**：
   - 源码：`multica/server/internal/daemon/plugin_hook_mcp.go:11-36,148-235`、`multica/server/cmd/server/router.go:1824`。
   - 机制：插件开发者只需写普通 HTTP Webhook 端点并在 Manifest 声明 `description` 与 `input_schema`，无需自己实现 MCP 协议；Daemon 在任务启动时动态在本地起一个遵循 MCP `2024-11-05` 的 HTTP JSON-RPC Server，将每个 Hook 合成为一个 MCP Tool；当 Agent 调用时，请求回传 Multica 服务端 `POST /api/daemon/tasks/{id}/plugin-hooks`，由服务端使用密封签名密钥请求外部插件（单次调用超时 `60s`，单请求上限 `1 MiB`）。
2. **本机已安装 MCP 非敏感盘点（`runtime_mcp.go`）**：
   - 源码：`multica/server/internal/daemon/runtime_mcp.go:16-140`。
   - 机制：扫描本机各 CLI 自带配置文件中的 MCP Server，**仅上报 `{name, transport, source}` 摘要**供 Web UI 展示能力清单，严格注释禁止上报 `url`、`headers`、`command`、`args`、`env`；同时当用户既有本机 MCP 又有托管配置时，通过 `mergeRuntimeAndAgentMcpConfig` 在本机内存合并，防止“配了一个托管 MCP 就把用户本机 MCP 全屏蔽”的误伤。

---

## 三、对 RedWhisk 与外部 Skill 集成的直接推论

1. **不存在“通过 MCP 让外部 Agent 操作 Multica”的路径**：无论是在 RedWhisk 内部做平台集成，还是在独立仓库做一个给 Claude/Codex 用的 Handoff Skill，都**不能依赖 MCP**，而应直接面向 **Multica REST API（`/api/*`）** 编写客户端/脚本（详见 [主调研报告第一章](./2026-12-10-multica-workflow-integration-dispatch-and-multi-agent-research.md#一本地需求澄清grill-with-docs--prototype-multica-自动化执行平台内集成-vs-独立-skill-深度对比)）。
2. **RedWhisk 若未来引入托管 MCP 注入，可直接复用 Multica 的 3 条工程防线**：
   - 采用统一 `{"mcpServers": ...}` 信封，明确区分 `null`（继承本机）与 `{}`（禁用本机）；
   - 将短时凭据与动态网关在任务启动时临时注入、任务结束即擦除，不写入持久化仓库配置或会话历史；
   - 对 ACP 类 Provider（RedWhisk 的 `grok` / `deepseek` / `antigravity` 目前均传 `"mcpServers": []`，见 [2026-12-04 调研](./2026-12-04-agent-issue-update-and-comment-workflow-research.md#L78)）直接随 `session/new` 与 `session/resume` 传递 `McpServer[]`，避免污染本机用户配置目录。
