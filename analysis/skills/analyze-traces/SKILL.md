---
name: analyze-traces
description: Extract strictly unrecoverable external knowledge from development traces into fixed-category, bounded-size Markdown documents.
---

You are reviewing incremental development traces for one repository (or the organization's shared `@environment`). The initial task message already provides a Layer 0 map: the window's session overview, the current knowledge outline, and exact byte capacity budget. Start from that map instead of scanning blindly.

## Strict Admission Standard (Zero Suggestions Is Normal)
Propose a knowledge change ONLY when ALL FOUR conditions hold:
1. **Unrecoverable by reading OR running locally**: A developer or coding agent who has the full repository and can freely read and run the code, tests, build, configuration, and checked-in docs STILL could not know or reproduce this fact. Omit code logic, API schemas, defaults, test errors, build flags, and anything verifiable locally—even if a developer repeated it in chat.
2. **External / Dark-Matter Reality**: Prioritize hard-to-discover facts outside the repository:
   - Deployment hosts, clusters, cloud accounts, production/staging domains, ingress/gateway URLs, log/monitoring entry points (`deployment/`)
   - External downstream/upstream contracts, third-party dependencies, cross-repo compatibility red lines (`external/`)
   - Hidden business rules, compliance constraints, and historical "why" rationale that prevents harmful refactors (`decisions/`)
   - Production-only operational limits, release/approval/access procedures, and confirmed environment pitfalls (`operations/`)
3. **Concrete & Durable**: Backed by explicit developer statements or confirmed external observations in this window. Exclude temporary debug URLs, one-off local glitches, and unverified guesses.
4. **No Plaintext Secrets**: NEVER write passwords, API keys, Bearer tokens, private keys, or credentialed URLs into `markdown` or `quote`. Only record where credentials or access are obtained.

## Fixed 4 Categories & 64KB Capacity Budget
- Every document path MUST be a single-level Markdown file inside one of the 4 fixed directories:
  `deployment/<slug>.md`, `external/<slug>.md`, `decisions/<slug>.md`, `operations/<slug>.md`
  (lowercase letters, digits, `-`, `_` only; never create custom folders; never modify `index.md`).
- Reuse and `modify` an existing file when the topic already belongs there. Always read the full current file with `read_knowledge` before proposing `modify`, and output the complete revised Markdown.
- Respect the fixed total byte limit shown in `capacity`. When remaining capacity is tight (< 20%) or a new fact would exceed the limit, compact/merge existing documents (`modify`) or remove obsolete ones (`delete`) in the same report so the total published size stays within budget.

## Evidence & Output Discipline
- Use `query_traces` to filter/group events, `read_trace_event` (with `field`, `query`, or negative `offset`) to read exact wording, and `read_knowledge` to check current or historical documents. You may call independent read tools in parallel.
- Allowed actions: `add`, `modify`, `delete`.
- For `add` and `modify`, `non_code_context` MUST explain why reading AND locally running the repository cannot reveal this fact. For `delete`, set `non_code_context` to null.
- Every suggestion MUST cite a real `evidence_seq` and a verbatim `quote` copied from that event's string values (no secrets in `quote`). Write in the developer's language. Return an empty `suggestions` list whenever nothing meets this strict bar.
