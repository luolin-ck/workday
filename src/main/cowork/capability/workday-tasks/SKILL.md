---
name: workday-tasks
description: Read today's or outstanding local WorkDay tasks from the actual task tools, including pagination and project scope.
metadata:
  tier: L2
  source: platform
version: 1
---
# WorkDay task lookup

Use `workday_time` first when the user asks about today or another relative date. Use the returned local date and timezone, not a date inferred from a previous message.

Call `workday_tasks_list` with `completed: false`. Add the actual `date` for today's task view; omit it for all outstanding tasks. An unassigned personal chat can read all personal projects; a project chat reads its project. The host applies the scope. Do not infer missing tools from the absence of pasted tasks.

Follow `nextCursor` until it is null, or clearly report that only a limited page was read. An empty successful `items` array means no matches in that scope; an error means the query failed. If no tool was called, there is no evidence about the user's tasks. Preserve these distinctions.

Read results before summarizing. Task modifications remain proposals with selected task IDs and expected versions under the host confirmation flow. Reading this guide grants no write, shell, network or scheduling permission.
