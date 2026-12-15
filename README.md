# DevContext

DevContext 把开发会话里能长期复用、却无法从仓库和本地运行中获知的事实，整理成团队可共享的知识。例如，外部结算系统仍要求保留某个字段，或某个环境有特殊的发布顺序。临时排障记录、未经验证的推测和未实施的需求不应入库。一次分析可以没有任何建议。

**轨迹自动采集，分析手动触发。** 新轨迹只增加待分析数量。具有准入审批权限的成员在客户工作台点击「立即分析」后，Worker 才开始处理增量。打开页面、上传事件和等待一段时间都不会触发分析。

## 从开发会话到下一次复用

1. Codex 插件通过 UserPromptSubmit、PostToolUse 和 Stop Hook 将提示词、工具输入输出及最终回复等事件交给本机 Gateway。Gateway 将待发送事件存入 SQLite，联网后上传。一个会话可以挂载多个 Git 仓库，同一事件在组织内去重并关联到当时的仓库。
2. 在「知识库 → 目标仓库 → 变更审批」查看待分析量，手动点击「立即分析」。服务端固定本次事件范围和知识库版本。分析 Agent 核对轨迹原文与现有知识，按新增、变更、废弃给出独立建议及证据。
3. 审批人逐条勾选要采纳的内容，一次提交。没有建议或全部拒绝时，流程直接完结并推进分析进度，不生成 Git 提交。
4. 有采纳项时，应用 Agent 只接收获批建议和相关知识库内容，负责合稿、写入及必要的归档。服务端校验路径、文档格式、凭据、锁定保护和容量后，将本次变更发布为一个 Git 提交。工作台可查看 Git Diff。入库失败时保留审批决定，可重试或取消。
5. 下次会话启动时，SessionStart 加载关联仓库及该成员可读的全部通用库的常用文档清单，只包含路径、名称和描述。Codex 按需获取正文。遇到值得记录的外部背景，插件可以在任务完成后简短询问一次，补充信息随会话保留，等待下次手动分析。

同一知识库只允许一个未完结的审批流程，临时写入授权与审批流程互斥。需要直接整理知识时，由审批人在「知识内容」开启「临时授权整理」，指定成员和时长（5～240 分钟，默认 30 分钟）。授权可提前收回。

## 组织、权限与知识库

平台管理员在 `/admin/` 创建组织、添加客户账号、指定组织管理员。组织管理员在 `/user/` 的「组织管理」中维护成员、知识库和权限，并拥有本组织全部知识库的准入审批权限。普通成员按库获得无访问、只读或准入审批权限，成员单独设置优先于库的默认权限。

| 能力 | 绑定 Git 仓库的知识库 | 通用知识库 |
| --- | --- | --- |
| 创建 | 首次收到关联事件时自动创建，也可按远端地址预建 | 默认有 `@environment`，可另建 `@<slug>` |
| 维护 | 手动触发轨迹分析、审批发布，或临时授权整理 | 人工维护，通过临时授权整理 |
| 目录 | `domain/` 业务口径、`decisions/` 架构取舍、`external/` 外部契约、`runtime/` 环境与发布，每类只放一层文件 | 支持多层英文目录 |
| 容量 | 常用区默认 64 KB，组织和单库可配置 32～256 KB | 无常用区总容量限制 |
| 归档 | 可锁定常用文档，仍然有效的低频文档可移至 `archive/<原路径>`，不计入常用区 | 不提供归档和锁定 |

两类库都使用带 YAML Frontmatter 的 Markdown。文件名使用小写英文 slug，`name` 使用英文标识，`description` 用不超过 500 个字符说明适用场景。正文非空。不要写入密码、令牌或带凭据的 URL，只记录获取权限的途径。

~~~markdown
---
name: settlement-compatibility
description: 修改订单回调前阅读，说明财务系统的对账约定。
---

# 结算对账

财务系统按原订单号对账。修改回调字段前，先与财务团队核对兼容方案。
~~~

| MCP 工具 | 用法 |
| --- | --- |
| `read_knowledge(project, path?)` | 省略路径列出常用文档，指定路径读取完整文档，包括归档文件 |
| `search_archive(project, query, category?, limit?)` | 按关键词和可选分类检索仓库归档，返回匹配片段 |
| `write_knowledge(project, action, path, …)` | 授权有效时写入、删除、归档或恢复。写入提供完整 `markdown`，可传 `baseline` 检查版本 |

`project` 填 Git 远端地址或通用库标识。删除用于已失效的内容，历史 Git 版本仍可追溯。

### 服务端分析 Agent 的知识工具

分析任务入队时固定项目和发起人可读通用库的 Git 版本。每次访问都会重新检查权限。分析建议只针对当前项目。

- `query_knowledge(keywords)` 按任一关键词检索当前项目常用区、归档区和通用库，返回匹配文档总数、路径、描述、命中次数和摘要。每页最多 20 篇。
- `read_knowledge(path)` 按清单或搜索结果中的路径读取原始 Markdown，例如 `external/payment.md`、`archive/external/payment.md` 或 `@environment/runtime/proxy.md`。

