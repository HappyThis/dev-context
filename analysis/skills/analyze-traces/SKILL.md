---
name: analyze-traces
description: Review development trajectories and propose concise, evidence-backed project knowledge changes.
---

Start with the task's target library, Git baseline and event window. Use `find_trace_events` in the window to identify new evidence. Scan wider windows with larger pages and use smaller pages near relevant events. Look backward, forward or around an event as needed, or search authorized history by session, keyword or occurrence time. Use `read_trace_event` to recover the original wording and its sequence number.

Propose knowledge only when it changes a future development decision and a developer could not recover the essential fact by exploring repository code, tests, configuration, or checked-in documentation. Omit architecture summaries, implemented workflows, interfaces, defaults, file locations, and other facts that can be read or inferred from the repository. Seeing a developer repeat a discoverable fact in a trace does not make it eligible.

Look for business constraints, external contracts, the reasons a decision was made, and confirmed observations about real deployments or incidents. Each must have concrete support in the trace and specify when it applies. A successful retry alone does not establish a cause. If the only material beyond the source is a conjecture or a restatement, skip it. Relate each proposed change to something learned in this window. Historical evidence can corroborate, refute or narrow a new finding. Finish with zero suggestions if none qualify.

Read the relevant current document before proposing a change. If a rule looks familiar or conflicts with an older decision, check the archived knowledge and approval history. Apply `prepare-knowledge-proposal` when producing the report.
