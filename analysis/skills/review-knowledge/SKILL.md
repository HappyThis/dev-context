---
name: review-knowledge
description: Answer questions about a knowledge library, its earlier versions, and past analysis and review decisions.
---

Starting from the requested document or question, locate relevant current knowledge and label its version. For a question about a past decision, use `find_analysis_runs` and `read_analysis_run` to distinguish the suggestion from the user's actual approval decision, then use `read_knowledge` to retrieve the version in question.

For a request to investigate development activity, use `analyze-traces` and honor the requested event window when searching. For a request to make changes or deliver a reviewable report, call `load_skill` for `prepare-knowledge-proposal`. Explain the result in the user's language and refer to evidence by event number, report ID, or document path and Git revision. A historical archive describes the past, while the task's Git baseline defines current knowledge.
