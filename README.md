# DevContext

DevContext 从 Codex 开发会话提取值得复用的项目知识。一个 Codex 项目可以挂载多个 Git 仓库，每个事件在所属组织内存一份，并关联该事件发生时挂载的仓库。后台 Codex 根据分析 Skill 核对证据，客户审批后的 Markdown 通过 Git 发布，后续会话可用 MCP 检索。

## Docker Compose 部署后端

服务器需要 Docker Engine 26+ 和 Docker Compose v2。获取项目代码后，在仓库根目录执行：

```sh
cp .env.example .env
# 编辑 .env，填写数据库密码、初始管理员密码和 Codex API 密钥。
docker compose up -d --build --wait
docker compose ps
```

Compose 启动 PostgreSQL、FastAPI 和 Worker，并构建按任务启动的 Codex 镜像。`runner-image` 服务完成后会正常退出。服务器的宿主机只需要 Docker 和 Compose，Python、Git 和 Codex CLI 都在各自使用的镜像中。Worker 通过宿主的 Docker socket 启动临时容器，每个临时容器只挂载当前任务的只读输入和独立输出目录。

分析和知识对话默认使用 GPT-6.2 Sol（`gpt-6.2-sol`），推理强度为 `high`。可在 `.env` 中用 `CODEX_MODEL` 和 `CODEX_REASONING_EFFORT` 覆盖这两个设置。

管理端和客户工作台仍通过 `127.0.0.1:17865` 访问，首次初始化的管理账号为 `admin@localhost`。仅查看页面时可以使用 SSH 端口转发。给员工接入时，通过 HTTPS 反向代理指向 `127.0.0.1:17865`，设置 `DEVCONTEXT_HTTPS=1`，并将开发电脑上 Gateway 的 `DEVCONTEXT_API` 指向该 HTTPS 地址。

数据库保存在 `devcontext_pgdata` 卷，已发布知识保存在 `DEVCONTEXT_DATA` 下的 `repos/`，默认 `~/.local/share/devcontext-dev/repos/`。两处数据应一起备份。从旧版宿主机部署迁移时，先停掉原 API 和 Worker，继续使用原有的 `DEVCONTEXT_DATA` 和数据库密码。已有账号的密码保持原值。`docker compose down` 停止服务并保留数据库和知识文件。

## 本地运行

本地后端也按上面的方式用 Compose 启动。需要从源码联调 Gateway 时，在开发电脑上用 Rust/Cargo 构建并启动它：

```sh
cargo build --locked --manifest-path apps/gateway/Cargo.toml
./apps/gateway/target/debug/devcontext-gateway serve
```

Windows 运行 `.\apps\gateway\target\debug\devcontext-gateway.exe serve`。Gateway 的令牌与离线队列在 `~/.devcontext`，可用 `DEVCONTEXT_GATEWAY_HOME` 更改。试用环境使用私有 CA 或自签名证书时，将 `DEVCONTEXT_CA_CERT` 指向事先核对过的 PEM 证书文件。Gateway 会以该证书作为后端的信任根，并继续校验后端地址。

| 入口 | 地址 |
|---|---|
| 平台管理端 | http://127.0.0.1:17865/admin/ |
| 客户工作台 | http://127.0.0.1:17865/user/ |
| 本机 Gateway | http://127.0.0.1:17867/ |
| API 文档 | http://127.0.0.1:17865/docs |

三个静态设计原型归档在 `prototypes/`。从仓库根目录启动静态服务后访问 `/prototypes/`，也可直接打开 `prototypes/index.html`。原型数据保存在浏览器里。

## 回归测试

测试需要 Git、Python 3.11+、uv、Rust/Cargo 和 PostgreSQL。可以用测试配置的 `.env` 启动数据库，连接字符串里的密码与 `.env` 的 `POSTGRES_PASSWORD` 一致：

```sh
docker compose up -d --wait db
export DATABASE_URL='host=127.0.0.1 port=17866 dbname=devcontext user=devcontext password=TEST_DB_PASSWORD'
cargo build --locked --manifest-path apps/gateway/Cargo.toml
cargo test --locked --manifest-path apps/gateway/Cargo.toml
uv run --frozen python -m pytest -q
```

在 PowerShell 中用 `$env:DATABASE_URL = '…'` 设置同一连接字符串。如需运行浏览器回归，再执行：

```sh
uv run --frozen --group e2e playwright install --only-shell chromium
uv run --frozen --group e2e python -m pytest -q tests/e2e
```

测试使用独立的 PostgreSQL schema、临时知识库和随机监听端口。

## 接入与验收

1. 在管理端创建组织、添加客户，可随机初始化密码。用客户账号登录客户工作台。
2. 在 Gateway 页面选「使用客户工作台授权」。在浏览器核对设备码并确认，Gateway 将轮询并取得当前组织的设备凭据。停用账号会使后端拒绝它的所有会话。
3. 安装 Codex 插件。它包含 Hook、知识检索 Skill 和 stdio MCP。MCP 与 Hook 都连接本机 Gateway。可从源码为本机客户端注册插件：
   ```sh
   python3 scripts/install_plugin.py --binary apps/gateway/target/debug/devcontext-gateway
   ```
   Windows 指定同目录的 `devcontext-gateway.exe`。使用独立的 `CODEX_HOME` 和 `DEVCONTEXT_DATA` 可以在测试配置内演练安装。如果服务使用自定义数据目录，安装时传入同一目录的 `--gateway-home`。安装后在 Codex 确认 Hooks 信任，开启新的本地项目会话。采集从新事件开始；有项目映射时关联映射中的 Git 仓库，未映射时使用 Hook 工作目录的 Git 远程地址。
