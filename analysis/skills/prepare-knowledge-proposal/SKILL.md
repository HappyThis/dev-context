---
name: prepare-knowledge-proposal
description: Present evidence-backed knowledge changes as one report of independently reviewable Markdown changes.
---

Summarize the proposed changes for the reviewer. Each suggestion changes one independently reviewable document. Use existing subject folders where possible, use English directory names, and reuse a path when the knowledge already belongs in that document. The platform generates the root and directory indexes when publishing approved changes.

Choose one action per document. Use `add` for new knowledge, `delete` for misleading, contradictory, or redundant knowledge that should leave the active library and the archive search, `archive` for knowledge with little current use that still has historical value, and `modify` for an existing document that needs a correction or extension.

For additions and modifications, provide the full resulting Markdown and state when the rule applies. In `non_code_context`, identify the evidence-backed fact that lies outside the repository and explain why it is not discoverable there. If you cannot identify that fact, omit the suggestion. Use null for the non-code context of a deletion or archive. The `reason` is the short description shown to the reviewer. State the actual knowledge that will change in one or two sentences. Use the developer's language.

Provide a verbatim quote. Reference an original trace with `evidence_seq`; an explicit change requested in the current knowledge conversation can use a quote from that request and a null `evidence_seq`. The full collection of changes is submitted for human review in one report. A response without changes has an empty suggestions list.
