# WorkDay 外观与主题

开发前先读 [WorkDay 界面设计约束](design/interface-style.md)。配色、字阶和尺寸集中在 [theme.ts](../src/renderer/shared/theme.ts)。

「设置 → 通用」的外观区有两行。主题行用 44 × 28 的缩略图展示窗口、侧栏和正文的配色，描边标出当前主题。鼠标悬停或键盘聚焦时显示主题名称，读屏通过按钮的 `aria-label` 获取名称。跟随系统的预览沿对角线分成浅色、深色两半。界面密度行独立切换紧凑和标准。两组按钮都支持 Tab 聚焦、空格或回车选择，用 `aria-pressed` 标明当前选择。加载或保存时暂时禁用，提交成功后切换。

| 选择 | 保存的 `theme` | 实际配色 | 原生控件与 Mantine |
| --- | --- | --- | --- |
| 浅色（默认） | `mono` | 纸墨，暖白纸面和墨色文字 | `light` |
| 深色 | `dark` | 曜石，分层深色和柔和高光 | `dark` |
| 跟随系统 | `system` | 按系统偏好选择纸墨或曜石 | 随实际配色变化 |

## 读取与迁移

[外观存储](../src/renderer/shared/appearance-storage.ts)沿用同源 IndexedDB `workday-appearance`，数据库版本保持 1。对象存储 `appearance` 的键 `current` 对应一条记录。**记录格式版本为 2**，只保存以下三个字段。

```json
{ "schemaVersion": 2, "theme": "mono", "density": "compact" }
```

[外观解析](../src/renderer/shared/appearance.ts)区分用户选择 `AppearanceTheme` 与已解析的 `ThemeId`。密度只接受 `compact` 或 `standard`。读取 v2 时严格检查字段、类型和值，缺字段、多余字段、无效记录和未来版本均保留原记录并提示错误，界面用默认值。已有 IndexedDB 记录时，旧键不参与选择。

| 来源 | 迁移结果 |
| --- | --- |
| v1 的黑白、蓝白或未知主题 | 浅色。有效密度保留，未记录或无效时取紧凑。 |
| v1 的自定义主题 | 仅检查旧面板色 `custom.surface`。六位十六进制 RGB 转为线性 sRGB 后，按 `0.2126 R + 0.7152 G + 0.0722 B` 计算相对亮度。低于 0.179 选深色，其余情况（含缺失、格式错误）选浅色。 |
| IndexedDB 无记录 | 从 localStorage 的 `workday.appearance` 读取旧设置。森林绿、黑白和蓝白均转为浅色。首次使用写入浅色、紧凑。 |

主窗口负责静默迁移。跳过旧背景 Blob、base64 数据和其余编辑字段，直接写入 v2。只有事务提交完成后才清理迁移使用的旧键。写入失败时保留原记录，本次仍使用迁移所得的主题和密度，返回错误供界面提示。菜单栏与截图窗口共用解析函数，只读已存记录。业务 SQLite 数据、备份和凭证不参与外观迁移。

## 界面密度与尺寸

两套配色使用相同的密度。默认紧凑，标准档由 `themeDefaults` 定义，`compactLayout` 调整紧凑档。用户拖动保存的侧栏宽度仍优先，分栏抓手、对话阅读宽度和网页缩放保持不变。以下尺寸使用 CSS 像素。

| 字号 `--text-*` | 标准 | 紧凑 |
| --- | ---: | ---: |
| micro、tiny、xs | 11 | 11 |
| sm | 12 | 11 |
| md | 13 | 12 |
| content | 14 | 13 |
| chatControl | 12 | 12 |
| chatTitle | 13 | 13 |
| modalTitle | 15 | 15 |
| lg | 15 | 14 |
| xl | 18 | 16 |
| title | 20 | 17 |
| heading | 22 | 18 |
| display | 24 | 20 |