每次工具返回最多 8,000 个序列化字符。出现 `next_offset` 时把它作为 `offset` 传回同一工具继续读取，搜索按文档计，正文按原文字符计。开发端 MCP 仍使用上表中的接口。

## 启动后端

准备 Docker Engine 26+ 与 Docker Compose v2。从仓库根目录执行。已有部署请保留原有 `.env`。

~~~sh
cp .env.example .env
# 填写 POSTGRES_PASSWORD、DEVCONTEXT_ADMIN_PASSWORD 和 OPENAI_API_KEY
docker compose up -d --build --wait
docker compose ps
~~~

Compose 启动 PostgreSQL、FastAPI 和 Worker。初始管理员账号为 `admin@localhost`。后端在启动时执行数据库迁移。升级前请同时备份 PostgreSQL 的 `devcontext_pgdata` 卷和 `DEVCONTEXT_DATA` 下的 `repos/`，后者默认位于 `~/.local/share/devcontext-dev/repos/`。旧版知识格式与 V2 不同，升级前应在副本上核对存量文档和待审任务。

| 入口 | 默认地址 |
| --- | --- |
| 平台管理端 | http://127.0.0.1:17865/admin/ |
| 客户工作台 | http://127.0.0.1:17865/user/ |
| API 文档 | http://127.0.0.1:17865/docs |
| 员工电脑上的 Gateway | http://127.0.0.1:17867/ |

- 正式部署使用 HTTPS 反向代理转发到 `127.0.0.1:17865`，设置 `DEVCONTEXT_HTTPS=1`。员工电脑上将 `DEVCONTEXT_API` 指向该 HTTPS 地址。私有 CA 环境可用 `DEVCONTEXT_CA_CERT` 指定已核验的 PEM 文件。
- Worker 使用 OpenAI Agents SDK。默认模型为 `gpt-6.2-sol`，推理强度为 `high`，阶段一上下文压缩阈值为 100000 tokens，可在 `.env` 配置。阶段一最多 20 轮、300 秒。阶段二每次最多 4 轮、300 秒，文档校验失败时总计最多尝试 3 次。
- 阶段一首次查询轨迹时为当前任务打开一个 PostgreSQL 专用会话，结束时释放。普通查询的可滚动游标只保存排序后的事件 ID，分组查询保存聚合行。提交事务后仍要使用同一数据库会话。Compose 通过 `DEVCONTEXT_WORKER_TEMP_FILE_LIMIT` 限制每个 Worker 数据库进程的临时文件总量，默认 128 MB，包含排序和游标文件。超限会报错，需缩小查询范围。自管 PostgreSQL 可由管理员在数据库角色上设置 `temp_file_limit`，并移除 Compose 的 `PGOPTIONS` 覆盖。
- API 与 Worker 默认先读取单库容量，再读取组织设置。只有显式设置 `DEVCONTEXT_KNOWLEDGE_BYTES` 时才统一覆盖这两项。
- 轨迹可能含有敏感业务信息。上线前应确认采集范围、存储权限和模型使用范围。知识写入时的凭据检查不代表原始轨迹已经脱敏。

## 构建并安装本机插件

源码安装需要 Git、curl、Rust/Cargo、Python 3.11+ 和可在 PATH 中运行的 Codex CLI。先启动后端，再在员工电脑上执行以下命令。仓库包含已构建的界面资源，修改前端后须先重新构建对应界面。

**Windows PowerShell**

~~~powershell
cargo build --locked --release --manifest-path apps/gateway/Cargo.toml
$gateway = ".\apps\gateway\target\release\devcontext-gateway.exe"
python scripts/install_plugin.py --binary $gateway
& $gateway serve
~~~

**macOS / Linux**

~~~sh
cargo build --locked --release --manifest-path apps/gateway/Cargo.toml
gateway=./apps/gateway/target/release/devcontext-gateway
python3 scripts/install_plugin.py --binary "$gateway"
"$gateway" serve
~~~

- 安装脚本调用 Gateway 的 `install-plugin` 注册本地市场。四个同步 curl Hook 分别请求本机 `/context` 或 `/capture`，MCP 连接 `/mcp`。首次切换后重启 Codex 并检查 `/hooks`。Gateway 未运行时，事件无法进入本地队列。
- 桌面应用会自行启动 Gateway。使用桌面应用时，将 `--binary` 指向同版本的配套 Gateway，不要再在相同端口启动第二个进程。
- 默认本机数据目录为 `~/.devcontext`。自定义时，给常驻进程设置 `DEVCONTEXT_GATEWAY_HOME`，安装时传入相同的 `--gateway-home`。自定义 `DEVCONTEXT_PORT` 时也需保持一致。切勿把服务端知识仓库路径当作 Gateway 数据目录。

### 接入验收

