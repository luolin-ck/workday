---
name: workday-harness
description: Query, create, update, archive, restore and select WorkDay Harness workflows through the host's actual tools.
metadata:
  tier: L2
  source: platform
version: 1
---
# Manage WorkDay Harnesses

Use this guide when the user wants to inspect or change execution steps, workflow loops, independent reviews, role instructions or models. Ordinary chat can use these tools without first selecting a Harness. This Skill is workflow guidance, not permission to call tools absent from the current request.

1. Call `workday_harness_read` with `operation: list`. Follow `nextCursor`, then use `operation: get` and the exact ID to read the graph and current `harness.version`. Distinguish same-name items by source and ID; do not guess which one the user means. Read the current publication. A draft is returned only before the first publication.
2. To create, call `workday_harness_write` with `operation: save`, `name`, `description` and the full `graph`; omit `id` and `expectedVersion`. To copy a supported built-in or file Harness, read its graph and save a new user item. The dual-model debate node is reserved for its built-in workflow. Those sources cannot be edited or deleted in place.
3. To update a user Harness, first read it, preserve unrelated fields, and save the full graph with its `id` and current `harness.version` as `expectedVersion`. The host validates the structure, simulates traversal and replaces the published graph atomically. New runs use this publication, including saved choices in chats and schedules. A conflict means nothing was applied: read the latest version and reconcile; never invent a new version number. A structure simulation does not call models or prove output quality.
4. To delete, use `operation: archive`, the exact `id`, current `expectedVersion` and `archived: true`. Explain that this is recoverable archive, not physical removal. Use `archived: false` to restore. Existing runs keep their original graphs. Archiving the default resets the default to standard execution.
5. Only when asked to change the default, use `operation: set_default` with the exact published `ref` returned by the host. Do not silently change the current conversation's bound Harness.

Choose whether to use `workday_knowledge` based on the goal and evidence needed. Any chat or scheduled workflow can use it when offered. Skip lookups unrelated to the task.

Graph nodes are ordered. Use `agent` or `review` with unique `id`, `label`, `instructions` and `model` (`null` inherits the work model); `loop` contains agent/review nodes in `body`, mode `exact` or `at_most`, and 1–10 `iterations`. End with a `verify` node. Save only the ordered `nodes` array in `graph`. When starting from scratch, first read a suitable built-in template. Reviews use isolated contexts and read-only tools. Workflow editing is not available to scheduled or component-management tasks.

For a required checklist, start with `{"id":"plan","type":"plan","label":"流程规划"}`. For optional planning as in 标准执行, put `{"id":"decision","type":"decision","label":"任务判断"}` immediately before that node. The host decides locally for each new chat request. Simple requests go directly to the agent. Scheduled runs keep the checklist. Use each node only once, at the top level before the first agent or loop. The work model plans from the user request. The host runs each item through the first author, then continues through the remaining graph. It checks the last item only after verification. Do not add a separate agent to update the checklist. Ordinary chat uses direct answers.

For two competing models, use built-in 对抗评审. The user chooses two configured chat models on send or while editing a schedule. Both models independently propose, then compare drafts and revise in parallel. Model A synthesizes both revisions and handles tools and delivery. Never copy the debate node into a user graph.

For a customizable author and independent reviewer, use an `at_most` loop with two iterations containing an agent followed by a review node. Set `"rubric":"evidence"` on the review node. This starts a fresh read-only review of the current draft, requires evidence for requirements, correctness and edge cases, and returns specific fixes to the author. The host checks delivery separately. The default loop stops on success, allows one automatic revision and pauses after two unsuccessful rounds. Use a custom `exact` loop only when the user requests a fixed number of rounds.

Read every host receipt. Only `applied: true` proves a change was saved. Errors or unknown outcomes do not prove success. Inspect current state before repeating a write. Describe the resulting workflow in plain language. Keep internal IDs, hashes and version checks in tool calls. The Harness page displays the saved result and has no editor.