对话正文使用 `--text-content`，宽窗保持相同字号。数字间距 `--space-N` 保留 1 到 30 的名称。标准档保留 1、2、3 和偶数，5 起的奇数向下取偶数。紧凑档用原始编号 N 计算 `round(N × 0.75)`，再向下取偶数，最小 2。具名的 `workspaceGutter` 为 5，`homeColumnGap` 为 0。

| 间距编号 N | 1 | 2 | 3 | 4 | 5 | 7 | 8 | 9 | 12 | 15 | 16 | 20 | 24 | 29 | 30 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 标准 | 1 | 2 | 3 | 4 | 4 | 6 | 8 | 8 | 12 | 14 | 16 | 20 | 24 | 28 | 30 |
| 紧凑 | 2 | 2 | 2 | 2 | 4 | 4 | 6 | 6 | 8 | 10 | 12 | 14 | 18 | 22 | 22 |

| 圆角 `--radius-*` | 标准 | 紧凑 |
| --- | ---: | ---: |
| tick、xs、rail | 1、2、3 | 1、2、3 |
| sm、small | 4 | 4 |
| compact、md | 6 | 5 |
| control、status | 8 | 7 |
| bubble、card | 10 | 9 |
| panel、lg | 12 | 11 |
| xl、round | 999、50% | 999、50% |

嵌套表面的内圆角取外圆角减内距。Mantine 的圆角映射到同名变量，间距沿用 `--component-space-*` 的 rem 单位。控件尺寸通过 `--size-*` 和 `--icon-*` 引用。

## 窗口与页面规范

WorkDay 每个主窗口只有一张内容卡。首页、项目对话、定时任务、知识库、插件、工作流、设置以及卡内打开的详情，都复用 [`main.tsx`](../src/renderer/main.tsx) 中常驻的 `.workspace-surface`。各层的职责如下。

| 层级 | 绘制与交互 |
| --- | --- |
| 窗口框架 | `.app-shell` 用 `--app-surface` 绘制窗框，铺满窗口的 `::before` 统一着色、模糊和调整饱和度。44px 标题栏和全局导航共用卡外毛玻璃。左侧的 WorkDay 标题在悬停或菜单展开时使用 `--nav-selected` 底色。 |
| 共享主卡 | 以 `palette.surface` 绘制不透明面板色，配 1px 的 `--border` 边线和 `--shadow-panel` 阴影，用 `radius.panel` 裁切四角。卡片填满剩余空间，上缘紧接标题栏，左右和底部由 `space.workspaceGutter`（默认 5px）统一留白。项目页在卡内分两列，左列包含新建聊天、项目树和未归属对话，右列展示对话。抓手在两列接缝绘制一条常显的主题细线，悬停、键盘聚焦或拖动时加深线色。 |
| 卡内模块 | 日历、日程、输入区以及成组的设置、内容列表均在主卡内排布。相邻大模块只由一侧绘制 `border.thin` 与 `palette.border-subtle` 的细线。并排时分左右，堆叠时分上下。正文区、空状态和详情沿用主卡底色。 |
| 操作控件与浮层 | 日历网格、输入框、选中行、按钮和焦点环可保留识别操作所需的边界或底色。内部控件保持平面。菜单、对话框、下拉框在自己的浮层上绘制边界和材质，仍继承全局主题。 |

**标题栏与导航。** 标题菜单距窗口左缘 80px。28 × 28px 图标和 WorkDay 文字之间留 `--space-6`。菜单右侧用 `--text-xs` 和 `--muted` 显示今日待办说明，保留窗口拖动。图标、名称、说明和 macOS 窗口按钮的中心距顶边 22px。下方导航左右各留 `--space-10`，按钮上下内距为 `--space-8`，左右内距为 `--space-12`，图文间距为 `--space-10`。组间总距为 `--space-16`。收起后导航图标在窗边与主卡之间居中。