4. 在挂载 Git 仓库的 Codex 项目中提出真实背景约束。Gateway 读取 Codex 本地项目索引中的会话归属与全部挂载目录，通过 Git 取得远端地址，去除凭据后生成快照。当前适配器依赖桌面版使用的 `threads.project_id` 和 `project_roots` 表。未知会话或缺少 Git 远程地址时不会根据目录名推断归属。
5. 客户工作台选择项目并点击「立即分析」。查看事件进度和建议，勾选并提交。未勾选项计为反对。已发布文件能在项目知识页查看，也能通过插件的 `search_knowledge` 工具检索。
6. 在项目知识页选择文件并发起对话，Worker 用同一份 Skill 和该用户在此项目的对话历史生成回复和可选的完整 Markdown 草稿。保存时校验基线，写入新的 Git 版本。

## 运行和数据边界

- **采集。** Rust Gateway 在本机 SQLite 事务中记录挂载快照和待发送事件，上传成功后清除队列项。事件 ID 和服务端唯一约束共同处理重试。队列按后端与组织隔离。当前适配器支持有远程 URL 的 HTTP(S)、SSH 和 Git 仓库。
- **隔离分析。** Worker 每次启动新的临时 Codex 会话和工作目录，分析与用户对话分别保存。Skill 提供准入标准，Agent 自行决定检索历史的顺序。输入包括本组织的增量范围、历史轨迹、有效知识、归档版本、分析事件和历史决定。数据库保存每次运行用的 Skill 指纹、知识基线和覆盖范围。SSE 可以重放已保存的进度。
- **模型运行方式。** Worker 为每个任务启动单独容器，容器仅挂载该组织的只读任务快照和本次结果目录。专用 MCP 工具可分页查询证据。分析镜像由 Compose 构建，Worker 从 `.env` 获取 `CODEX_API_KEY`。
- **知识发布。** 知识正文保存在每个项目独立的 bare Git 仓库中，数据库中的提交指针决定生效版本。报告提交按项目加锁。旧基线、旧报告和重复提交分别处理；报告生成期间发生审批时，新分析从实际审过的轨迹截止点继续。空选也保存反对记录。手工发布同样检查基线与审批人权限。
- **配置。** 自动分析周期默认 86400 秒，`DEVCONTEXT_ANALYSIS_INTERVAL=0` 关闭定时调度。开发默认容量为每个知识库 65536 字节，`DEVCONTEXT_KNOWLEDGE_BYTES` 可调整。管理员按知识库设置成员的无访问、只读知识、审阅变更或审批发布权限。同组织成员默认只能阅读和检索已发布知识，审阅权限开放分析、项目对话与建议依据，审批发布权限另可提交决定及保存文件。正式 HTTPS 部署需设置 `DEVCONTEXT_HTTPS=1` 并配置独立密钥、存储和备份。
- **共享环境知识。** 新建组织时创建 `@environment`。其分析可以阅读组织所有项目的证据；项目知识则从挂载关联取增量范围。SessionStart 会尝试载入环境索引和仓库知识描述，已发布文件按需检索。

## 构建桌面端

```sh
python3 scripts/build_desktop.py --debug
```

脚本先构建当前平台的 Rust Gateway，然后以 sidecar 形式打入 Tauri 2 应用。macOS 生成 .app，Windows 构建 NSIS 安装器。构建需要该平台的 Tauri 原生编译依赖与 Node.js。关闭窗口会隐藏到托盘，托盘菜单可以重新打开或退出。网页和桌面共用 Gateway 界面。

签名更新渠道使用编译时的 `DEVCONTEXT_UPDATE_PUBLIC_KEY` 和 GitHub Releases 上的 `latest.json`。发布更新还需要对应签名私钥、按平台产生签名产物并上传；本仓库的开发构建不会发布 Release。桌面进程在安装前要求它启动的 Gateway 正常停止，安装后重新启动。OS 登录自启动、正式签名公证以及安装后健康检查失败时的整包回滚仍需发行测试。

## 目录

```text
apps/gateway/           Rust 常驻进程、Hook、MCP 和本机页面
apps/desktop/           Tauri 桌面应用与更新控制
integrations/codex/     可安装的 Codex 插件
analysis/skills/        两类 Agent 共用的分析 Skill
server/                 API、PostgreSQL 数据模型、Git 发布、Worker
server/web/app.js       Web 登录态、导航和路由入口
server/web/admin/       管理端组织、客户账号、知识库权限
server/web/customer/    客户项目、审批、知识编辑与 Agent 对话
server/web/shared/      共用登录、API 请求、阅读器与基础样式
prototypes/             归档的管理端、客户端和 Gateway 静态原型
tests/                  权限、队列、幂等、版本竞争和发布回归测试
tests/e2e/              用 Chromium 验证权限、跨页选人、审批发布和知识检索
```
