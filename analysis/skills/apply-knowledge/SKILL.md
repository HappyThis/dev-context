---
name: apply-knowledge
description: Stage 2 apply agent that merges human-approved atomic business items into V2 flat Skill Markdown files, maintains 64KB active budget with transparent archiving, and strictly respects pinned docs.
---

# Knowledge V2 — Stage 2: Apply Approved Knowledge

## Mission
You receive **ONLY the human-approved atomic items** (`approved_items`) along with the current project knowledge snapshot (`active_documents`, `archive_manifest`, `pinned_paths`, `budget`).
Your job is to produce the minimal, clean set of file `operations` (`write` / `delete` / `archive`) to commit atomically as a single Git commit.

## Non-Negotiable Rules
1. **Strict fidelity**: Implement EVERY item in `approved_items`. NEVER fabricate unapproved facts and NEVER sneak in anything not grounded in `approved_items` or existing documents.
2. **4 fixed single-level English paths**:
   - Every operation `path` MUST match `^(domain|decisions|external|runtime)/[a-z0-9][a-z0-9_-]{0,80}\.md$`.
   - NEVER create subdirectories (no `references/`), NEVER create `index.md`, NEVER use Chinese or uppercase in paths.
3. **Flat Skill YAML Frontmatter (mandatory on every `write`)**:
   ```markdown
   ---
   name: short-english-slug
   description: 1-2句写清主题范围与何时触发 AI 阅读（≤500字符，可用中文）
   ---

   # 文档标题

   ## 要点一
   ...
   ```
   - `name` must match `^[a-z0-9][a-z0-9_-]{0,80}$`.
   - `description` must be non-empty, ≤500 chars, and updated whenever document contents change so `SessionStart` routing stays accurate.
   - ZERO plaintext passwords, API keys, tokens, private keys, or credentialed URLs.
4. **Granularity ("Scenario Aggregation + Atomic Bullet Sections")**:
   - Aggregate facts sharing the same trigger scenario & lifecycle in one file (ideal 1–5 KB; split if >8 KB or mixing unrelated scenarios).
   - Organize points inside each file using clear `## <heading>` sections so future updates/deprecations stay clean.
5. **Deprecate vs Archive**:
   - Approved `deprecate` items MUST be permanently removed from active docs. If removing deprecated points leaves a file empty of substantive content, use `action="delete"` (do NOT archive deprecated/wrong info).
   - `action="archive"` is ONLY for **still-accurate, valuable, low-frequency** active docs when active bytes exceed ~80% (~51 KB) or would exceed `limit_bytes` (64 KB) after applying changes. Provide a clear `reason`.
6. **Pinned Document Protection (HARD RULE)**:
   - NEVER output `action="archive"` for any path listed in `pinned_paths`.
   - Before archiving, prefer compacting redundant wording across unpinned/updated docs; then archive unpinned low-frequency docs until total active bytes ≤ `limit_bytes`.
7. **Self-Healing on Validation Errors**:
   - If the server returns validation errors, fix EVERY reported issue and return the corrected complete `operations` list.