**项目与聊天。** `.project-shortcuts` 和聊天标题共用 `--size-browserHeader`（紧凑 36px、标准 44px）。浏览器收起且对话无消息时，两侧同步隐藏底线，仅保留 28px 浏览器开关。标题用 `--text-chatTitle` 与 `--weight-medium`。树内分组标题为 `--text-xs`、`--muted`。当前对话使用 `--surface-selected` 和 `--text`，普通行用 `--soft-text`。

**接入新页面。** 在 `.primary-area` 内挂载页面的 `section.page`，详情与页签在原页面位置切换。页内各组使用标题、留白和相邻模块之间的一条线组织。项目目录与对话在 `.workspace-content` 中并排。为新路由复用现有导航和对话挂载位置，保留编辑草稿、键盘焦点和浮层的既有行为。

**滚动与小窗口。** 主卡四边固定。导航在 `size.navigationExpanded` 与 `size.navigationWidth` 之间切换，宽度和底部按钮共用 `motion.navSlide`。宽窗选择保存在本机 `workday.navigation-collapsed`。窄窗默认收起，临时展开不改写宽窗偏好。断点和各页降级顺序统一见[窗口变窄时](design/interface-style.md#窗口变窄时)。单栏长页在 `.primary-area` 滚动。首页宽窗左右并排，月历和日程分别滚动，日程下方保留编辑区。首页在 970px 及以下显示周条，日程和输入区占用余下高度。按「月历」展开整月后，`.workspace-content` 可纵向滚动。项目页目录与聊天记录各自滚动，编辑区留在视窗内。目录按主卡内容区的实际内宽调节，右列至少保留 `size.projectChatMin`（默认 320px）。

**验收。** 在隔离的 Electron 数据目录运行 `scripts/smoke/workspace-spacing-smoke.cjs`，检查分栏、插件详情与设置内页，查看齐边、圆角和单条分隔线。检查 1500px、1100px 以及最小 660×620 窗口，滚动至最后一个操作并调整项目树。覆盖浅色、深色与跟随系统，检查折叠导航的图标中心到窗口左缘、主卡左缘的距离是否相同。

Plugin、Skill、MCP 和定时任务共用 [CatalogListItem](../src/renderer/shared/CatalogListItem.tsx)。行高为 `--size-pluginListRow`（紧凑 52px、标准 64px），行间使用 `--space-6` 留白（紧凑 4px、标准 6px），悬停底色带圆角。对话流程目录沿用同样的间距和圆角。通用列表单列限宽 880px，状态图标和文字紧跟说明，更多菜单在行尾按需显示，触摸设备常显。定时任务的 `.schedule-list` 使用全部可用宽度，名称、执行时间、状态和常显操作分别对齐，窄窗沿用原有换行规则。插件详情沿用组件徽标，示例用列表与右箭头，双列信息的标签用 `--muted`。

知识库默认显示「知识树」，「我的资料」保留手动管理。两个页签的计数使用 `--muted` 和 `--text-sm`。目录以折叠箭头、缩进、树线和 `--surface-selected` 表示层级与选中主题，章节导航用次级文字。文章栏与目录用单条细线分开，正文限宽 48em。空态复用 `Empty` 的 `knowledge` 插图和 `compact` 模式。

侧栏和快速打开里的「工作流」直接进入对话流程目录。当前发布号与草稿、文件来源等状态都用次级文字显示，不加下拉箭头或切换控件。

对话流程的 `.harness-canvas` 使用 `--surface-subtle`、`--radius-card` 和 1px 的 `--border-subtle`。每个 16px × 16px 单元以 `--border-strong` 绘制半径 1px 的点，随系统明暗切换。

MCP 的「授权只读能力」复用确认弹窗，列出服务、能力与聊天或定时计划名称。点击「授权」采用能力声明的参数结构，资源固定到对应 URI。高级 JSON Schema 编辑区默认折叠。保留编辑范围与撤销，移除手动调用控制台和信任复选框。

跨源历史开关与所选上下文共用 `.context-chips`。按钮默认关闭，按下时使用 `--surface-selected` 与 `--text`，提示写明本次发送的方向和条数上限。

## 配色与材质

变量名省略 `--` 前缀，颜色按同一行变量的顺序对应。新控件用 `--accent`，它引用保留的 `--mint`。强调底上的文字和图标用 `--accent-ink`，内容面上的强调文字用 `--accent-text`。插画使用 `--art-accent` 和 `--art-accent-soft`。

| 变量 | 纸墨 | 曜石 |
| --- | --- | --- |
| `frame`、`app-surface`、`canvas` | `#f3f3f0`、`#f3f3f0`、`#f3f3f0` | `#111214`、`#111214`、`#111214` |
| `surface`、`input`、`composer-background` | `#ffffff`、`#ffffff`、`#ffffff` | `#18191c`、`#18191c`、`#18191c` |
| `surface-subtle`、`surface-soft` | `#f7f7f4`、`#efefeb` | `#141518`、`#1e1f23` |
| `surface-selected`、`surface-strong` | `#ebebe6`、`#e6e6e0` | `#26282d`、`#2a2c31` |
| `button`、`button-hover` | `#ffffff`、`#efefeb` | `#1e1f23`、`#26282d` |
| `text`、`soft-text` | `#1f1f1c`、`#45453f` | `#ececea`、`#c9c9c4` |
| `muted`、`faint-text` | `#6b6b64`、`#8a8a82` | `#9b9b95`、`#75756f` |
| `border`、`border-subtle` | `#e3e3de`、`#ecece8` | `#2b2d32`、`#232529` |
| `border-strong`、`border-hover` | `#d4d4cd`、`#b9b9b1` | `#3a3d43`、`#55585f` |
| `mint`、`mint-dark` | `#1f1f1c`、`#ebebe6` | `#ececea`、`#26282d` |
| `accent-hover`、`accent-text`、`accent-ink` | `#3a3a35`、`#1f1f1c`、`#ffffff` | `#ffffff`、`#f4f4f2`、`#18191c` |
| `accent-shadow`、`accent-divider` | `#1f1f1c0d`、`#ffffff40` | `#ffffff0e`、`#18191c40` |
| `danger` | `#b4412f` | `#e8836f` |
| `priority-p0-text`、`priority-p0-background` | `#b4412f`、`#f7e5e0` | `#ef9583`、`#3a2420` |
| `priority-p1-text`、`priority-p1-background` | `#8a5a00`、`#f5ead2` | `#e3ba68`、`#342b19` |
| `priority-p2-text`、`priority-p2-background` | `#6b6b64`、`transparent` | `#9b9b95`、`transparent` |
| `rest-text`、`rest-background` | `#3f6b4e`、`#e8f0ea` | `#93c6a3`、`#1d2a22` |
| `work-text`、`work-background` | `#8a5426`、`#f5ebe0` | `#e2ab7b`、`#32261b` |
| `day-background`、`weekend-background` | `transparent`、`#fafaf8` | `transparent`、`#151619` |
| `day-hover`、`day-card`、`day-card-hover` | `#f3f3ef`、`#ffffff`、`#f7f7f4` | `#1e1f23`、`#18191c`、`#1e1f23` |
| `deadline-underlay`、`deadline-stripe` | `#8a5a0014`、`#ffffffa6` | `#e3ba6814`、`#ffffff0d` |
| `activity-1`、`activity-2`、`activity-3`、`activity-4` | `#e6e6e0`、`#c2c2b9`、`#86867d`、`#3a3a35` | `#24262a`、`#3b3e45`、`#6c7078`、`#c8ccd2` |
| `notice-background`、`notice-border`、`notice-text` | `#f6f4ec`、`#e6e0cc`、`#5c5236` | `#22211b`、`#3a3628`、`#d9cfa8` |
| `error-background`、`error-border`、`error-text` | `#fbefeb`、`#efcfc5`、`#93402e` | `#2a1c19`、`#4a2c25`、`#f0a493` |
| `panel-shadow` | `#1f1f1c0a` | `#00000066` |
| `modal-background`、`modal-backdrop`、`modal-shadow` | `#ffffff`、`#1f1f1c40`、`#1f1f1c2e` | `#202226`、`#00000080`、`#000000a6` |
| `message-background` | `#f3f3ef` | `#1e1f23` |
| `message-info-background`、`message-info-text` | `#1f1f1c`、`#f3f3f0` | `#2a2c31`、`#ececea` |
| `message-info-muted`、`message-info-border`、`message-info-cache` | `#a8a8a0`、`#3a3a35`、`#8fc3a0` | `#9b9b95`、`#3a3d43`、`#93c6a3` |
| `art-accent`、`art-accent-soft` | `#a8865a`、`#a8865a26` | `#c9a46e`、`#c9a46e2e` |

正文、柔和正文和次级文字与 `surface`，以及 `accent-ink` 与 `mint` 的对比度均须达到 4.5∶1。[配色测试](../tests/appearance/palette.test.ts)逐组计算 WCAG 对比度。导航的 `--nav-selected` 用 `color-mix` 把正文色以浅色 6%、深色 8% 混入透明底，选中时字重为 600，悬停为 4%。屏幕截图选区必须在任意画面上可辨认，只有捕获层的选区线使用独立的 `--shot-line` 颜色。

卡外框架的 `chromeTint` 为 60%，模糊半径 22px，饱和度 1.25。卡内 `surface`、`card`、`input`、`hover`、`selected` 和模态层底色为 100%，浮层为 96%。深色面板的顶部高光由阴影绘制。

| 阴影 `--shadow-*` | 纸墨 | 曜石 |
| --- | --- | --- |
| panel、composer | `0 1px 2px #1f1f1c0a` | `inset 0 1px 0 #ffffff0e, 0 1px 2px #00000066` |
| button | `0 1px 1px #1f1f1c0d` | `0 1px 1px #00000066` |
| navigation | `none` | `none` |
| tooltip、messageInfo | `0 6px 20px -6px #1f1f1c33` | `0 8px 24px -8px #000000b3` |
| notification、popup、modal | `0 16px 40px -12px #1f1f1c38, 0 2px 6px #1f1f1c0f` | `inset 0 1px 0 #ffffff12, 0 18px 48px -12px #000000b3` |

## 组件用色与布局

月历选中与悬停共用 `palette.day-hover` 底色，假期与调休日保留各自的浅底。今天在月历和周条均用 `--accent` 实心圆，数字用 `--accent-ink`。选中其他日期时数字加粗并用 1px 的 `--accent` 描边，键盘焦点用数字下划线提示。月历以 `radius.card` 裁切，边框和内部网格均用 1px 的 `--border-subtle`。农历和节假日名称共用日期右侧的一行，右端仅保留「休」「班」。跨月只降低首行的不透明度。

截止日期格的斜纹由 `palette.deadline-stripe`（半透明白色）和 `palette.deadline-underlay`（浅衬色）控制；`size.deadlineStripeWidth`、`size.deadlineStripePeriod` 分别控制线宽和重复间距。斜纹叠加在日期底色上，不遮挡数字和标记。

月历待办圆圈与数量按当天未完成、未删除事项的最高优先级着色。P0、P1 分别用 `--priority-p0-text`、`--priority-p1-text`。P2、完成数、会议数和计划数用 `--muted`，逾期用 `--danger`。

日列表的会议和事项默认透明，悬停和行内焦点使用 `--day-card-hover`。标题、条目和新增按钮共用 `--agenda-inset`、`--agenda-gap`。最小行高为 `max(var(--size-dayListRow), var(--size-inlineInput) + 2 * var(--space-6))`，行高基准分别为紧凑 34px、标准 40px，行距 2px。分组标题用 `--text-agendaHeading`。行尾操作与标题共用网格区域，右对齐渐隐底上的 24px 按钮使用 14px 图标。P2 和未关联项目在悬停、键盘聚焦或打开菜单时显示，无悬停设备常显。

日程会议时间用 `--font-mono`、表格数字、`--text-sm` 和中等字重，`--muted` 文字配 `--surface-subtle` 底色，圆角用 `--radius-small`，内距用 `--space-3` / `--space-6`。标题用 `--text`，完整时间与标题通过提示显示。菜单栏的 `time.menubar-time` 保留 Avenir Next Condensed 和两位上标分钟（`10⁰⁰`）。进行中的开始时间用 `--text`，已结束的时间与标题用 `--faint-text`。

首页输入框由 `.composer[data-collapsed=true]` 收至 40px，使用 `--surface-subtle`、1px 的 `--border-subtle` 与 `--radius-lg`。聚焦、打开浮层、有草稿、附件、上下文或错误时展开。高度过渡为 150ms，减少动态效果时直接切换。

展开的统一输入框使用 `--composer-background`、1px 的 `--border` 与 `--radius-lg`。内部聚焦时边框为 `--border-strong`，外圈宽 3px，颜色为正文色混入透明底 6%。底栏左侧在上下文按钮之后排列项目与工作流，采用 `width="content"`、160px 上限、`--text-chatControl` 和 `--icon-sidebar`，悬停用 `--button-hover`。右侧放模型与 28px 圆形发送按钮。可发送时用 `--accent`，禁用时用 `--surface-strong` 和 `--faint-text`。首页草稿和日历范围在框外右对齐，使用 `--text-xs` 与 `--muted`。

消息区保留跳转标记与透明轨道的细滚动条，滑块用 `--border-strong`。回到底部使用 `--shadow-tooltip`，底距为 `--space-12`。用户气泡用 `--message-background` 与 `--radius-card`，助手行内代码用 `--surface-soft`。「执行过程」摘要用 `--radius-xl`，焦点环用 `--border-strong`。时间线用 `--border-subtle`，5px 节点由 `--border-strong` 切换到当前或末项的 `--text`。步骤与回执共用 `--text-chatControl`，分别用 `--muted` 与 `--soft-text`。

项目对话的消息区和输入区共用 `--size-messageReadingWidth`。消息左右留白等于输入区边框宽度、`--space-12` 和 `--space-6` 之和。执行过程和当前状态共用 `--icon-md` 和 `--size-messageAction`。代码块与表头用 `--surface-subtle`，文件卡复用 `--radius-card`，名称用 `--weight-medium`，格式和大小用 `--text-xs` 与 `--muted`。

对话框遮罩用 `--modal-backdrop` 和 2px 模糊。标题用 `--text-modalTitle` 与 `--weight-semibold`。标题区和操作区共用无分隔线的渐变背景，从顶部或底部的白色（5% 不透明度）向正文渐变至透明，明暗主题使用同一种白色。仅背景渐变，文字和控件不变。正文滚动区的上下边缘各用 `--space-8` 的渐隐遮罩，首末项留在渐隐范围内侧。全局操作统一放在 [ModalFooter](../src/renderer/shared/ui.tsx)，按钮靠右，先次要后主要，圆角为 `--radius-md`。`submitDisabled` 同步限制按钮与表单提交，取消仍可用。

设置依次为「通用」「模型」「功能与权限」「数据与连接」。默认进入「通用」，从上到下为外观、快捷键、天气位置。「模型」左侧先放「默认模型」，再列出模型源。右侧随选择显示新聊天与生图主备模型，或选中源的详情。详情和各页表单最大宽 760px。模型列表下方依次为连接测试、Token 活动，近 53 周无用量时省略网格。「功能与权限」管理 AI 操作应用和可选功能包。GitHub 连接位于「数据与连接」末尾。

模型目录使用自适应卡片网格，`size.settingsModelCardMin` 控制每列最小宽度、`size.settingsModelCardHeight` 控制卡片最小高度、`size.settingsModelList` 控制目录滚动区最大高度；卡片间隔为 `space[8]`，底色与圆角复用 `palette.surface-subtle` 和 `radius.md`。

知识库、插件、工作流、设置、定时任务共用 `.page` 的内距和标题位置。默认内距取 `space[29]`，不超过 1160px 时取 `space[24]`，不超过 740px 时纵向取 `space[20]`、横向取 `space[15]`。一级标题的最小高度为 `size.button`，右侧有操作时标题仍与其他页面对齐。

设置、插件、知识库的 Mantine 页签栏共用 `.tabs`。最小高度用 `size.navButton`，文字用 `fontSize.content`。页签栏底部只画一条 `border.thin`（1px）的 `palette.border-subtle` 分隔线，按钮下边距取其负值，面板只留上内距。选中态读取 Mantine 的 `data-active`，提高字重并用 `palette.mint` 绘制与底线重合的内侧下划线。焦点环绘于按钮内侧。

## 窗口接入与组件库

`themeConfig.themes` 提供两套完整的 `palette`、名称、说明和 `colorScheme`。修改配色时同步检查两套定义。`getTheme(id, density)` 从 `themeDefaults` 逐组复制公共值，合并该主题的 `tokens`，再按密度调整。每次切换都从干净的默认值开始。

[主窗口](../src/renderer/main.tsx)、[菜单栏](../src/renderer/calendar/menubar.tsx)和[截图窗口](../src/renderer/screenshots/ShotWindow.tsx)共用 [useWindowAppearance](../src/renderer/shared/component-theme.tsx)。它通过 `watchSystemScheme` 监听 `(prefers-color-scheme: dark)` 的变化，卸载时移除监听。系统切换无需写回偏好。固定主题忽略系统明暗。

`applyAppearance` 在布局阶段将用户选择写入根节点的 `data-appearance`，将实际的 `mono` 或 `dark` 写入 `data-theme`。原生 `colorScheme`、`themeVariables` 输出的全部 CSS 变量以及 `WorkDayProvider` 传给 Mantine 的 `forceColorScheme` 采用同一份解析结果，挂载到 body 的 Portal 也能继承。

聊天、默认模型和定时任务共用 Mantine `Select` 模型选择器，按模型源分组，选项和已选值只显示模型名称。弹层宽度与列表最大高度由 `size.modelMenu` / `size.modelMenuMaxHeight` 控制，超长列表滚动；圆角、阴影和选中底色复用 `radius.card`、`shadow.popup`、`palette.surface-selected`。

滚动模型列表时，当前模型源的标题固定在菜单顶部，下一组到达时将其推走。组名以单行显示，过长时省略，悬停可读全名。键盘导航为组名留出空间，让当前选项保持可见。

`src/renderer/shared/ui.tsx` 中的共享 `Dropdown` 和 `ModelPicker` 接受 `width`：`width={240}` 使用固定 240px，`width="fill"` 铺满可用区域（默认），`width="content"` 随当前选中文字或占位文字宽度收缩。聊天使用 `content`，设置和定时任务表单默认 `fill`。内容宽度用 Electron 支持的 CSS `field-sizing:content` 计算，跟随字体和主题变化，并受父容器限宽；长名称截断，不挤出发送按钮。触发器宽度与展开菜单宽度独立。

## 保留在 CSS / 素材中的部分

[空态场景](../src/renderer/shared/art.tsx)、[组件徽章](../src/renderer/shared/ComponentIcon.tsx)、[活动插画](../src/renderer/calendar/InkLandscape.tsx)和[天气图标](../src/renderer/weather/weather-art.tsx)都用 React 内联 SVG。路径和 `viewBox` 留在组件中，圆头描边继承 `currentColor`，图层配色使用[公共样式](../src/renderer/style.css)里的主题变量。明暗切换时沿用同一套几何，每幅只强调一处。

| 图层 | 用途与颜色 |
| --- | --- |
| `.art-plane` | 用 4.5% 的 `currentColor` 画错位的底层纸面。 |
| `.art-face` | 用不透明的 `--surface` 遮住后层，只有 1.5 单位的轮廓线使用 22% 的 `currentColor`。 |
| `.art-line` / `.art-ink` | 结构线用 38% 的 `currentColor`、线宽 1.5，视觉重点用 80% 的 `currentColor`。 |
| `.art-accent` / `.art-accent-soft` | 书签、勾号等细节使用 `--art-accent`，同一处的衬底用 `--art-accent-soft`。 |

- 空态在 96 × 96 网格中绘制。标准和紧凑密度的 `size.emptyArt` 分别为 88、72px，小号空态用 `size.emptyArtCompact`（64、52px）。共享 `Empty` 在插画下留 `space.11`，首页待办直接使用 `EmptyArt`。
- Skill、MCP、Plugin 在 24 × 24 网格中绘制，线宽 1.6。徽章用 `size.componentIcon`，详情头标用 `size.pluginDetailIcon`。只有徽章本身绘制边框和顶部高光，外层只负责尺寸和对齐。
- 每次更换首页活动时，在 [AgendaBanner.tsx](../src/renderer/calendar/AgendaBanner.tsx) 的 `featuredActivity` 中指定标识、标题、玩法入口和插画。入口接收 `date`、`dayLabel`、`title` 和作为 `children` 传入的插画。活动特有的样式按 `data-activity` 限定。日期变化时入口只重置本局，保留插画节点和播放进度。天气独立查询，没有预报时游戏照常可用。
- [山水飞鸟](../src/renderer/calendar/InkLandscape.tsx)在首页打开时自动沿闭合曲线循环飞行。每圈时长由 [iching.css](../src/renderer/calendar/iching.css) 中的 `--yi-lap` 控制，默认 16 秒。三只鸟错开出发，每圈分别完成 6、5、4 组振翅和滑翔。开启「减少动态效果」时，沿用同一条曲线上的三个静止位置。
- 首期山水图的远山横向铺满，松亭与飞鸟按 172 × 56 等比缩放。横幅借用标题上下的留白，保持原有日程列表位置。天气图在 24 × 24 网格中绘制，主线宽 1.5，悬停或聚焦时轮廓由 `--muted` 加深到 `--soft-text`。天气在文字右侧与首行顶部对齐，两档密度的 `size.weatherArt` 都为 28px。菜单栏只显示文字。
- 九类[天气插画](../src/renderer/weather/weather-art.tsx)按各自的节奏自动循环。仅图标内部的元素运动，悬停或聚焦时只加深轮廓，动画继续播放。系统开启「减少动态效果」时显示静态图标。

`src/renderer/style.css` 保留选择器、布局、定位关系、百分比、滚动及响应式结构。媒体查询和容器查询阈值仍是字面量，因为 CSS 自定义属性不能用于这些查询条件。日历格数、整体布局宽度、聊天跳转标记的几何也保留原处。圆形的几何、透明背景和遮罩黑色不是独立主题配色。

## 验证

运行 `node_modules/.bin/vitest run tests/appearance` 检查迁移、明暗切换、对比度及尺寸。运行两项 TypeScript 检查并构建后，可用[外观烟测](../scripts/smoke/appearance-smoke.cjs)核对预览、键盘、持久化和系统跟随，用[主题配置烟测](../scripts/smoke/theme-config-smoke.cjs)核对真实窗口与 Portal 的计算样式。主题配置烟测先用 `baseline` 保存 v4 基准，再在同一日期用 `compare` 比对。用[密度烟测](../scripts/smoke/interface-density-smoke.cjs)检查窄窗及常用控件。Electron 验证使用隔离数据及合成夹具，不连接个人模型源或修改真实待办。
