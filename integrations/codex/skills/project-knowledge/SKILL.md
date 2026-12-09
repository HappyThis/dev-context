---
name: project-knowledge
description: Use DevContext MCP tools (`read_knowledge`, `search_archive`, `write_knowledge`) to read active/archived shared knowledge and directly write or organize knowledge when the user asks.
---

# DevContext 共享知识读写规范（V2）

## 1. 读取知识（1M 上下文路由）
- **开局直读清单**：会话启动时 `SessionStart` 已自动注入当前关联项目知识库与全局共享库（`@environment`）常用区的全量文档描述清单（`path`、`name`、`description`）。
- **按需读全文**：审阅开局描述清单，凡命中当前任务场景，立即调用 `read_knowledge(project, path)` 读取全文，并将其中红线/约束显式体现在方案与实现中。
- **按需搜归档**：遇到历史架构方案、已下线模块、早期约定或开局清单未覆盖的背景时，主动调用 `search_archive(project, query, category?)` 检索项目归档冷区；确认相关后再用 `read_knowledge(project, path="archive/...")` 读全文。（注意：`@environment` 全局库无归档区。）

## 2. 写入与整理知识（直连 `write_knowledge`）
当用户明确要求记录、修订、整理、归档或删除知识时，**直接调用 `write_knowledge`**（无需先调用 `read_knowledge` 探测权限）。

### 严格合规由 AI 保证
- **项目库路径**：仅允许 4 大固定分类下的单层小写英文 `.md`：
  - `domain/<slug>.md`（业务与产品口径）
  - `decisions/<slug>.md`（架构与取舍）
  - `external/<slug>.md`（外部依赖与契约）
  - `runtime/<slug>.md`（环境与发布运维）
- **全局库（`@environment`）路径**：允许自由目录层级，但每段目录名与文件名必须为小写英文 slug 且以 `.md` 结尾（禁止中文/空格/特殊字符）。
- **强制 YAML Frontmatter**（两类库通用）：
  ```markdown
  ---
  name: short-english-slug
  description: 1~2 句写清主题范围与何时触发 AI 阅读（≤500 字符，可用中文）
  ---

  # 标题

  ## 要点一
  ...
  ```
- **严禁明文凭据**：绝不写入密码、API Key、Token、私钥或带凭据的 URL，只记录凭据获取入口。
- **粒度准则**：同一触发场景且同生命周期的要点聚合在同一篇（1~5 KB），内部用 `##` 分条原子化；超过 ~8 KB 或混杂无关场景时拆分。

### 错误处理与用户引导
1. **返回 `403`（无临时写入授权）**：简洁引导用户前往返回消息中的工作台页面开启「临时授权整理」，开启后再继续写入。
2. **返回 `422`（格式/路径/Frontmatter/密钥不合规）**：按报错信息自行修正后立即重试提交。
3. **返回 `409`（项目库触及 64 KB 精炼上限）**：向用户清晰说明返回的两条方案——
   - **方案一（推荐）**：将低频但仍有参考价值的非锁定文档通过 `write_knowledge(action="archive")` 移入可检索归档区（不丢失知识）；
   - **方案二**：由 Codex 精简或合并现有常用区文档释放空间；
   待用户确认后再执行对应操作并完成写入。
