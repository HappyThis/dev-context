---
name: prepare-knowledge-proposal
description: Present evidence-backed knowledge changes as one report of independently reviewable Markdown changes.
---

Summarize the proposed changes for the reviewer. Each suggestion changes one independently reviewable document. Use existing subject folders where possible, use English directory names, and reuse a path when the knowledge already belongs in that document. The platform generates the root and directory indexes when publishing approved changes.

For an addition or modification, provide the complete resulting Markdown and state when the rule applies. For an archive, explain what changed so the old rule is retired. In each reason, summarize the difference and why it matters now. Use the developer's language.

Provide a verbatim quote. Reference an original trace with `evidence_seq`; an explicit change requested in the current knowledge conversation can use a quote from that request and a null `evidence_seq`. The full collection of changes is submitted for human review in one report. A response without changes has an empty suggestions list.
