---
name: workday-harness
description: Query, create, update, archive, restore and select WorkDay Harness workflows through the host's actual tools.
metadata:
  tier: L2
  source: platform
version: 1
---
# Manage WorkDay Harnesses

Use this guide when the user wants to inspect or change how agents collaborate: execution steps, bounded loops, independent reviews, role instructions, models or budgets. Ordinary chat can use these tools without first selecting a Harness. This Skill is workflow guidance, not permission to call tools absent from the current request.

1. Call `workday_harness_read` with `operation: list`. Follow `nextCursor`, then use `operation: get` and the exact ID to read the graph and current `harness.version`. Distinguish same-name items by source and ID; do not guess which one the user means. `publishedVersion` reads one historical graph; omitting it returns the draft if present, otherwise the latest published graph.
2. To create, call `workday_harness_write` with `operation: save`, `name`, `description` and the full `graph`; omit `id` and `expectedVersion`. Copying a built-in or file Harness means reading its graph and saving a new user item. Those sources cannot be edited or deleted in place.
3. To update a user Harness, first read it, preserve unrelated fields, and save the full graph with its `id` and current `harness.version` as `expectedVersion`. The host validates the structure, simulates traversal and publishes atomically. A conflict means nothing was applied: read the latest version and reconcile; never invent a new version number. A structure simulation does not call models or prove output quality.
4. To delete, use `operation: archive`, the exact `id`, current `expectedVersion` and `archived: true`. Explain that this is recoverable archive, not physical removal. Use `archived: false` to restore. Existing run graphs and historical versions remain intact. Archiving the default resets the default to standard execution.
5. Only when asked to change the default, use `operation: set_default` with the exact published `ref` returned by the host. Do not silently change the current conversation's bound Harness.

In ordinary chat, call `workday_knowledge` when the user asks for saved information. The built-in 读知识库 Harness provides a dedicated search-and-cite workflow over the same scoped tool. Scheduled runs need that Harness to read knowledge. Users select it for each chat or schedule in the Harness picker.

Graph nodes are ordered. Use `agent` or `review` with unique `id`, `label`, `instructions` and `model` (`null` inherits the work model); `loop` contains agent/review nodes in `body`, mode `exact` or `at_most`, and 1–10 `iterations`. End with a `verify` node. Preserve the graph's bounded `budget`; if starting from scratch, first read a suitable built-in template. Reviews use isolated contexts and read-only tools. Workflow editing is not available to scheduled or component-management tasks.

Read every host receipt. Only `applied: true` proves a change was saved. Errors or unknown outcomes do not prove success; inspect current state rather than blindly repeating a write. Describe the resulting workflow in plain language; internal IDs, hashes and version checks are for tool calls, not steps the user must perform. The Harness page displays the saved result and has no editor.
