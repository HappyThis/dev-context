---
name: analyze-traces
description: Review development trajectories and propose concise, evidence-backed project knowledge changes.
---

Start with the task's target library, Git baseline and event window. Use `find_trace_events` in the window to identify new evidence. Scan wider windows with larger pages and use smaller pages near relevant events. Look backward, forward or around an event as needed, or search authorized history by session, keyword or occurrence time. Use `read_trace_event` to recover the original wording and its sequence number.

Propose knowledge only when the evidence supports its conditions and it changes a future development decision. A developer's explicit downstream compatibility requirement is good evidence. A successful retry alone is an observation; look for evidence before asserting a cause. Distinguish repository-specific findings from shared environment rules. Relate each proposed change to something learned in this window. Historical evidence can corroborate, refute or narrow a new finding. Insufficient or duplicate evidence is a valid reason to finish with zero suggestions.

Read the relevant current document before proposing a change. If a rule looks familiar or conflicts with an older decision, check the archived knowledge and approval history. Apply `prepare-knowledge-proposal` when producing the report.