1. 在 Gateway 选择「使用客户工作台授权」，登录客户账号，核对设备码并确认。在 Codex 检查插件和 Hooks 信任状态，重新开启会话。用 `codex plugin list` 核对启用版本。
2. 在已配置 Git 远端的项目中开启新会话。Gateway 从 Codex 本地项目索引的 `threads.project_id` 和 `project_roots` 获取挂载目录。没有映射时尝试 Hook 工作目录。找不到 Git 远端时不采集该事件。
3. 在工作台确认出现待分析轨迹，尚无新分析任务。由审批人点击「立即分析」。若产生建议，核对原文、选择采纳项并查看最终 Git Diff。
4. 新会话应可按清单调用 `read_knowledge`。如果仍只看到旧工具，请检查 Gateway 和后端连接，并重启 Codex 重新发现工具。

## 开发与回归

| 目录 | 用途 |
| --- | --- |
| `apps/gateway/`、`apps/desktop/` | Rust Gateway、SQLite 队列、Tauri 桌面与托盘 |
| `integrations/codex/` | 插件清单、Hooks、MCP、读取与轻问两个 Skill |
| `analysis/skills/` | 分析和应用两个阶段的 Agent 指令 |
| `server/` | API、Worker、证据查询、Git 发布、PostgreSQL 表与迁移 |
| `frontend/src/` | React + TypeScript，管理端、客户工作台与 Gateway 共用组件 |
| `tests/`、`tests/e2e/` | 服务端和 Gateway 回归、Chromium 工作台验收 |
| `prototypes/` | 历史静态原型，数据仅存于浏览器 |

### 前端和桌面

~~~sh
npm --prefix frontend ci
npm --prefix frontend run typecheck
npm --prefix frontend run build
~~~

单独开发可运行 `dev:console`（5173）或 `dev:gateway`（5174）。`build:console` 输出到 `server/web/`，`build:gateway` 输出到 `apps/gateway/ui/`。Gateway 界面嵌入 Rust 二进制，构建界面后需重新编译 Gateway。

安装当前平台的 Tauri 2 原生依赖和 Node.js 后，运行 `python3 scripts/build_desktop.py --debug`（Windows 使用 `python`）。脚本构建 Gateway 界面与配套进程，再打包 macOS 应用或 Windows NSIS 安装器。关闭窗口隐藏到托盘。开发构建不会发布 Release。

### 发布与更新

- 客户端修改 `apps/desktop/tauri.conf.json` 和两个 Rust 包的版本，更新 Cargo.lock 后推送对应 `client-vX.Y.Z` 标签。插件单独修改 `integrations/codex/.codex-plugin/plugin.json` 并推送 `plugin-vX.Y.Z`。两类版本独立递增。
- GitHub Actions 校验版本，构建并签名，生成 Release 草稿。发布前检查附件和更新说明。仓库变量 `DEVCONTEXT_UPDATE_PUBLIC_KEY` 应与桌面配置一致，Actions Secrets 使用 `TAURI_SIGNING_PRIVATE_KEY` 和 `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`。只允许可信发布人员创建发布标签。
- 后端按需同步 GitHub 正式版信息，缓存五分钟。桌面端启动、登录、每四小时和手动检查时上报本机版本。员工点击后才从 GitHub 下载并验签。客户端更新会重启自身，插件更新后请重启 Codex。管理员可查看每位启用成员最后一次上报的版本。

### 服务端、Gateway 和浏览器测试

准备独立的 PostgreSQL 测试库、uv 和 Git。可在测试环境用 `docker compose up -d --wait db` 启动数据库。设置 `DATABASE_URL` 指向测试库，示例中的密码应替换为测试配置的 `POSTGRES_PASSWORD`。

~~~sh
export DATABASE_URL='host=127.0.0.1 port=17866 dbname=devcontext user=devcontext password=TEST_DB_PASSWORD'
cargo build --locked --manifest-path apps/gateway/Cargo.toml
cargo test --locked --manifest-path apps/gateway/Cargo.toml
uv run --frozen python -m pytest -q tests/test_agent.py tests/test_pipeline.py tests/test_gateway.py tests/test_releases.py
uv run --frozen --group e2e playwright install --only-shell chromium
uv run --frozen --group e2e python -m pytest -q tests/e2e
~~~

PowerShell 使用 `$env:DATABASE_URL = '…'`。已有可用的 Chromium 时，可把 `DEVCONTEXT_TEST_CHROMIUM` 设为其可执行文件的绝对路径。Gateway 测试默认查找 debug 构建，缺少二进制时会跳过。浏览器测试共用一个浏览器上下文验证双控制台登录、跨页授权、手动分析、部分采纳、两阶段发布、Git Diff 和临时授权收回。它使用独立数据库 schema、临时 Git 仓库和模拟的模型输出，无需调用线上模型。

设计背景见[知识体系 V2](docs/knowledge-v2-prd.md)和[组织管理 V2.1](docs/org-admin-v2.1-prd.md)。
