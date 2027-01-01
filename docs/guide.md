# WorkDay user and developer guide

[WorkDay](../README.md) · [简体中文](guide.zh-CN.md) · [Installation and updates (Chinese)](releases.md)

## Get started

[Download the latest release](https://github.com/luolin-ck/workday/releases/latest). Choose the arm64 ZIP for Apple silicon or the x64 ZIP for Intel. Unzip it and move WorkDay.app to Applications.

Open **设置 → 使用指南** (Settings → Usage guide) to connect a model. Choose the [OpenAI API](#start-a-chat-or-generate-an-image-with-the-openai-api) or [Codex CLI](#use-a-local-codex-cli). Model usage may incur charges. Review [data and service boundaries](#data-and-service-boundaries) before sharing content.

[Shortcuts](#everyday-shortcuts) · [Meetings](#meeting-transcription-and-minutes) · [Computer Use](#computer-use) · [Web and DingTalk](#web-research-and-dingtalk-documents) · [Plugins](#browse-the-plugin-marketplace) · [Run from source](#run-from-source) · [Checks](#checks)

## Settings

| Tab | What you can do |
| --- | --- |
| 通用 (General) | Change the theme, interface density, shortcuts and weather location. |
| 模型 (Models) | Choose **默认模型** to set chat and image defaults, or select a source to manage its connection and available models. |
| 功能与权限 (Features and permissions) | Toggle Computer Use and install or remove meeting transcription. |
| 数据与连接 (Data and connections) | Open the data folder, create a backup, restore to a copy, or connect GitHub. |

## Start a chat or generate an image with the OpenAI API

Open **设置 → 使用指南** (Settings → Usage guide) and choose chat or image generation. The guide takes you to the next step based on your existing setup. Choose **OpenAI 官方 API** to add an API source, [create an API key](https://platform.openai.com/api-keys), and paste it only into the source's API Key field.

Add a text model for chat or an available [GPT Image model](https://developers.openai.com/api/docs/guides/image-generation) for pictures. Choose your default under **设置 → 模型 → 默认模型** (Settings → Models → Default models). You can insert an example into an empty Home composer and edit it before sending. API usage may incur charges.

## Use a local Codex CLI

In **设置 → 模型 → 模型源 → ＋** (Settings → Models → Model sources → Add), select **本地 Codex CLI**. The dialog and existing local source details check the active CLI against the latest stable [OpenAI Codex release](https://github.com/openai/codex/releases/latest). Click to install a missing CLI or update an older version. WorkDay verifies the download and the OpenAI signature before replacing its own copy in the WorkDay data folder. Your terminal installation stays unchanged.

Save the source and choose **CLI 默认模型** in chat to use the CLI's configured default. To select a specific model, fetch the source's models and add it to the chat model list. WorkDay reuses your Codex login and provider settings. For a first-time login with the WorkDay copy, open a terminal in the WorkDay data folder and run `./codex-cli/codex login`.

This integration uses the Codex `app-server` protocol. WorkDay selects the newest available CLI among its own copy, the standalone installation and desktop app bundles. To pin a specific executable and manage updates yourself, set `WORKDAY_CODEX_CLI` to its absolute path before launching WorkDay. The selected CLI supplies the model catalog. For both chat and connection tests, Codex sends its global instructions (such as `$CODEX_HOME/AGENTS.md` or its override) to its configured model provider.

When you switch model sources in an existing chat, the composer lets you include recent chat text from the previous source in your next message. Select **带入此前对话** before sending. This switch is off by default and resets after sending. It includes up to 20 recent questions and completed replies across the selected sources. Attachments and tool results are excluded.

When signed in with ChatGPT, WorkDay draws on the signed-in Codex allowance. Test the connection in the model source settings. Eligible subscriptions may also include [API credits](https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions). Check [Credit grants](https://platform.openai.com/settings/organization/billing/credit-grants) in the linked API organization to confirm receipt.

## Everyday work

- **Calendar and tasks:** daily tasks, notes, deadlines, completion and undo, lunar dates, solar terms, holidays, and city weather. Holiday names and official rest/workday arrangements are displayed separately.
- **AI conversations:** direct Responses and Chat Completions API sources, streaming replies, attachments, local task/document tools, task drafts, and chat archiving. WorkDay manages conversation workflows through Cowork.
- **Project context:** In a project chat, the agent can use tools to read the README, browse folders, search files and inspect GitHub repository metadata as needed. It can page through large local UTF-8 files, search a specific file and jump directly to a match. Single-file create and update proposals require your confirmation. You control Git commits and pushes.
- **Knowledge and extensions:** selected Markdown/text knowledge, instruction-based Skills, authorized MCP tools/resources, and local declarative Plugin packages.
- **Scheduled tasks** can be created in ordinary chat. Ask “Summarize my tasks every day at 9 am”, then view, pause, or edit the result in Schedules. One-time, daily, weekly, and biweekly schedules can use a local conversation workflow and model while WorkDay is running.
- **Local data:** SQLite persistence and validated backup copies that exclude credentials and tool authorizations, plus light, dark and system appearance modes with compact or standard density.

## Everyday shortcuts

- While a task runs, press **Enter** to queue a follow-up. Click **引导** beside a queued message or press **⌘Enter** in the composer to steer the current task. The text stays visible in the same turn.
- Use **引导** to change direction before the next action. Completed actions stay in effect.
- After a failed turn in an ordinary chat or **标准执行**, send “continue” on its own to resume eligible tasks with the same model, workflow and references. WorkDay reuses completed results. Check any action with an unknown outcome first.
- Press **⌘K** to find projects, chats, tasks, schedules and pages. Enter several keywords to narrow the list, use the arrow keys to browse across pages and press Enter to open a result. Restore archived projects and chats from **查看归档** in the project sidebar. Re-enable any schedules you need after restoring a project.
- On Home, click **新增待办** to add tasks. In smaller windows, the calendar opens in week view. Expand it to see the full month without losing the selected date or your draft. Enter saves and keeps the field open. Esc closes it. Choose **修改截止日期**, pick a date and click **保存**. For an existing deadline, **清除** removes it immediately and closes the dialog. You can undo either change. To move the task to another day, choose **编辑与改期**.
- Click the illustrated banner above the Home agenda to play the [offline I Ching game](iching.md). Toss three coins six times or complete the cast in one click. The banner shows your progress until you change dates or reload.
- New Home chats start with the selected date. Use **交给 AI** or the chat **+** menu to include specific tasks. **总结全天** includes tasks and notes across all projects for the selected day, including completed tasks. Changing dates clears this selection.
- Edit or exclude individual changes before applying an AI task proposal. WorkDay keeps up to 20 recent proposals available for undo during the current app session. Undo stops if a task has changed again.
- **知识库 → 知识树** explains how you work. Articles cover when to start, what to do in order, how to handle exceptions, and what counts as done. These methods can later inform a workflow. Earlier articles mixing project facts with methods leave the tree. Choose **整理** to separate the two using available notes.
- **知识库 → 我的资料** shows how the agent understands your project. With automatic memory on, new project facts trigger a writing pass by the original model. Each summary uses verified notes from the same project and model configuration. The opening explains who the project helps and what it solves. Sections cover decisions, confirmed results, and open questions.
- Choose **纠正**, make your changes, then choose **保存为新版**. This saves a new local edition without calling a model. Earlier editions remain available after renames, archiving, and chat moves. Use the search box above the directory to search locally by past or current project name, title, text, or category. Press Esc to clear the search. Removing an edition affects only that copy. Withdrawing a source removes editions that depend on it. Restore backups containing these editions with a version of WorkDay that supports project summaries.
- In a regular project chat, ask “What is your understanding of this project?” or “Show me the project summary.” You can also select a specific edition with `@`. Access lasts for the current turn. Later messages and scheduled tasks do not inherit access. Anything included in the visible reply remains in the chat.
- In an idle chat, type `保存到我的资料：…` to save text or `导入资料` to choose a local UTF-8 Markdown or TXT file. WorkDay reads it in chunks and stores the full text, which requires enough memory and disk space. New references follow the chat’s project, or stay personal when there is none. Review and correct categories in **知识库 → 我的资料**. Inserting a reference leaves the message unsent.

## Meeting transcription and minutes

Choose **新增会议** on Home or in the menu bar. Enter a title under **立即开会** to start now, or choose **预约会议** to pick a date and time. Meetings default to 30 minutes. Click a local meeting title to edit or delete it. In a chat with tool support, try “Schedule a 30-minute project review tomorrow at 3 PM.”

Local meetings appear alongside events read from DingTalk. They work without calendar access. Creating a meeting leaves the microphone off, sends no invitations and makes no changes to DingTalk. Business backups include local meeting details such as participants, location and agenda. Restore them with a version that supports local meetings. When you use chat to create a meeting, your message goes to the selected model.

Start a recording from a meeting row. Create a meeting first if you have no entry for it. Older standalone transcripts remain accessible under **会议记录**.

This preview requires a Mac with Apple silicon and macOS 14 or later. Download **会议转写** (V3, about 1.43 GB) under **设置 → 功能与权限 → 可选功能包**. If you have an older pack, choose **更新**. With V2 files intact, the update downloads only about 22 MB. Removing the pack keeps existing meeting records.

1. Choose your microphone in **System Settings → Sound → Input**. Get everyone’s consent, click **录制** beside the meeting, then allow microphone access when prompted. Headphones can prevent the microphone from picking up remote speakers. Leaving a call keeps the microphone active in WorkDay.
2. Start speaking when the menu bar calendar changes to a waveform. Hover to see the full live transcript with timestamps and speaker labels in place of the calendar. Scroll up to read earlier remarks, then click **回到最新** to follow live speech again. Move away to hide the transcript. People watching your shared screen may see the preview. While **转写准备中** is visible, WorkDay holds up to 60 seconds of audio in local memory and transcribes it in order once the models are ready.
3. **Several voices sharing one label?** While recording or paused, set **发言人数** in the menu bar preview or above **原文** to the number of people who actually spoke (1–8). This guides the final speaker review. Leave it on **自动** if unsure. WorkDay never guesses names.
4. **暂停** turns off the microphone immediately and clears any opening audio still waiting for transcription. WorkDay finishes processing and clears segments already sent for local analysis in the background. Choose **继续** to resume.
5. **结束** stops the microphone and timer and restores the calendar icon. Reopen it to see your agenda and calendar side by side. WorkDay finishes transcribing the last words captured before you stopped, reviews speaker labels and generates minutes in the background. Transcript and citation timestamps follow the recording timer. Pauses and interruptions are listed separately.
6. Open **会议记录 → 纪要** for the overview, topics, decisions, next steps and open questions. A diagram may illustrate a clear sequence. Click a timestamp to check the source. If the default API model is unavailable, its configuration changed during recording or generation failed, you can still read the local transcript and try again manually. Older meetings are never sent automatically.

WorkDay handles audio and voice features in local memory only. It clears each audio segment after use and clears voice features after reviewing this recording. It cannot rerun speaker analysis on older meetings.

**WorkDay stores transcripts, private notes and minutes in a local plain-text database excluded from business backups.** It saves no audio. Automatic minutes are on by default. Ending a recording sends the transcript and anonymous speaker numbers to the default API chat model. The text may contain spoken names. The request excludes private notes, calendar details and the speaker name list. To keep transcription local, turn off **设置 → 功能与权限 → 会后自动整理纪要** before ending the recording. You can still confirm and send the transcript manually later.

## Follow up in the same chat

New standard chats remember selected tasks, manual documents, and knowledge tree articles, even after you switch chats or reopen WorkDay. Removing a task stops future messages from using it to access DingTalk documents. Attachments apply to one message. Existing chats keep their previous behavior.

Removing a reference or narrowing it to an excerpt drops previous tool results from the next request. Text already visible in chat stays in the conversation. You can paste a document link in a clarification card or say “offline only” to stop further web searches and page reads for this task.

New standard chats with a Responses source use server-side continuation by default. WorkDay asks the provider to save messages and tool results under its retention policy. If the previous response expires or the provider rejects the feature or does not confirm storage, WorkDay automatically continues from local history.

WorkDay also keeps the full transcript on your device. For long chats, it sends an excerpt of the initial goal, recent messages and current selections to the model.

## Local conversation workflows

Open **工作流** to see the current release number and steps for each workflow. To see a project's own workflows, open a chat in that project under **项目**, then go to **工作流**.

Choose a workflow once in chat or in a schedule. Publishing replaces the previous release, so the next run uses the latest steps. Runs already in progress keep their original steps. If a workflow file in your project changes, select that workflow again.

Ordinary chats and component management chats answer directly. With **标准执行**, the agent handles simple requests directly and shows **本次目标** (the goal for this turn) and a checklist for multi-step requests. Select **纠正** to correct the goal. You can also say “plan first” or “skip planning.”

To review the goal before work begins, type `/对齐` followed by your request. Select **按这个做** to proceed. To get just a summary of the goal, say “Only restate my goal.”

Scheduled runs of this workflow always start with a plan. **对抗评审** requires two different models. If an older chat or schedule has only one model, select a second model for B before the next run. See the [conversation workflow guide](cowork.md).

Legacy image workflows are retired. Saved tasks, past runs and image results remain available. Choose a conversation workflow to continue a chat. To resume a schedule, select its workflow and model and enable it explicitly. Local workflow files and installed runtimes stay on disk.

## Screenshots and scrolling capture

On macOS, press **⌥A** while WorkDay is running or choose **截图** from the WorkDay title menu or menu bar icon. Drag to select an area, then move, resize or annotate it. Use the checkmark, Return or a double-click to copy, or press **⌘S** to save a PNG.

For a long screenshot, select **滚动截图** on the selection toolbar before annotating. Scroll down inside the blue outline. The area around it stays dimmed and the thumbnail updates as you scroll. Select **完成** to copy the stitched image directly, or press Esc to cancel. Both modes use the same customizable screenshot shortcut.

On first capture, choose **去开启** and allow WorkDay to record the screen in macOS. This preserves your existing permission record. If the switch is on but WorkDay still asks for access, choose **已开启，仍无法截图？**. WorkDay clears its own screen recording record only if you confirm **移除旧记录**. If WorkDay already appears in the list, turn its switch on and follow the macOS prompt to verify your identity. If access is granted but the screen could not be read, choose **重试截图** to try again. See the [capture guide (Chinese)](screenshots.md).

## Project assistant

Choose **定时任务 → 新建项目助理** and select a project, time zone, frequency and follow-up model. You can also ask for a recurring project assistant in a project chat. Chat creates a paused template. Run a trial, review the report and enable the schedule.

The local summary uses project tasks. You can add a branch of the connected GitHub repository or one public HTTPS page. Each page read uses an anonymous request for static text. Login screens, redirects and unavailable sources leave a visible gap. The first report covers one day of recent changes. Later runs track progress by source. Use Home to review results and repair the latest incomplete run in place.

AI summarization is optional. It sends report instructions, dates, task titles, priorities, status, optional commit subjects and a page excerpt to the selected API model. Check its references against the report. Follow-up chat sends the conversation to the chosen model. With a single enabled assistant, ask “现在帮我生成项目晨报” in the project chat to request another report. Edit the binding to change future reports.

Group drafts stay local. Review and copy the message to send it yourself. Right-click the menu bar icon to pause all project assistants and revoke window access. Clearing progress preserves delivered reports. Backups retain report chats and assistant settings but exclude drafts, progress and trial approval. Rebind and run another trial after restoring.

## Computer Use

On macOS 15.2 or later, **设置 → 功能与权限 → 允许 AI 操作应用** (Settings → Features and permissions → Allow AI to operate apps) is on by default across Home and project chats. Each task still needs your permission to access a window.

1. In a standard chat, select a Responses model with tool support. Try “Read this page in Preview, then check the date on the next page.”
2. Choose one window in the macOS picker. Review the app, window and receiving model before allowing WorkDay to share information about the window’s controls. Follow macOS prompts for Accessibility or other permissions as needed.
3. Confirm each action by default. Selecting **允许翻页** allows scrolling, paging and expanding sections within this turn. Search input and image sharing still need separate confirmation. Review and crop the screenshot before sharing. Keep passwords and sensitive information out of view.

Access lasts up to five minutes. WorkDay sends the selected model each observation or approved screenshot on the next request only. Chat history saves the final answer and omits raw tool observations and screenshots. The model provider handles received data under its own policies. Scrolling uses a temporary window image locally to locate the scroll area.

To share just one image, choose **＋ → 引用应用窗口** in the composer. The image goes with your message as a regular attachment. This grants no ongoing access and still works when the switch is off.

Stop the current request to end its access. Turning off Computer Use blocks further window access in all chats. Completed actions remain in effect. The setting stays off across restarts, and turning it on again requires fresh approval. Backups exclude window permissions. Restore backups containing the opt-out with a version that supports Computer Use.

New interactive turns in direct chat and Standard Execution can request a window. Choose guide-only mode to highlight an area. Approve a crop for local text recognition to share its text and positions. Sharing an image requires separate confirmation. Check sensitive content yourself. Switching pages, projects or conversations revokes access.

Input is limited to an empty focused search field in Apple Preview build 1147.1.10, with confirmation and exact readback. WorkDay does not press Return or send messages. It cannot click arbitrary coordinates or control unattended windows. If the result is uncertain, check the original app before proceeding.

## Web research and DingTalk documents

Use a tool-capable model in ordinary chat under **Projects**, including conversations outside a project.

- **Find public sources.** Ask WorkDay to search online and cite original pages. AI can infer public search terms from your chat and search without a prompt. Say “offline only” to disable web search and browsing for that turn.
- **Verify results.** Queries go to Bing, with DuckDuckGo as a fallback. WorkDay reads public HTTPS results without browser cookies. AI can automatically open dynamic pages in the side browser. If a site requires sign-in, sign in yourself and select **已登录，重新读取** to resume reading. A search summary or a 1688 search page is insufficient evidence of a supplier quote.
- **Read DingTalk documents.** With the local Codex `dingtalk-doc-rw` skill configured, paste a node URL or select a task containing one in its title or notes and send a new message. The all-day calendar summary grants no document access. If Markdown omits an embedded card, the model can request blocks for the same document. DingTalk may still withhold the embedded details.

## Browser and file previews in project chats

The browser opens automatically when AI needs to interact with a page. You can also click **打开浏览器** in the upper right of a chat. Use **+** for another tab or choose a local file with the folder button. Drag the divider to resize and double-click it to reset. Narrow windows stack the two panes. Expand the page for more room or collapse the pane to keep its tabs available.

- **Search with Google.** Type public keywords in the address bar. WorkDay sends them to Google only when you press Enter or click the magnifying glass. No API key is needed. Web addresses open directly. For single-label intranet hosts, include the scheme, as in `http://intranet`. Chat searches still use Bing and DuckDuckGo.
- **Open from chat.** Click a website or project file link in a reply, a sent attachment, the preview action beside a generated image, or an artifact's filename. Use the file picker for files outside the project. Older PDFs may have only extracted text available. Local preview copies of regular PDF attachments are excluded from business backups.
- **Preview formats.** Open HTML, PDF, Markdown, text and code, JSON, CSV/TSV, common images, and browser-supported audio and video. On macOS, DOCX, XLSX, and PPTX previews show text, tables, or cached values. Use the original application for precise layouts, graphics, and formulas. Jump to a page in long text or seek within audio and video. Office previews indicate when only part of a large archive can be expanded. Local HTML has restricted network access.
- **Ask AI to read large attachments.** Choose a model that supports tools and pick files from disk or paste files copied from Finder. WorkDay sends a preview of long text and PDF files. The model can request more pages or search a text file. Access is scoped to that message. Select the file again if you move or change it, restart WorkDay or need it for another message. Clipboard data without a local file still has transfer limits.
- **Ask AI to use a page.** Choose a tool-capable model and ask it to expand a report and check the conclusion. Websites, blank tabs, attachments, project files, files opened with the picker, and generated previews need no separate approval. Reading, clicking, typing, and key presses run directly. Handle sign-in and sensitive input yourself.
- **Control access.** Page text, including signed-in content, and screenshots may go directly to your selected model provider. Screenshots require image support. Once AI starts operating a page, click the hand icon **接管浏览器** to take over. Switching tabs or chats, collapsing the pane or ending the turn stops further actions for that turn. Completed actions remain in effect.

Pages run locally in WorkDay. The browser tool can only interact with tabs in the current chat. Other desktop applications remain outside its reach.

## Browse the plugin marketplace

Open **插件 → 插件市场** and search the [official Hugging Face Skills](https://github.com/huggingface/skills) for a term such as `papers`. Review the instructions, original text and file list. WorkDay shows a Chinese description when the source provides one. **确认加入** copies the original Skill directory into WorkDay and leaves it disabled. Check tool, account and billing requirements before use.

Opening or refreshing the catalog requests the latest Skill list. If unavailable, WorkDay keeps the last snapshot and its sync time. Without a cache, Skills stay hidden until a sync succeeds. Refreshing never replaces an installed Skill. Entries with conflicting names or licenses that need review are view-only.

Filter by MCP or Plugin to browse four pinned manifests and their licenses offline. The Skill refresh leaves these entries unchanged. The listed MCP servers require local configuration. Plugins require a complete local package and compatibility checks. The catalog cannot install or launch these entries.

## Pair a phone for read-only project queries

In **设置 → 数据与连接 → 贾维斯手机查询 → 设置连接**, sign in to a trusted HTTPS relay with the same email address as your phone. Select one unarchived project and choose **开启只读查询**. WorkDay starts polling only after you enable access.

Start a connection on your phone. Open **管理配对** on the Mac and compare the six digits. Choose **批准配对** only if you started the request and both numbers match. Choose **拒绝配对** for unexpected or mismatched requests. Only one request is shown at a time. If it expires after about 90 seconds or confirmation fails, start a new request on the phone.

The relay sees the request ID, timestamp, device identifiers and temporary public key. WorkDay encrypts the pairing secret for that key and sends it once after approval. For manual setup, **显示配对串** reveals the full `J1.` secret for one minute. Keep it private and remember that clipboard history can retain it.

The phone can ask about progress, unfinished tasks and today's tasks. Encrypted replies contain the project name, counts and details for up to five tasks. The feature excludes task notes, file access, model calls and desktop automation. **重置配对** cancels outstanding requests and invalidates the current secret. **暂停并退出**, quitting WorkDay or changing or archiving the project ends access. Locking the Mac alone does not revoke it.

## Data and service boundaries

- Without an override, data lives in Electron's WorkDay userData directory, typically `~/Library/Application Support/WorkDay` on macOS. `WORKDAY_DATA_DIR` selects a separate directory at startup for development or restored backup copies.
- Model, MCP, and GitHub credentials are encrypted with AES-256-GCM in a private local directory (0700), with a separate random key and credential files (0600). The current macOS account can read both; this is not system Keychain isolation. Reading those credentials during daily use and restart does not call OS storage. Re-entering a credential stores it locally. Existing Keychain-encrypted records are retained. Only an explicit import through Settings → Models → Import existing keys requests Keychain access. WorkDay does not retry on cancellation or failure. Credentials, encryption keys, and authorizations are excluded from business backups.
- Local storage does not make AI requests local. Selected messages, attachments, knowledge, and project content are sent to the configured model source when used. Review the data you select and the services you trust.
- Project text changes require an explicit **应用到文件夹** (Apply to folder) confirmation. Project path and credential filters reduce exposure. Check the selected files for secrets before sharing.
- MCP discovery does not grant access. Authorize specific tools/resources for a conversation or schedule. Trust the server's actual behavior; a “read-only” description cannot prove the absence of external side effects.
- Weather uses ipwho.is for approximate network-exit location and Open-Meteo for city search and forecasts. These services receive the relevant network address or city coordinates. Official Chinese rest/workday arrangements are queried from government sources.
- Schedules run while the application is open and the computer is awake. On wake or restart a project assistant catches up only the most recent slot within two hours. Ordinary schedules record missed slots for manual review.
- A recurring schedule keeps its next time slot when the previous run is still active. One-time schedules pause after a failed start or an interruption. Run history updates live, with the newest entries first and timestamps in the schedule’s time zone.
- Restoring a backup creates a separate copy; it does not overwrite the original database. Restored model/MCP sources are disabled, authorizations are cleared, and schedules are paused. Restored work history and artifacts remain viewable; imported work cannot replay old tools or resume execution.
- **Unsent chat text.** WorkDay encrypts `composer-private/drafts-v2.bin` with AES-256-GCM using a separate, locally generated `drafts-v2.key`. The current OS account can read both files. Saving and restoring drafts never requests Keychain access. The former system-encrypted `drafts.bin` is preserved and left unread. Reopen the same conversation or new-chat project and choose **恢复草稿** to review the text before sending. Attachments, context links, model and workflow choices, and component management prompts stay out of this cache. It holds up to 100 text drafts of 30,000 characters each. Business backups exclude both drafts and their key. If the app warns that secure saving is unavailable, copy the draft before quitting.
- Restored queued messages appear as editable drafts in their original conversation. Select a model and send each draft when ready.
- Before upgrading a v1 database, WorkDay saves a verified SQLite copy under `migration-backups/` in the data directory. Open its `knowledge` table to read old handwritten or imported notes. When restoring an older JSON backup, the restore result gives the path to the archived notes.
- After an interrupted credential update, WorkDay checks the database receipt and the encrypted credential file. If it cannot determine the final state, local tasks, chats and data export remain available. Open Settings → Models for recovery instructions.

## Current limits

Compatibility varies by model provider and MCP server. The UI and calendar conventions currently focus on Chinese-language use; some native calendar integration also depends on local macOS calendar configuration.

WorkDay has no cloud sync or WorkDay accounts. The marketplace lists Plugins for inspection. They require a separate local package and cannot execute arbitrary scripts. You control Git commits and pushes. Model inputs, decoded image dimensions, conversion output and full backups still have limits. The desktop app commits SQLite changes directly to disk.

Starting with 0.2.0, WorkDay in Applications checks GitHub Releases for stable updates. Since 0.2.1, new releases appear in a card at the bottom right of the window. Check manually in Settings or the WorkDay menu on macOS. Choose **更新并重启 WorkDay** (**立即更新** in older versions) to download, verify, and restart WorkDay. The card shows **正在更新** (Updating) and a progress indicator when available. Starting with 0.2.39, builds use a persistent self-signed certificate. You may need to allow screen recording again on the first upgrade. These builds have no Apple Developer ID signature or notarization. See the [release workflow](../.github/workflows/release.yml).

## Development requirements

- **macOS:** the current build compiles Swift helpers for file access, attachments, and image conversion. A complete Windows or Linux build is not currently supported.
- **Xcode Command Line Tools:** `xcrun`, the macOS SDK, Swift compiler, and `codesign` must be available. Install the tools with `xcode-select --install` if needed.
- **Node.js 22.12 or newer**, with Node.js 24 recommended, and npm.
- The first dependency installation and build require network access. The [Cua Driver build script](../scripts/build/build-cua-driver.cjs) downloads the matching binary from GitHub, verifies it and reuses the local copy. Real AI services require your own compatible endpoint and, where applicable, credentials.
- On Apple silicon the meeting build downloads and verifies FluidAudio source code. See [meeting dependencies and model licenses (Chinese)](meeting-dependencies.md).

## Run from source

```sh
git clone https://github.com/luolin-ck/workday.git
cd workday
npm ci --legacy-peer-deps --registry=https://registry.npmjs.org --cache=.npm-cache
npm run build
WORKDAY_DATA_DIR="$PWD/test-data/development" npm start
```

The last command uses an isolated development data directory. To use the normal application data directory instead, run `npm start` without `WORKDAY_DATA_DIR`. Rebuild after changing the source.

Install development dependencies for builds. Vite bundles renderer-only libraries from `devDependencies` and generates `dist/renderer/THIRD-PARTY-LICENSES.md`. The macOS packager copies the runtime `dependencies` for the main process and preload scripts, including their transitive dependencies.

Ordinary chat uses the selected model source. WorkDay manages tool execution, persistent work checkpoints, bounded agent/review loops, progress, pause/resume and file delivery. See [Cowork and Harness](cowork.md).

### Try the local mock model

Run the following in a separate terminal:

```sh
npm run mock
```

Open **设置 → 模型** (Settings → Models), click **＋** next to **模型源**, and use the values below for the local mock service.

| Field | Value |
| --- | --- |
| Base URL | `http://127.0.0.1:4319/v1` |
| Model ID | `workday-mock` |
| API key | Leave empty |
| Tools | Enable support explicitly |

After saving, select `workday-mock` under **对话模型 → 添加对话模型** (Chat models → Add chat model). Chat and new-chat default pickers show only added chat models. For an API source, add image models under **生图模型**. Choose defaults for new chats and image generation, including an optional fallback image model, under **设置 → 模型 → 默认模型** (Settings → Models → Default models).

This is an explicit local simulation, not a real AI model. Stop it with Ctrl+C. For a real model source, select the Responses or Chat Completions protocol and supply its compatible Base URL, model ID, and any required API key. Prefer HTTPS: HTTP sends credentials and conversation content without transport encryption. Tools support must be selected explicitly for each model.

### Generate the example Plugin

```sh
node scripts/tools/create-example.cjs
```

This creates `examples/summary-plugin` with a summary Skill and a local mock MCP connection. The generated configuration contains the current Node executable and project paths, so it is excluded from Git and must be regenerated after moving the checkout. Import the generated folder through the Plugin page. Its MCP connection remains disabled until explicitly enabled, discovered, and authorized.

## Checks

```sh
npm run typecheck
npm test
npm run build
```

Tests use synthetic fixtures; some integration tests need local loopback listeners, and native helper tests need the macOS development tools. Test and application data, generated builds, and verification output are excluded from Git.

Seven legacy platform-copy checks require an optional local third-party fixture that is excluded pending redistribution review; a clean clone explicitly skips those checks. Independent platform permission tests still run. See the [fixture coverage note](../tests/fixtures/platform-copies/README.md). See [Cowork execution paths](cowork.md) for how HTTP and local Codex calls run.

After building on a Mac with Accessibility and Screen Recording permissions, run the following checks with isolated data, synthetic AppKit windows and a local simulated model. Automated selection is restricted to the test window. Set `WORKDAY_PICKER_CANCEL_SMOKE=1` to also launch and cancel the actual macOS picker process.

```sh
WORKDAY_CUA_SMOKE=1 npm test -- tests/desktop/cua-real.test.ts
node scripts/smoke/computer-use-smoke.cjs
```

The optional desktop smoke check uses Playwright's Electron API:

```sh
npm run smoke
```

For UI changes, follow the [interface design guide (Chinese)](design/interface-style.md). After building, run `npm run smoke:design` to check navigation, layout and keyboard focus in isolated Electron windows. Screenshots go to `output/playwright/design-review/`.

On macOS, `npm run smoke` starts with the menu bar window checks in compact and standard density. Run `npm run smoke:menubar` to check the menu bar on its own.

It requires an already available Playwright module; alternatively, set `WORKDAY_PLAYWRIGHT_MODULE` to its module path. It uses isolated data under `test-data/` and writes results under `output/playwright/`. It also checks the public government holiday service, so it needs network access. Running this command is a development check, not a complete product acceptance test.

## Source guide and contributing

| Path | Purpose |
| --- | --- |
| `src/main/` | Electron entry points and feature folders such as `skill/`, `mcp/`, `plugin/`, `chat/`, and `projects/` |
| `src/preload/` | Renderer bridge |
| `src/renderer/` | React feature folders, their assets, and shared UI/theme components |
| `src/shared/` | Shared types, protocols, and date rules |
| `native/` | macOS Swift helper sources |
| `tests/` | Tests grouped by feature; shared fixtures stay in `tests/fixtures/` |
| `scripts/` | Build, release, fixture, smoke, browser, and development tools |

See the [project structure guide](project-structure.md) for module ownership, entry points, and commands. Before contributing, read the [development conventions](../AGENTS.md). See [theme customization](theming.md) and [platform capabilities](platform-capabilities.md) for implementation details. Keep credentials, personal data, build artifacts, and local verification output out of commits.

## License

WorkDay's original source is available under the [MIT License](../LICENSE), copyright © 2026 luolin-ck. Third-party components retain their own licenses. In particular, the bundled Lucide/Feather icon notices are preserved in [public/lucide-LICENSE.txt](../public/lucide-LICENSE.txt).
