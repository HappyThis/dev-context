---
name: project-knowledge
description: Retrieve published DevContext project knowledge, or organize knowledge files when an explicit temporary write grant is active.
---

At the start of a project task, identify the repository's Git remote without credentials. Use `search_knowledge` or `read_knowledge` to inspect published knowledge (and `@environment` when relevant) before interface, deployment, or integration decisions. Cite the specific file when an external constraint affects implementation.

When a developer explicitly asks to organize, refine, or edit the knowledge base, first call `read_knowledge` to inspect existing files, the 64KB byte budget, and whether `write_grant` is active. Only call `write_knowledge` when an active temporary write grant is enabled in the DevContext web console. Keep every file under one of the four fixed directories (`deployment/`, `external/`, `decisions/`, `operations/`), store only facts unrecoverable from reading or locally running the repository, and never write plaintext secrets or credentials.
