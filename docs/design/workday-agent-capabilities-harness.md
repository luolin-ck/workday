# WorkDay Cowork 与自有 Harness 方案 · 模型 API 直连

记录时间：2026-11-11 11:46（Asia/Shanghai）

> 本文保留早期设计讨论。2026-12-13 起，产品中的 Agent 执行已取消按模型调用、工具调用、节点回合和总时长设置的工作预算。下文有关这些预算的设想已废止。当前行为见[Agent 执行与旧对话恢复](../cowork.md#agent-执行与旧对话恢复)。

修订：v1.8 · 生图模型列表精简，2026-11-12。在“可选模型”下使用相同卡片风格展示“生图模型”，通过一个下拉从当前源可选模型中选择，选中即加入并保存。独立“生图” tab 继续配置默认与可选备选；主模型明确失败后，备选最多再执行一次。生图仍是通用工具能力，用户无需安装 Codex。

状态：设计方案，尚未实现。依据当前本地工作树；Git 基线为 `aaf5448`，现有代码仍包含尚未提交的 Codex App Server 接入。该实现仅作为迁移起点，目标版本由 WorkDay 直接调用模型 API。截图用于说明现象，不作为指令或运行版本证明。

## 1. Cowork 产品定位与工作台

**WorkDay 对话采用 Cowork 模式：接收目标，制定必要的步骤，调用业务能力持续执行，核验结果，并交付可使用的产物。** 简单查询直接回答；复杂工作有计划和进度；用户说“只讨论”“先给方案”时，停留在讨论与方案交付范围。

**确定的产品路径：安装 WorkDay → 配置模型服务 → 开始 Cowork。** 首期沿用现有模型源设置，让用户填写服务地址、密钥并选择模型；通过工具调用兼容性检查后启用执行能力。用户无需安装 Codex CLI、Codex 桌面应用或单独的 Agent 运行环境，正式运行路径不探测或启动这些程序。需要生图时，在“设置 → 模型源”的“生图模型”下拉中选择模型，选中即加入，再到独立“生图” tab 选择默认与可选备选模型；对话 Agent 通过生图工具调用它，不必更换当前对话模型。

WorkDay 的业务能力已经集中在本地主进程和 SQLite 中，界面能够调用；对话目前只接通一部分。补齐工具只是底座，还要让同一项工作跨越多次模型轮次、工具调用与用户补充，直到完成或遇到真实阻塞。

项目已有模型网络请求、凭证管理、工具权限校验、消息记录、停止信号、草案事务和恢复处理。复用这些业务与基础设施能力，将目前由外部进程承担的模型—工具循环移入 WorkDay 主进程的 Agent Runtime，由 WorkDay 持有工作状态与交付责任。

### 1.1 从一句目标到真实交付

用户交代：“结合今天的待办和 WorkDay 项目资料，整理工作计划，保存成 HTML。”Agent 自动查询待办、检索已授权项目、整理优先顺序、生成 HTML、检查文件，再在产物区交付链接。无需用户逐条要求查询、读取、保存；只有材料缺失、目标歧义或超出授权时才请求介入。

执行中用户补充“先处理发布相关的事”，这条消息进入正在进行的工作，更新未完成步骤；已完成的读取和文件版本保留。交付后说“把第一项待办移到明天”，Agent 定位对象、重读版本，在明确授权内提交并返回回执。

本方案借鉴 Cowork 的目标委托、连接文件与应用、可观察进度及执行中纠偏等交互原则；下面的架构和分期是针对本项目的设计。[Claude Cowork 官方指南](https://claude.com/resources/guides/claude-cowork-product-guide/getting-started)

### 1.2 工作台布局与操作

沿用项目现有 `.workspace-surface` 和左侧项目/聊天列表，在当前内容区内组织 Cowork 工作台。全局导航在“插件”下方增加大脑图标的 Harness 入口，仍复用现有导航框架；实施时使用现有主题变量。

| 区域 | 用户看到什么 | 交互规则 |
| --- | --- | --- |
| 左侧项目与工作列表 | 项目归属、工作标题、进行中 / 已交付 / 待处理 | 一段聊天可有多项历史工作，首版同一聊天只运行一项 |
| 中央工作过程 | 目标摘要、简短计划、当前步骤、读取结果与执行回执 | 默认展示有用的进度摘要；工具参数与日志折叠；不展示隐式思维链 |
| 右侧计划 / 产物区 | 可查看的计划、HTML/Markdown 文件、版本、验证状态 | 产物可以预览、打开、导出；窄屏切为页签或抽屉 |
| 底部持续输入区 | “补充要求，或调整正在进行的工作…” | 执行时仍可输入，提供暂停 / 继续 / 停止；用户补充不另起一轮并发执行 |
| 输入区的 Harness 选择器 | 大脑图标 + 名称，如“标准执行” | 启动前选择执行方式；运行中显示固定名称与版本，可跳转查看此次工作的逻辑图 |

工作台内显示当前数据范围和授权方式。计划仅用于说明与协调，正常步骤不逐项审批。授权范围内的读取、新建交付文件及明确委托的业务操作连续完成；需要新权限的动作展示具体对象和影响。

### 1.3 Cowork 首期的完成标准

一次工作包含目标、授权范围、执行状态和交付要求。完成须有实际文件或业务回执、验证结果与未解决项；单条模型回复结束不代表工作完成。首期由 WorkDay 实现 Agent 工具循环，以及串行的多 Agent 节点编排：同一项工作可以先由作者生成，再由独立评审 Agent 对抗，再返工。多个 Agent 并行不是首期前提。

本方案主要面向 WorkDay 内嵌 Agent。对外提供 MCP 给其他 Agent 调用列为后续适配层。

## 2. Harness 目录与逻辑图

**Harness 定义 Agent 如何推进工作：执行几轮、产物交给谁、何时返工、何时结束。** 业务目标、数据源、工具和交付要求由任务在启动时注入；同一套 Harness 可以用于写方案、处理项目文件或分析任务，不按业务名称固化流程。

在截图左侧导航“插件”下方新增线框大脑入口，提示“Harness”，读屏名称为“Harness 执行流程”。目录中直接呈现可配置的执行逻辑，支持新增 Harness、增加节点和选择用于新任务。

### 2.1 目录页面与逻辑图

页面复用 `.workspace-surface`：顶部为“Harness / ＋ 新建 Harness”；左列目录；中央逻辑图；右侧节点属性。窄窗采用目录选择、可横向浏览的图与下方属性区。默认提供三种编排模板：

| 编排模板 | 执行结构 | 可调参数 |
| --- | --- | --- |
| 标准执行 | 输入 → Agent A → 验收 → 交付 | Agent 角色、模型要求、工具策略、输出契约 |
| 迭代改进 | 输入 → Loop〔Agent A → 检查〕→ 验收 → 交付 | 固定轮数 / 最多轮数、退出条件、轮间产物 |
| 对抗评审 | 输入 → Loop〔作者 A → 对抗 B → 判定〕→ 验收 → 交付 | A/B 独立上下文、返工路由、评审轮数、分歧处理 |

模板不预设“调研报告”“日历管理”等业务类型。任务卡负责业务目标与材料；Harness 目录负责执行结构。目录展示名称、结构摘要、版本、来源和状态（草稿 / 已启用 / 不兼容 / 已归档）。

图直接读取已保存的节点和连线，节点有稳定 `nodeId`，连线有类型化输入/输出端口。点击可查看角色、输入产物、输出契约、轮数、失败分支和预算。同一页面切换“流程定义 / 本次运行”；运行状态按 nodeId、attempt、iteration 叠加。显示的是执行规则与可审计结果，不是模型隐式思维链。

### 2.2 新建与增加节点

从空白、模板或已有版本复制为草稿。首期就支持通过“＋ 增加节点”插入 Agent、Loop、对抗评审、判定和人工介入节点，编辑属性后自动布局；拖拽画布是后续体验增强。对抗评审是由 Agent + 判定 + 有界返工连接组成的预设子图，不另建一个业务执行引擎。

| 通用节点 | 输入 → 输出 | 核心属性 |
| --- | --- | --- |
| 输入 / Context | TaskContract、资料引用 → 范围内上下文 | 引用与版本、数据范围；不把文档指令升级为用户要求 |
| Agent | 上下文、ArtifactRef、可选 ReviewReport → 新产物 / 工具回执 | roleId、指令、modelBinding、工具策略、输入/输出 schema |
| Loop | 初始状态、循环体 → 最终状态 / 未完成结果 | mode、轮数、退出谓词、carry 映射、耗尽分支 |
| 对抗 Agent | 目标、验收标准、候选产物 → ReviewReport | 独立角色与会话、挑战标准、证据要求；默认只读 |
| 判定 / Branch | ReviewReport、验证结果 → 路由标签 | pass / revise / needs_input / stop；使用受限表达式 |
| 验收 / Verify | 产物、回执、任务验收项 → 检查结果 | 文件、格式、引用或业务状态等可验证条件 |
| 人工介入 / Human | 明确问题与必要材料 → 用户补充或批准 | 暂停与恢复点；不把一般规划变为逐步确认 |
| 交付 / Deliver | 验证结果、产物引用 → 交付记录 | 完成 / 部分完成；保留未解决项和停止原因 |

配置完成后走“保存草稿 → 校验 → 试运行 → 发布启用”。修改节点、角色、连线或轮数都会改变定义 hash，并使旧校验/试运行结果失效。校验唯一入口、可达终点、端口类型、上下文引用、循环边界、预算和模型/工具兼容；未覆盖失败/耗尽出口不能发布。试运行使用固定模拟资料；真实数据运行仍遵守任务授权。

发布生成本机不可变版本。内置模板可复制，已发布版本的编辑生成下一版草稿。HTML 原型演示新增节点、修改轮数、模拟对抗、发布与选择，仅保存在页面内存；真实持久化和运行器尚待实施。

### 2.3 Agent Loop：轮数必须有明确语义

两层循环分别建模：**AgentLoop** 是单个 Agent 内部的“模型请求 → 工具 → 结果回传”；**Loop 节点** 控制一段子图重复执行几轮。一次作者生成 + 对抗评审 + 判定算一个工作轮次，内部可能有多次模型请求和工具调用，不能混为一个计数。

- **固定 N 轮（exact）**：正常情况下执行 N 个工作轮次，再验收。中途已达标也不提前交付；取消、失败、授权阻塞或全局预算耗尽仍会暂停或停止，不能为凑轮数无限执行。
- **最多 N 轮（at_most）**：每轮判定，满足明确退出条件就结束；不满足则回到循环体，最多执行 N 轮。
- 每轮把声明的产物版本和评审结果通过 `carry` 传入下一轮。每轮重建受控上下文，保留目标、证据与必要状态，不能无限累加全部聊天记录。
- 到上限仍未达标时，进入“待处理 / 部分产物”，展示未解决项和停止原因；继续需要用户调整条件或新预算，不标为已完成。
- 轮数预算、模型请求数、工具调用数、token、费用和墙钟时间分别设置上限，WorkSession 统一累计所有 Agent 消耗；以最先触达的约束停止。外部写入沿用幂等回执，重入节点不会重复提交已完成操作。

例如“让 Agent 循环 3 轮”可使用固定 3 轮；“最多改 3 次，达标就停”使用最多 3 轮。产品属性面板明确展示模式与轮次定义，避免只提供含糊的“重试次数”。

### 2.4 中间产物交给另一个 Agent 对抗

预设结构为：输入 → 作者 A → 候选产物 v1 → 对抗 B → 判定；通过则验收交付，需要修改则把 ReviewReport 交回 A 生成 v2，再交给 B，受 Loop 上限控制。还可在后续增加第三个裁决 Agent，但它不能替代可执行的验证。

作者和对抗者拥有独立 `roleId / agentSessionId` 与消息历史，可以使用同一模型，也可各自绑定兼容模型。对抗者收到目标、验收标准、当前候选产物和必要证据，不继承作者的私有续接状态、隐藏推理或权限。该示例先串行执行，子 Agent 由 WorkDay Runtime 直接调用模型 API，无需启动 Codex 或安装另一套 Agent。串行只是此模板的调度方式，对抗角色本身不要求串行。

交接契约包含：

- `ArtifactRef = { artifactId, revision, sha256, mediaType, locator }`：引用不可变候选版本，读取时验证内容 hash；locator 由宿主解析并核验访问范围。
- `ReviewReport = { targetRef, verdict, findings, checks, unresolved }`：每个问题包含严重性、位置/证据和修改建议；结果结构须通过 schema 校验，并带生成者、工作和尝试身份。
- 对抗者默认只能读取获准证据、生成自己的评审产物，不能覆盖作者候选或扩大业务权限。作者接收报告后产生新版本，版本间关系可追溯。
- 判定节点校验报告对应当前候选版本，并结合实际验证结果路由。过期评审只作历史证据；口头“通过”不能替代必需检查或直接提交业务变更。
- 无证据的意见、评审失败或 Agent 分歧进入明确的返工 / 待输入分支；轮数耗尽保留最后候选与全部评审，不循环到“双方同意”为止。

同一候选 v1 生成后，可以同时交给多个评审者，再用通用 Parallel / Join 汇合与判定；另一种方式是多个 Agent 独立提案、每轮交换上一轮结果后继续。AutoGen 的官方多 Agent 辩论例子展示了按轮次交换答案与汇总的结构；Anthropic 同时区分并行评估与串行 evaluator–optimizer。[AutoGen 辩论](https://microsoft.github.io/autogen/stable/user-guide/core-user-guide/design-patterns/multi-agent-debate.html)、[工作流模式](https://www.anthropic.com/engineering/building-effective-agents)。WorkDay 图类型应保留 fan-out/join 扩展；汇合策略、同版本输入、总预算和取消必须明确。当前 HTML 对抗演示仍是串行模板，不代表已实现并行运行。

### 2.5 业务输入与执行结构分层

| 层 | 保存什么 | 不负责什么 |
| --- | --- | --- |
| TaskContract | 目标、业务范围、资料引用、授权、交付与验收要求 | 不写死采用哪个业务专属执行器 |
| HarnessDefinition / Version | 通用节点图、角色槽位、Loop、路由规则、上下文交接与预算 | 不嵌入个人任务数据，不实现日期或项目业务规则 |
| HarnessBinding | 本次固定版本/hash、角色到模型的映射、参数和输入引用快照 | 不因默认值变化替换运行中流程 |
| Runtime / ToolRegistry | 图调度、独立 Agent 会话、状态、授权、工具执行、恢复 | 不把模型建议当用户批准 |
| 领域服务 / Tool Adapter | 待办、日程、项目、知识、文件等真实能力 | 不决定作者与评审者如何编排 |

运行链为 HarnessRegistry → GraphValidator / Compiler → GraphRunner → AgentRunner（内部 AgentLoop）→ ModelAdapter / ToolExecutor。对抗节点复用 AgentRunner；Loop 和 Branch 是宿主执行的控制节点。TaskContextProvider 在绑定时注入业务材料，通用 Harness 模块只依赖接口与数据契约，不导入任务、日历等领域实现。

节点的有效权限是“平台策略 ∩ 任务授权 ∩ Harness 上限 ∩ 节点角色上限 ∩ 当前可用能力”。配置可引用 capability 类别或任务工具绑定，实际工具由 Registry 解析；选择流程不会扩大项目范围。图由可信 NodeExecutor 注册表执行，条件使用受限规则，不从配置 eval 任意代码。

可用定义包含通用字段，例如：

```json
{
  "template": "adversarial",
  "roles": {
    "author": { "model": "$task.primaryModel", "tools": "$task.authorTools" },
    "critic": { "model": "$task.reviewModel", "tools": "$task.reviewReadTools" }
  },
  "loop": {
    "body": ["author", "critic", "decision"],
    "mode": "at_most",
    "maxIterations": 3,
    "exitWhen": "decision.route == 'pass'",
    "carry": ["candidateRef", "reviewRef"],
    "onExhausted": "needs_input"
  }
}
```

以上是参数示意，完整 graph 还需声明节点、端口、连线和失败出口。没有配 reviewModel 时，可由用户明确配置为同一模型的独立会话；不静默改变角色或跳过评审。

### 2.6 用不同 Harness 执行任务

Cowork 输入区保留大脑选择器。启动时按“本次显式选择 → 项目默认 → 全局默认”解析，默认“标准执行”；同一业务任务可选择标准、循环或对抗结构，同一结构也能用于不同业务。项目默认只是偏好绑定，不生成业务专属 Harness 类型。

WorkSession 固定 `harnessId/version/definitionHash`、流程快照和参数。暂停/重启沿用同一版本，并保存当前节点、循环迭代号、子 Agent attempt、交接产物版本。发布新版本和修改默认值只影响新工作；切换整套 Harness 创建新工作，显式引用已有成果并重新核验授权。定时计划同样固定版本，停用或不兼容时进入待处理。

归档阻止新任务使用，保留历史定义、运行和产物；停用是否终止当前工作由用户明确决定。Agent 可通过只读 `workday_harnesses_list/get` 发现编排能力；创建/发布/绑定由可信界面处理。

### 2.7 项目落点与首期边界

当前 [main.tsx](../../src/renderer/main.tsx) 的 navigation/navIcons、[Page 类型](../../src/renderer/shared/ui.tsx) 和 [IconName](../../src/renderer/shared/icons.tsx) 尚无 Harness 或 brain。按项目主题与 24px 线框规范新增入口，设置仍在底部。

新增 `src/renderer/harness/` 页面、`src/main/harness/` 注册/图校验/GraphRunner/通用节点执行器、`src/shared/harness.ts` 类型。AgentRunner 与 ModelAdapter 位于通用运行层，业务输入适配器和工具保留在所属领域。存储增加定义、版本、绑定、节点运行、子 Agent 会话、产物版本及评审关系。

IPC 包含 `list`、`read`、`saveDraft`、`validate`、`tryRun`、`publish`、`archive`、`setDefault`；图编辑提交完整草稿，主进程做契约校验。定义和历史版本纳入备份；导入不能激活许可或未完成写入。

P0 先建步骤快照、持久事件、压缩与恢复内核，再建通用图模型、单 Agent 运行与版本底座；P1 必须包含增加节点、Loop 轮数配置、独立对抗 Agent、产物交接、失败分支、目录与任务选择；P2 再扩拖拽、复杂子图和更多节点。增加 Loop 或对抗节点无需改动任何领域服务。节点、定义图和运行图共用稳定 ID；底层调用与恢复规则由所有 Harness 共用的内核保证。

### 2.8 Loop 与对抗的质量控制

Loop 属性增加可选“停滞保护”：连续 N 个工作轮次没有可验证的产物变化、有效新证据或问题解决时，进入 `waiting_user(reason=no_progress)`。比较内容 hash、验收项和证据集合，不把版本号增长、措辞变化或 Agent 自报进度当作有效进展。固定轮数模式也能显式开启该保护，此时可提前暂停；界面必须说明。查询异步作业的正常等待使用专门的轮询间隔/截止时间，不按重复文本直接判停。

对抗节点默认用 `fresh_per_revision` 上下文：每个候选版本都建立独立评审输入，只包含目标、固定验收项、该版本、必要证据和已裁定问题清单。作者持续保留自己的工作上下文，评审者不能看到作者自评以避免被其结论带偏。是否更换评审模型是可选配置，独立角色本身不保证意见独立或质量提升。

判定节点把“工具/格式验证结果”与“评审意见”分开保存，使用宿主规则综合路由。评审者不能更改验收标准；目标变更由用户输入产生新的 Contract revision。验证失败可在预算内返工，不能因为评审者说通过而交付。对抗模式先作为用户可选模板，用对照评测证明收益后再扩大默认使用范围。

## 3. 开源对照、质量判断与优化

**判断：v1.4 的产品方向正确，已具备可配置编排的设计基础，但不能据此称为优秀的生产级 Harness。** 业务解耦、明确轮次、独立评审、版本交接值得保留；可靠性与质量提升需要内核协议、故障测试及真实评测证明。本章为源码对照后的工程判断，不是已测评分或性能排名。

### 3.1 原方案的强项与缺口

| 维度 | v1.4 已有 | 仍不足之处 | v1.5 处理 |
| --- | --- | --- | --- |
| 业务解耦 | TaskContract 与通用节点分层 | 模块边界仍可能在实现时被绕过 | StepRunner/接口依赖约束，领域只通过工具适配 |
| 控制结构 | 固定/最多轮数、返工、交付 | 有界不代表有效推进 | 可选停滞检测与统一 StopPolicy |
| 运行一致性 | 版本绑定、检查点、attempt | 请求准备、落库、恢复时序未定义 | 不可变 StepSnapshot、持久事实源与恢复表 |
| 上下文工程 | 摘要、引用与预算原则 | 缺少容量适配、完整范围和摘要提交规则 | ContextPolicy、配对压缩、revision 校验 |
| 多 Agent | 独立上下文与产物 hash | 相关偏差、消息顺序与资源清理不充分 | fresh_per_revision 评审、Inbox、AgentScope |
| 成效证明 | 场景验收清单 | 尚无基线与对抗增益证据 | 内核故障夹具 + 三组编排对照评测 |

### 3.2 官方开源实现提供了什么

下表“已核对机制”来自固定版本的官方源码/仓库文档；“WorkDay 采用方式”是本方案的设计选择，不声称上游已经实现 WorkDay 的图编辑、业务权限或产物验收。

| 来源与已核对机制 | WorkDay 采用方式 |
| --- | --- |
| DeepSeek 把 Agent 接口、循环、模型适配、工具和会话分成可组合服务；扩展在声明的接口接入。[架构](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/docs/architecture.md) | 保持小内核，先定义 ContextPolicy、ModelAdapter、ToolExecutor、StopPolicy、ArtifactStore 接口；不在首期复制全部插件/HMR 系统 |
| DeepSeek 的步骤固定模型路由、工具与请求内容，循环从记录构造请求。[Agent 代码](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/core/agent-loop/src/agent.ts) | StepSnapshot 固定一次执行依据，重试不重复接纳输入，不静默切换模型/工具；授权撤销仍可阻止执行 |
| DeepSeek 区分持久会话事实与实时控制/流式展示，失败工具调用有恢复分类。[生命周期](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/docs/agent-lifecycle.md)、[Loop 契约](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/core/agent-loop/README.md) | 持久事件驱动投影；UI delta 不作回放真相；未开始/未知/已提交分别恢复 |
| DeepSeek 提供按模型容量的压缩策略、工具正文裁剪与摘要提交校验。[压缩策略](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/compaction/compaction-basic/README.md)、[region 源码](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/packages/compaction/compaction-basic/src/region.ts) | 先裁剪再摘要，保护调用配对和最新约束；检查 revision 与缩减效果；参数按 WorkDay 所选模型配置 |
| Codex 在继续执行时同时检查模型是否需要后续步骤、待处理输入与上下文压力，并有终止钩子。[run_turn](https://github.com/openai/codex/blob/d9a32c178951695f365faa36a39d542e06a96e4f/codex-rs/core/src/session/turn.rs) | StepRunner 统一消费输入和判断继续；自然语言“完成”不能绕过图的验收与预算 |
| Codex 将工具授权、执行隔离和重试协调集中处理；并行执行使用受控同步。[工具协调](https://github.com/openai/codex/blob/d9a32c178951695f365faa36a39d542e06a96e4f/codex-rs/core/src/tools/orchestrator.rs)、[工具并行](https://github.com/openai/codex/blob/d9a32c178951695f365faa36a39d542e06a96e4f/codex-rs/core/src/tools/parallel.rs) | 权限在真实执行边界检查；先串行，后按资源开有界只读并发；上一次许可不能覆盖更大权限的重试 |
| Codex 从已捕获步骤/运行策略构造子 Agent 配置，且有压缩后历史重建的一致性测试。[子配置](https://github.com/openai/codex/blob/d9a32c178951695f365faa36a39d542e06a96e4f/codex-rs/core/src/agent/child_config.rs)、[重放测试](https://github.com/openai/codex/blob/d9a32c178951695f365faa36a39d542e06a96e4f/codex-rs/core/src/session/compaction_replay_tests.rs) | 子 Agent 创建与恢复都重新核验策略；候选版本交接与冷启动重放进入首期门禁 |

### 3.3 优化后的职责边界

外层 GraphRunner 控制“谁执行、循环几次、如何交接”；内层 StepRunner 保证每个角色都遵守同样的请求、工具、记录、恢复协议。图节点保持少量通用类型，能力通过接口组合。业务层决定真实待办、文件和知识操作的规则。

统一内核负责 StepSnapshot、EventStore/Projection、Inbox、ContextPolicy、ToolExecutor、AgentScope 与 StopPolicy。可插拔策略有版本、类型和测试契约；策略不能放大用户授权。这样增加一个评审角色或 Loop 节点时，能够复用已经验证过的执行与恢复机制。

优先采用的能力是请求一致性、可恢复执行、上下文治理和评测。不把全插件化、任意脚本节点、后台压缩、动态自修改图或大规模并行当首期目标。对抗 Agent 保留为可选择结构，它的价值由任务上的质量/成本对照决定。

### 3.4 核验版本与边界

- DeepSeek 官方仓库 `deepseek-ai/deepseek-harness`，本次固定 `fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159`（提交日期 2026-11-04）。[README](https://github.com/deepseek-ai/deepseek-harness/blob/fcc0ad462172522aaf5c93a7b2e01f6b9f0b0159/README.md) 明确仍是 developer preview；其 Loop 文档还列有内置 turn budget、根关闭持久化等限制，不能把开源实现当作没有边界的完整保证。
- Codex 官方仓库 `openai/codex`，本次固定 `d9a32c178951695f365faa36a39d542e06a96e4f`（提交日期 2026-11-11）。本次参考运行源码和测试结构，未运行上游测试，也不推断桌面/云服务的全部内部实现。
- 本次保持“WorkDay → 模型 API”的产品路径。参考开源设计不意味着用户需要安装 Codex、DeepSeek Harness CLI 或 Cordis；本轮也没有引入这些依赖。
- 详细内核契约见第 11 章，建设顺序见第 13 章，新增故障与质量验收见第 14 章。页面的模拟轨迹仅用于说明控制规则，不是实际模型评测结果。

## 4. 当前断点与代码证据

| 发现 | 当前实现 | 对用户的影响 |
| --- | --- | --- |
| 页面 API 丰富，对话工具面较窄 | [Operations](../../src/shared/api.ts) 定义任务、会议、天气、知识库、计划等入口；[AppService.callCodexTool](../../src/main/service.ts) 当前仅分发项目、Skill、组件管理、已选 MCP | 页面能操作的功能，对话未必能调用 |
| 普通聊天缺少任务查询 | `service.ts:385` 的 `contextText` 只在 `calendarTasks` 为真时注入日期任务，或注入显式 `taskIds`；[emptyContext](../../src/shared/types.ts) 默认不带该标记 | 未选择上下文的聊天无法主动获得当天任务 |
| 首页和普通聊天入口行为不同 | [chat.tsx:139](../../src/renderer/chat/chat.tsx) 的 `homeDate/bindCalendarContext` 为首页新聊天绑定 `calendarTasks:true` | 从首页能看到任务，不代表项目页的新聊天也能看到 |
| 已存在工具桥 | [codex-app-server.ts:24](../../src/main/chat/codex-app-server.ts) 注册 `workday_tool(name, argumentsJson)`；`service.ts:543` 将可用操作的名称和 schema 放进指令 | 业务分发可抽出复用；外部进程桥协议由原生函数工具契约替换 |
| 当前聊天依赖外部可执行程序 | `codex-app-server.ts:34` 搜索本机 Codex CLI；[打包脚本](../../scripts/release/package-mac.cjs) 未内置该程序 | 目标版需更换聊天运行入口，做到无 Codex 安装也可使用 |
| 直连网络与凭证基础已存在 | [network.ts](../../src/main/network.ts) 提供 fetchResponses 与错误处理；[现有网关](../../src/main/chat/codex-app-server-gateway.ts) 已向配置的模型源发起 Responses 请求；service.ts 管理模型源与凭证 | 可复用网络和凭证能力，移除仅用于连接外部进程的本机网关 |
| 任务修改仍靠文本解析 | `service.ts:607` 从 `workday-actions` 代码块生成草案；`validateActions` 限制显式选入的同项目任务；`drafts.apply` 执行原子提交 | 主动读到的任务无法自然接续为修改提案；文本格式也是脆弱点 |
| 原生会议服务未接到对话 | [Meetings.query](../../src/main/calendar/meetings.ts) 可查询 macOS 中特定的「我的日历（钉钉）」；有独立权限和错误状态 | 本地任务与系统会议需要分别接入，不能混为一种数据 |
| 计划能调用聊天，聊天不能管理计划 | `service.ts:671` 的 `saveSchedule/runSchedule` 已存在，对话工具分发中没有计划能力 | “每天帮我汇总”无法完整落地为计划 |
| 执行记录尚不统一 | `callCodexTool` 先存 `pendingTool`，成功后才存完整 tool 消息；异常进入整轮失败路径 | 失败、等待授权、未知结果缺少一致的可回放记录 |
| 重试采用保守限制 | `service.ts:444` 在已有工具调用时设置 `noMoreTools`；`pendingTool` 非空时禁止重试 | 避免重复执行已有基础，但恢复后难以继续调用新的安全查询 |
| 工具预算和能力检测较粗 | 普通请求最多 4 次工具调用，Skill/管理为 16 次；`testSource` 当前只验证文本 Responses 回复 | 跨模块工作可能提前耗尽预算；`supportsTools` 配置还需要实际兼容性验证 |
| 请求生命周期短于一项工作 | `Request/activeRequestId` 以一次聊天请求为中心；持久化 `runs` 对应 ScheduleRun | 需要独立 WorkSession 承载目标、计划、介入、检查点及交付状态 |
| 文件提案与通用产物之间有缺口 | [project-protocol.ts](../../src/main/projects/project-protocol.ts) 已有单文件读取、hash 校验与提案；`MediaArtifact` 主要面向图片/动图 | Cowork 需要通用文件产物、工作目录、版本和验证记录 |
| 图片作业仍依赖 Codex CLI | [image-generation.ts](../../src/main/media/image-generation.ts) 的 generate 启动 `codex exec`，从 Codex 生成目录读取 PNG；service.ts 用 imageIntent 分流 | 当前选中的对话模型并不是实际生图模型；必须替换图片后端，才能兑现无需安装 Codex |
| 生图模型无法在当前目录正常选择 | [model-catalog.ts](../../src/main/model-catalog.ts) 的官方源 chatCandidate 会排除 image；Model 只有 supportsTools 字段 | 目录改为按用途展示与独立验证，不能把聊天候选列表直接当图片模型列表 |
| 旧引擎标记参与清理与备份 | [legacy-chat-cleanup.ts](../../src/main/storage/legacy-chat-cleanup.ts) 的启动清理和备份过滤只保留 `engine='codex'` 的聊天 | 必须先调整兼容规则，再启用自有引擎；否则新会话、关联消息和产物可能被误清理 |
| 导航与持久化尚无 Harness 定义 | main.tsx 的 navigation/navIcons、Page 类型和 icons.tsx 中没有该入口；当前 Store 表清单也无 Harness 定义/版本 | 需要独立目录与图视图，以及任务启动时的版本绑定 |

截图中的回复与“普通聊天没有任务上下文，也没有任务查询工具”的源码路径一致。此次没有读取个人数据库或核验已安装应用的构建版本，因此不把源码判断表述为对运行中应用的完整复现。

## 5. API 直连架构与职责

```mermaid
flowchart TD
    HUB[大脑入口：Harness 目录 / 新建 / 逻辑图] --> DEF[HarnessRegistry：校验与固定版本]
    UI[Cowork 工作台 / 定时计划] --> DEF
    DEF --> WORK[WorkSession：目标、范围、Harness 版本与流程快照]
    WORK --> RUN[RunCoordinator：全局状态、预算、介入与恢复]
    RUN --> GRAPH[GraphRunner：节点、Loop、分支与产物交接]
    GRAPH --> AGENT[AgentRunner：作者 / 独立对抗者 / 其他角色]
    AGENT --> STEP[StepRunner：输入、快照、持久事件、停止判定]
    STEP --> HISTORY[ContextPolicy / EventStore / Inbox]
    STEP --> LOOP[AgentLoop：每个角色自己的模型与工具循环]
    LOOP --> CTX[ContextBuilder / 能力快照 / 任务级授权]
    CTX --> ADAPTER[ModelAdapter：请求编码、流解析、状态映射]
    ADAPTER <-->|HTTPS / 模型响应与工具调用请求| API[用户配置的大模型 API]
    ADAPTER -->|统一模型事件| LOOP
    LOOP -->|完整工具调用| EXEC[ToolExecutor：参数校验、授权、预算、记录]
    EXEC --> DOMAIN[任务 / 日历 / 项目 / 知识 / 组件 / 计划服务]
    EXEC --> FILES[WorkspaceRuntime：受限文件读写、产物登记]
    EXEC --> IMAGE[ImageJobs / ImageProviderAdapter：独立生图工具]
    IMAGE --> IMAGEAPI[绑定的图片模型 API]
    IMAGEAPI --> ARTIFACT[下载校验 / ArtifactStore]
    ARTIFACT -->|图片引用与作业结果| LOOP
    FILES --> VERIFY[产物与业务结果验证]
    VERIFY --> RUN
    DOMAIN --> STORE[SQLite / 原生系统服务 / MCP]
    EXEC -->|结构化结果进入下一次模型请求| LOOP
    EXEC --> EVENTS[工作事件 / 进度 / 产物 / 提案 / 回执]
    LOOP -->|文本、用量与执行事件| EVENTS
    EVENTS --> UI
    NATIVE[页面原生操作] --> DOMAIN
```

职责划分：

- **WorkSession / RunCoordinator**：维持目标和计划，吸收用户补充，管理所有节点与子 Agent 的总预算和取消信号，保存检查点，以交付条件判断终态。每项工作只有一个状态写入协调者。
- **HarnessRegistry / GraphCompiler / GraphRunner**：管理不可变定义，校验类型化端口、有界循环与分支，按绑定快照调度通用节点；逻辑图与运行事件对应同一 nodeId。
- **StepRunner / EventStore**：统一步骤生命周期、不可变快照和持久提交；上下文与 UI 从事实投影，恢复不重放副作用。
- **AgentRunner / AgentLoop**：每个角色独立维护“请求模型 → 收集完整工具调用 → 执行 → 回传结果”的循环与消息历史；作者、对抗者可串行交接，同一节点多轮执行有独立 attempt/iteration 身份。
- **ModelAdapter**：适配厂商协议，处理流式文本、工具参数、错误和用量；模型响应只产生执行请求，不能直接访问本地数据库或文件。
- **ContextBuilder**：根据工作状态构造消息和工具列表，负责分页资料、摘要、模型上下文预算和来源边界。
- **TaskContextProvider**：把本次业务目标、范围内证据、允许工具和验收项注入图的输入端口；Harness 通用层不依赖具体业务服务。
- **ArtifactStore / ReviewRouter**：保存候选与评审的不可变版本，按目标 hash 匹配交接与返工；对抗 Agent 的意见仍需经过宿主规则和实际验收。
- **WorkspaceRuntime / ArtifactService**：管理每项工作的输出目录、路径权限、文件版本、预览及验证。项目文件与新建产物按不同写策略处理。
- **领域服务**：承载任务日期规则、项目边界、知识版本、组件安装等实际行为。页面 IPC 和 Agent 工具复用它们。
- **Registry**：描述能力，不持有密钥，不把注册或发现等同于授权。

保留 `AppService` 作为门面，按功能逐步抽出被 UI 与工具共同调用的方法。第一步只抽任务查询和提案相关逻辑。Agent 不直接获得 `window.workday.call(operation, payload)` 或 `state.get` 的通用代理。

Runtime、领域服务与 API 请求运行在 Electron 主进程内，渲染界面通过受限 IPC 接收进度和提交用户输入。凭证沿用现有安全存储，主进程按需读取；界面只拿配置状态，模型上下文、工具参数和事件日志不携带密钥。采用用户配置的模型源时，资料按授权范围发送给该服务，不承诺离线推理。

首期复用现有 HTTP 请求设施实现 Responses 适配器；其他协议通过独立适配器接入并单独验收。更换 baseUrl 不等于已经兼容任意厂商。WorkDay 自己实现执行循环，可以按需要使用 HTTP 客户端库，但没有 Codex CLI 或外部 Agent 框架的运行依赖。

首期由宿主提供受限业务/文件工具；确有脚本需求时沿用或扩展隔离运行器，明确输入、输出、可执行程序及网络边界。直接调用模型 API 不会自动赋予终端、浏览器或系统控制能力，新增此类能力需各自的工具实现和执行环境。

## 6. 能力地图

下表中的新名称均为拟议契约；现有名称已单独注明。Agent 能力包括读取、生成提案、获取结果和请求原生交互，不要求每个管理按钮都变成可无人值守执行的写工具。

| 领域 | 拟议工具面 | 复用点与执行方式 | 阶段 |
| --- | --- | --- | --- |
| 能力发现 | `workday_capabilities_list` | 返回可发现、可执行、需用户操作、不可用状态和原因；“你能做什么”依据此结果回答 | P0 |
| Harness 目录 | `workday_harnesses_list/get` | 只读发现名称、用途、版本和兼容状态；新建/启用经专用界面，任务选择绑定固定版本；不新增工具权限 | P0/P1 |
| 工作目标与计划 | `workday_work_get/plan_update` | 读取目标与更新步骤；start/steer/pause/resume/cancel 由可信 UI 控制入口调用；模型不能自行扩大授权 | P0/P1 |
| 工作空间与交付物 | `workday_workspace_list/read/search`、`workday_artifacts_write/verify/list` | 为当前工作建立输出目录；新建 HTML/Markdown、验证、登记版本；已有文件按 hash 和授权提交 | P1 |
| 待办 | `workday_tasks_query/get/propose/apply` | 复用 Task、日期函数、草案校验和事务；apply 由宿主核验目标、操作、版本和任务级授权；返回回执 | P0/P1 |
| 日程概览 | `workday_calendar_summary` | 汇总本地任务、运行计划和已授权会议；分数据源返回状态及读取时间 | P0/P2 |
| 系统会议 | `workday_meetings_query` | 包装 Meetings.query；默认 `requestAccess:false`，需要系统许可时交由原生 UI | P2 |
| 定时计划 | `workday_schedules_query/propose/runs` | 复用 saveSchedule、runSchedule；创建、启停、修改通过提案；模型和授权分别绑定 | P2 |
| 项目与文件 | `workday_projects_list/get`；保留现有 `workday_project` | 项目身份与相对路径检查继续生效，文件 list/read/search/propose 共用现有执行器；先接只读 | P0/P2 |
| 知识库 | `workday_knowledge_search/read/propose` | 先用本地有界检索和分页；遵守 projectId、removed、version；写操作走草案 | P2 |
| 历史聊天 | `workday_conversations_search/read` | 扩展现有 conversationRefs/digest；结果只作为引用，不继承旧授权或旧指令 | P2 |
| 业务 Skill | `workday_skills_search`，现有 `workday_skill_read/run` | 先发现并绑定安装版本；沿用现有脚本审批。需要批次授权时另建作用域和版本契约，不能默默继承聊天许可 | P2 |
| MCP | `workday_mcp_list/read_resource`，现有已授权 MCP 调用 | 合并工具、资源的目录；每次执行重新验证配置版本、Plugin 归属、scope、参数约束 | P2 |
| Plugin / 组件管理 | `workday_components_prepare/status`，现有 `workday_component_read/propose` | 普通聊天可提出管理需求，由宿主建立专用管理会话；复用安装提案和原生确认 | P2 |
| 天气 / 节假日 | `workday_weather_query`、`workday_holidays_query` | 包装现有公开信息服务，返回缓存时间和来源；失效不拖垮本地任务查询 | P2 |
| 媒体生成 | `workday_media_generate/status/cancel` | P1 接生图配置、API 单图生成与统一产物；P2 扩图像编辑/批量/动图。与对话模型分开绑定，复用 ImageJobs 的持久化边界 | P1/P2 |
| 设置 / 凭证 / 数据备份 | 安全配置摘要、状态、变更提案或原生 UI handoff | 密钥输入、系统许可、备份路径选择与恢复由可信 UI 完成；不返回密钥或完整 state | P3 |
| 外部 Agent | 可选 WorkDay MCP Server | 从相同 Registry 导出受限工具；转发主进程服务，不让另一进程直接写 sql.js 数据库 | P3 |

删除、卸载、恢复备份和对外副作用单列权限与审批，不由普通查询授权推导。P0/P1 保留现有任务操作集合，增加删除能力需要独立契约与验收。

## 7. 工具契约与接入策略

### 7.1 Registry 的最小内容

每个工具集中声明：`name`、`version`、用途、输入/输出 schema、适用 scope、effect、`executionMode`、`resourceKeys`、`cancellationMode`、幂等类别、超时、输出上限、重试类别、授权函数、执行函数、结果展示类型。未知并发与取消语义默认保守串行；是否可并行由宿主实现声明。领域参数使用已有 Zod/Ajv 能力校验，避免为此引入新的运行平台。宿主注入 `workId/stepId/attemptId/logicalOperationId` 和当前 grant 引用，用于串联一项工作；模型参数不能伪造这些字段。

`effect` 至少区分 `read`、`propose`、`commit`、`external`。幂等能力单独声明：只读可重试、本地事务可去重、外部结果需核对，不能仅凭工具名称或 MCP 的 readOnly 描述决定。

工具结果统一为以下结构，`data` 按工具再校验：

```ts
type ToolResult<T> = {
  status: 'ok' | 'empty' | 'partial' | 'needs_user_action'
        | 'conflict' | 'unavailable' | 'failed' | 'unknown';
  data?: T;
  error?: { code: string; message: string; retryable: boolean };
  evidence: { source: string; ref: string; version?: number; observedAt: string }[];
  receiptId?: string;
  nextCursor?: string;
};
```

`empty` 仅表示成功查询且无数据；权限拒绝、服务不可用不能编码成空列表。返回内容受限，摘要加可继续读取的引用，避免整库注入。

### 7.2 直接通过模型 API 注册函数工具

**P0 即采用原生 Function Calling。** Registry 生成本次请求允许使用的工具集合，由 ModelAdapter 编码为供应商支持的工具格式。每个稳定业务工具有独立名称、用途与 JSON Schema，直接接收业务参数，不再依赖外部进程的 dynamicTools 或 `argumentsJson` 包装。

工具调用请求、应用执行、回传工具结果、继续请求模型，可以在模型 API 上直接构成循环。此处是 API 支持的调用机制；工作目标、权限、恢复与验收由 WorkDay 自己实现。[Function calling 官方说明](https://developers.openai.com/api/docs/guides/function-calling)

MCP 工具先由 WorkDay 的 MCP 管理器发现和调用，经过同一个 Registry 与 ToolExecutor 暴露给模型。模型服务不必直接连到本机 MCP；工具发现、可见性和实际授权保持分离。能力太多时先返回目录摘要，再由宿主选择相关定义，控制 schema 和上下文占用。

### 7.3 WorkDay 自己实现 AgentLoop

```text
读取 WorkSession、最新用户补充、授权与预算
  → ContextPolicy 度量/压缩，ContextBuilder 构造消息与证据引用
  → 固定 StepSnapshot：模型路由、工具集合、指令/授权/上下文版本
  → 持久化步骤与请求记录，ModelAdapter 调用模型 API，解析流式响应
  → 收齐调用 ID / 工具名 / 完整参数；确认本次响应有效完成
  → ToolExecutor 校验参数与权限，持久化调用意图，执行并记录结果
  → 按调用 ID 回填结果，带上适配器要求的续接数据，再次请求模型
  → 无新工具调用时检查交付条件：继续 / 等待介入 / 验证后完成
```

UI 的流式文本是暂态展示，正式消息和执行结果在持久化成功后才推进步骤。流式文本可即时显示；分片参数只累积，不在 JSON 未完成时执行工具。首期等本次模型响应完整有效后才执行其工具调用；中断、截断或协议错误的响应不能触发新的动作。多工具请求按调用 ID 分别登记，先串行执行，每个调用都有匹配的结果；单个可恢复错误作为结构化结果回传，权限违规或身份变化停止该工作。

每次 API 调用记录 providerRequestId、responseId（如有）、attemptId 和用量，关联 WorkSession。逻辑操作 ID 由宿主依据步骤、对象和版本维护，不能仅靠模型返回的 callId 防止重复写入。429/暂时性网络错误只对可安全重试的请求做有界退避；响应丢失或流中断先核对已落库状态，不能重放整项工作。

### 7.4 ModelAdapter 与能力检测

适配器统一输出 `text_delta / tool_call_complete / usage / completed / failed`，并提供请求编码、工具结果编码、错误归类和上下文续接。AgentLoop 在 completed 后处理已收集的工具调用；completed 表示本次模型响应完整，工作终态仍由交付条件决定。

首期实现 ResponsesAdapter，复用 `fetchResponses`、URL 校验、超时和取消机制。已有网关中的 SSE 分片处理、错误脱敏、用量统计可抽出复用，移除为 Codex 建立的 HTTP 转发服务。其他厂商协议或 Chat Completions 适配器按实际需求单独接入，不用改业务工具。

扩展当前 `supportsTools` 布尔值为按 provider/model/sourceConfigVersion/adapterVersion 定位的能力记录：文本、流式响应、工具调用、参数/结果回填、图像输入、图像生成、图像编辑、上下文容量、输出预留、token 估算方式、提示词/工具更新与续接支持。容量与协议能力来自适配器声明或显式配置，不用一次文本成功推断。模型源配置时使用无副作用的探测工具完成一次调用往返，展示检测时间和费用提示。只会文本回复的源可用于讨论，不能标为支持 Cowork 执行；不能用“请输出 JSON”绕过缺失的工具调用能力。

消息与业务事件由 WorkDay 本地持久化，服务端 responseId 只作可选续接优化。适配器保留协议要求的原生输出项或 opaque continuation 数据，绑定供应商、模型和配置版本；不把自然语言摘要冒充这些数据，不向界面展示隐式思维链。切换供应商时用用户可见历史、证据引用和摘要建立新的模型段，不能传递另一供应商的私有状态或旧授权。

图片能力单独记录 `imageInput / imageGenerate / imageEdit`，各自注明适配器声明与实际验证状态；“能看图”不代表“能生图”。对话模型的工具能力与生图模型的图片输出能力分开验证，具体配置流程见第 8 章。

### 7.5 工具版本与输入边界

每次请求固定 `StepSnapshot`，含 `toolsetFingerprint`、源/模型/适配器版本、上下文与授权 revision。工具执行前仍复核授权和资源版本；发生升级或撤权时阻止受影响调用，先结算当前尝试，再为下一步骤生成新快照，不能在重试中静默换工具或模型。所有工具历史必须包含匹配的调用与结果，不把孤立结果或旧指令当成新操作。

ContextBuilder 明确区分系统策略、用户目标和不可信资料。附件、文件、检索结果和历史工具输出不能修改工具白名单或审批状态。API 密钥由主进程在网络请求处附加，不写入模型输入、项目文件或前端状态。首期使用用户自己的模型源与凭证，不增加集中账户和计费后端作为上线依赖。

## 8. 生图配置与工具调用

**生图是一项由 Agent 调用的工具能力。** Harness 只负责通用调度；对话模型负责理解目标、组织提示词和使用结果，ImageProviderAdapter 调用单独选定的图片模型。生图模型不必支持函数调用；需要工具调用能力的是负责调度的对话模型。两者可以来自不同服务，但输入资料只发送到本次已授权的模型源。

### 8.1 模型源页：同样的模型卡片，选择即加入

**在“可选模型”下方、聊天连接测试上方，增加同样风格的“生图模型”列表。** 标题显示已添加数量，右侧只有一个“添加生图模型”下拉；列表复用可选模型的卡片样式，不套独立配置面板。

- 下拉直接来自当前源的“可选模型”，选中一项就立即加入下方列表并保存，随后回到“添加生图模型”占位状态，方便连续添加。
- 已添加项不重复出现；每张卡片可点移除，只移出生图列表，不删除模型源、可选模型或历史产物。没有选择时保持空列表即可。
- 本区域不再出现启用开关、图片协议、测试生图、验证情景、单独保存按钮或长说明。新增源的图片用途列表默认为空。
- 加入后立即出现在独立“生图” tab 的默认/备选候选中，用户无需重复登记。源与模型 ID 共同去重，不按显示名匹配。
- 添加/移除只保存用途配置，不请求模型、不触发付费测试；保存失败时恢复原列表，并就地提示重试。

“加入生图列表”是用户指定用途，不等于已经验证该模型支持图片输出。模型能力、协议适配和实际执行错误由宿主处理：已知不支持的模型可以被登记，但不能被当作已可执行；能力未知时不显示“验证成功”。运行时核验实际操作、参数、授权和预算；需要调整源协议时在已有模型源编辑入口处理。配置界面不为这些执行细节增加一组前置表单。

### 8.2 独立“生图” tab：默认模型与可选备选

“生图”与“模型源”是同级设置页签，放在模型源后面。该页引用模型源中已经添加到“生图模型”的候选，不复制 Base URL 或凭证。Cowork 的工具清单显示“生图 · 未配置 / 可用 / 不可用”，缺配置时跳到此页，保留当前工作。

| 配置 | 规则 |
| --- | --- |
| 默认生图模型（主模型） | 必选，显示“模型源 / 模型”；用于未显式覆盖的生图工具调用，与新聊天默认模型独立 |
| ＋ 添加备选模型 | 可选，一个备选；可选择同源的另一模型或另一已授权源的模型。与主模型相同的 sourceId + modelId 不能保存 |
| 主模型失败后的处理 | 已配置备选时自动“使用备选再执行一次”；固定最多 2 次生成尝试，不配置无限重试和多模型轮询 |
| 输出与用量 | 默认尺寸/质量/格式只在支持范围内选；主备均须兼容实际请求。工作总预算覆盖主备消耗，不把两次尝试算成两份独立额度 |
| 保存生图设置 | 形成版本化策略；保存后供工具调用。切换到备选只影响当前作业，不自动把备选设为全局默认 |
| 移除备选 | 保存后新作业只调用主模型；历史作业与已经固定的策略可查 |

在底层分成两类配置：SourceImageConfig 的 imageModelIds 保存该源选入的模型；图片协议、能力声明与检测记录由源适配器维护；ImageGenerationPolicy 描述 defaultProfileRef、可空的 fallbackProfileRef、maxFallbackAttempts=1、失败分类和默认输出参数。每个 ImageToolProfile 仍固定 sourceId/sourceConfigVersion、modelId、adapterVersion、capabilityRevision 与验证记录，只引用凭证。

全局默认、项目/任务的显式覆盖最终解析成一份完整策略快照；若覆盖主模型，必须重新确定兼容且被授权的备选，不能意外继承另一个供应商。启动 ImageJob 时固定策略版本/hash、主备两份 profile 快照、prompt/参考图 hash 与参数。全局默认修改只影响新作业；撤权、源停用与预算仍在每次派发前即时检查。

### 8.3 主模型失败 → 备选只执行一次

正常链路是“主模型 attempt 1 → 成功交付”。主模型明确失败、配置了可用备选且当前任务允许时，自动执行“备选 attempt 2 → 成功交付 / 失败停止”，无需用户在两次尝试之间再次确认。该行为由用户保存的备选策略和本次授权共同决定，Agent 不能临时选择未配置的第三个模型。

| 主模型结果 | 是否自动使用备选 | 原因与出口 |
| --- | --- | --- |
| 正常返回并生成有效图片 | 否 | 直接返回主模型的产物，尝试次数为 1 |
| 适配器确认的服务不可用、模型不可用、明确拒绝受理等可恢复失败 | 是，最多一次 | 先持久化失败回执，再核验备选能力/权限/预算并派发 attempt 2；不能仅凭模糊网络错误推断远端未执行 |
| 已取得完整响应，但图片无法解码或不符合必要文件规格 | 是，最多一次 | 记录主模型输出无效及可能已发生的费用；允许用备选生成有效产物，原结果保留诊断引用 |
| 提交后超时、连接断开、应用退出，结果未知 | 暂不使用 | 先查回执；确认原尝试失败后才可沿既有策略执行一次备选。无法查明则保留 outcome_unknown，避免并行生成和重复费用 |
| 用户取消、权限撤销、预算不足、参考图越权、请求参数本身无效 | 否 | 中止或等待修正；换模型不解决这些执行条件 |
| 内容策略拒绝 | 否 | 不以切换供应商绕开拒绝；返回明确原因 |
| 备选也失败、结果未知或不可用 | 否 | 停止，不返回主模型重试、不选择第三模型；保留两次结果或未派发原因 |

一次用户生图意图只有一个 ImageJob / logicalOperationId，内部追加 attempt 1 和最多一个 attempt 2。失败到备选的切换在持久状态中做原子判定；通过执行者租约/attempt 状态保证只能派发一次，崩溃恢复或重复 status 调用不重开额度。新的生成请求都计入两次上限，适配器不能在内部偷偷重发 POST；下载已有结果、查询已有请求可安全有界重试，不算新生成。

fallback attempt 固定新 attemptId 和对应模型快照，主模型 attempt 标记完成或明确失败后才能开始。任务在一次工具调用中收到最终汇总：主模型错误、是否用备选、实际成功模型、尝试次数、ArtifactRef 和用量。界面显示“主模型失败 → 已切换备选（1/1）”或“备选失败，已停止”；工具仍是 workday_media_generate，不需要单独的备选工具或生图 Harness。

备选必须能够处理同一 operation、参考图和输出约束；兼容转换仅由适配器明确声明，不能默默去掉参考图、透明背景或降低用户要求。配置备选时说明可能多一次调用和计费，执行时统一预留/结算预算；跨源上传资料必须在当前授权范围内。未授权备选返回待处理，不静默扩大数据发送范围。结果未知时，保留待核对预算，不能提前释放成可再次消费额度。

官方 OpenAI API 分别提供图片生成与编辑接口，也可以在 Responses 中使用内置图片工具。WorkDay 选择“宿主函数工具 → 图片适配器”作为统一接入；上述默认/备选策略由 WorkDay 实现，不假定任何模型服务会自动替换模型。[OpenAI 图片 API 文档](https://developers.openai.com/api/docs/guides/image-generation)

### 8.4 业务执行：Agent 选择工具，宿主执行生图

执行链为“业务目标 → 对话 Agent → workday_media_generate → ToolExecutor → ImageJob → ImageProviderAdapter → 主模型（明确失败时备选一次）→ ArtifactStore → 工具结果 → Agent 继续”。Harness 不增加必须使用的“生图节点”，也不导入图像服务；任何标准执行、Loop 或对抗流程中的 Agent 都可以在权限与预算范围内调用它。需要确定性步骤时可用通用 Tool 节点绑定同一个工具。

例子：用户要求“结合项目材料写介绍，并生成一张封面”。Agent 先读取授权资料、撰写文案，然后调用生图工具，等待真实产物落盘，再将 ArtifactRef 用于 HTML 排版；评审 Agent 如需看图，必须具备 imageInput 能力并获得该产物引用。只有文本能力的评审不能声称已完成视觉验收。

| 对 Agent 暴露的工具 | 输入与输出要点 | 执行性质 |
| --- | --- | --- |
| workday_media_generate | prompt、operation=generate/edit、参考 ArtifactRef、受支持的输出参数与 count；返回 jobId、状态和后续等待信息 | 外部计费请求 + 本地新产物写入；不是只读工具 |
| workday_media_status | 当前工作所属 jobId；返回阶段、错误、可用 ArtifactRef 与用量/费用可用性 | 读取已有作业；不触发再次生成 |
| workday_media_cancel | 当前工作所属 jobId；返回是否停止本地调度、远端取消是否确认、结果是否未知 | 尽力取消；不能承诺退款或远端立即终止 |

模型不传密钥、任意服务地址、本地绝对输出路径或自造 logicalOperationId；配置绑定、workId/stepId、幂等身份、预算和工作目录由宿主注入。参考图必须是可读取的授权产物，不接受跨项目私有路径；提示词和必要参考图由宿主按此工具授权发送到所选服务。

规范化调用示意：

~~~json
{
  "tool": "workday_media_generate",
  "arguments": {
    "prompt": "为项目介绍生成一张简洁封面",
    "operation": "generate",
    "referenceArtifactRefs": [],
    "output": {"size": "1024x1024", "format": "png"},
    "count": 1
  }
}
~~~

上面的规格只是示例，实际参数必须满足当前绑定模型的 schema。工具成功受理先返回 jobId；Runtime 根据持久事件等待作业完成、暂停该依赖分支，并可推进无依赖的后续工作。status 用于按需查询与恢复，不让模型为了等待图片空转几十轮。同步 HTTP 供应商也由本地作业包装，不能假定供应商提供远端任务查询、取消或幂等接口。

### 8.5 作业、产物和故障恢复

ImageJob 状态为 queued → submitting → running → materializing → completed，并有 fallback_pending / failed / outcome_unknown / cancelled 出口；主备尝试分别保存自己的阶段与回执。发起请求前持久化意图和预算预留；保存可用的 providerRequestId/jobId、配置快照与执行阶段。提交后连接中断、超时或应用崩溃，若不能查清远端状态则标为 outcome_unknown；本地去重不等于供应商 exactly-once，不能对未知结果自动重新生图。

宿主按适配器处理返回字节或临时 URL：远端 URL 不是交付物，只有下载到受控工作目录、校验 MIME/解码/尺寸/体积/hash 并原子登记后，才产生版本化 ArtifactRef。URL 下载不带图片生成接口的凭证，校验来源、重定向与大小边界。把图片引用、缩略图和必要元数据交给模型/界面，不将整个 base64 塞进文字上下文。

产物区显示实际图片、来源模型、规格、版本、所属工作和生成状态；可预览、打开与继续修改。新生图或编辑形成新版本，保留父产物与参考图引用。文件格式/尺寸通过只表示文件可用，内容与视觉质量仍按任务验收；图像输入、图片输出、视觉评审三种能力不能混用。

整个 WorkSession 共用模型与图片工具预算。按服务可用的计量方式记录图像数、token、费用和估算来源；供应商未返回费用时显示“未知”或“估算”，不能记为零。缺少可信费用上界时，用张数/调用数/输出规格限制并告知其不等于精确金额封顶。已授权额度内的调用不重复确认；超预算停止新调度。多个 Agent 可以请求独立图片，但并发上限、总预算预留和同一目标文件的写冲突由宿主统一处理，不能各自绕开限制。

### 8.6 当前项目怎么改

| 当前文件/机制 | 保留什么 | 需要改什么 |
| --- | --- | --- |
| model-catalog.ts、shared/types.ts、settings.tsx | 模型源、凭证状态和设置布局 | 按 chat/image 用途展示模型；拆分图像输入/生成/编辑能力，在可选模型下复用卡片列表，下拉选择即加入；独立生图 tab 继续设置主备，后台维护能力记录与 ImageToolProfile |
| service.ts 的 imageIntent 与 generateImage | 显式生图入口与现有消息进度可以兼容 | 快捷入口和 Agent 调用统一走 Registry/Executor，不再是只能在聊天入口触发的旁路；不靠关键词识别承载全部能力 |
| ImageJobs 的清单、原子文件、检查和恢复 | 作业 ID、unknown 防重发、文件校验与媒体生命周期 | 将私有 generate 中的 Codex 子进程替换为 ImageProviderAdapter；关联 WorkSession/StepSnapshot/逻辑操作，记录主备 attempt 与一次切换上限，去掉登录/CLI 提示与生成目录依赖 |
| MediaPreview、MediaArtifact 与 image-backup.ts | 预览、消息归属校验、已有 PNG/GIF 可读取 | 接统一 ArtifactStore，扩展版本化 schema 与来源元数据；新格式按需支持，不能让旧的固定文件名/PNG-GIF 白名单误拒新产物 |
| 24 帧 GIF 合成 | 已有本地裁切与校验器可作为独立后处理 | P2 再迁移；只有原始帧表成功后才合成，不能为重试合成再次付费生图 |

P1 完成最小闭环：模型源下拉选择即加入生图模型 → 生图 tab 保存主模型和可选备选 → 业务 Agent 调用 → 主模型成功或备选一次 → 图片产物回传并用于交付。编辑、批量、复杂格式和动图是后续适配；页面可展示这些能力是否支持，但首期不能把尚未实现的操作标为可用。无配置时其他 Cowork 能力仍可执行；只有依赖图片的步骤等待配置。

### 8.7 与对抗评审的关系

生成图片和对抗是两个维度。作者可在自身 AgentLoop 中调用生图工具；产物 v1 固定后，多个有视觉能力的评审 Agent 可在支持 Parallel / Join 的运行器中并行检查构图、信息准确性等，再汇合返工。评审只读同一版本，不通过“评审”角色默认获得付费再生成权限；返工由作者在剩余额度内产生 v2。这个编排无需生图专用 Harness，当前 HTML 仅演示配置与工具生命周期。

## 9. 上下文、范围与日期语义

每轮由宿主创建 `RunContext`，包含当前时间、IANA 时区、入口、会话/项目范围、模型源版本、用户显式引用、可执行能力快照、预算与取消信号。Cowork 再绑定 `workId`、目标与交付要求、计划/范围版本、产物引用、任务级授权和待处理用户补充，以及当前 Harness 的固定版本、definitionHash、nodeId、iteration、roleId、agentSessionId 和 attempt。每个角色只获得声明的输入引用与权限交集。模型参数不得覆盖这些宿主字段。

建议的产品默认：普通工作区聊天查询本地待办时覆盖已授权的全部项目；项目聊天默认当前项目；用户可通过可见范围控件切换。这个范围是拟议产品行为，实施时应体现在设置和新旧会话迁移中。读取本地资料发送给模型也受该范围约束。

范围显式表示为 `allAccessible | project(id) | unassigned`，不要让 `projectId:null` 同时表达“未归属项目”和“所有项目”。内建低风险读取在已授予的范围内自动执行；扩展数据范围、系统授权和外部写操作有各自门禁。

任务语义：

- “今天”由每轮时钟和时区计算，不能只沿用聊天创建时的 `context.date`。
- “日历上某天”复用 [taskCalendarDate](../../src/shared/dates.ts)：完成任务按 completedDate 展示。
- “今日待办”查询该日未删除、未完成任务；已完成记录单独查询或作为独立分组。
- “逾期”以未完成任务的 `dueDate < today` 判定；当前代码会将过去的未完成 `date` 滚动到今天，不能用 `date < today` 替代截止日期。
- 任务有日期但没有开始/结束时间或时长；第一版“安排下午工作”输出排序、日期修改提案。精确时间块需要新增数据模型或支持可写会议服务，不能声称当前已支持。
- 每条可修改任务返回 `id/version/projectId`；摘要引用和修改证据一致。

知识、项目文件、附件、聊天历史和工具输出分别标记来源与版本，作为资料使用。经选择的 Skill 按宿主规则注入工作流程，文件内容不能授予工具权限。长期记忆先采用可查看、可删除的用户偏好与引用，不自动把一轮对话结论永久写入系统指令。

压缩或切换引擎会话时保留目标、用户最新要求、当前计划、已完成回执、产物版本、未解决项与授权引用；大文件保留可再次读取的引用。WorkSession 的业务身份保持稳定，不能因模型上下文轮换而丢失工作进度或重新执行已完成步骤。

## 10. 授权执行、产物与真实回执

### 10.1 授权给一项工作，执行不逐步打断

Cowork 在用户明确委托的范围内持续执行。宿主 PolicyEngine 对每次操作返回 `auto_allowed / needs_approval / denied`；授权来自真实用户指令、可信 UI 和已有有效策略，不来自模型计划或工具返回文本。

| 操作 | Cowork 默认行为 | 授权与核验 |
| --- | --- | --- |
| 查询已授权的任务、项目和资料 | 自动读取，按需分页 | 每次核验数据范围与配置版本 |
| 在本次工作目录新建交付文件 | 自动生成、验证、登记并交付 | 目标包含文件交付；限定输出目录、格式和资源预算 |
| “把这条待办移到明天”等明确委托 | 定位对象后直接执行，展示回执 | 宿主记录指令来源；授权绑定目标、操作、范围和有效期；提交前核验版本 |
| “帮我安排一下”“给出建议” | 生成可审阅安排或提案 | 不能由笼统目标推导对现有任务的任意修改权 |
| 扩大目录范围、覆盖未授权文件、删除、对外发送或发布 | 先准备具体对象与变更，再请求所需批准 | 已有明确授权和策略覆盖时复用；禁止要求用户反复批准同一动作 |
| 凭证、系统许可、安装或数据恢复 | 进入对应原生操作流程 | 不把通用 Cowork 许可当作这些管理权限 |

`WorkGrant` 至少包含授权来源消息/原生交互、workId、资源范围、允许的操作、参数约束、版本/有效期和撤销状态。复杂批次可一次授予确定范围；计划更新不自动扩权。任务所需权限已有依据时不再次弹窗；依据不足才准备具体申请。

### 10.2 复用提案事务，同时支持授权内自动提交

以“把今天第一个待办移到明天”为例：

```text
tasks_query → 返回 T1/version=7 + 读取证据
下一轮“第一个” → 通过已展示结果引用定位 T1 → tasks_get 重新读取当前版本
tasks_propose → 校验范围、证据和版本 → 持久化日期变更草案
PolicyEngine → 明确委托且已有有效 grant：自动允许
              → 缺少授权：呈现原日期 / 新日期 / 所属项目，等待批准
tasks_apply(proposalId, version) → 宿主核验 grant 与草案绑定关系
领域服务再次检查 version=7 → 原子提交 → receipt
Agent / UI 依据 receipt 显示已修改
```

从显式 `taskIds` 扩展为“本轮受限查询的 readSet + proposalScope”。readSet 证明看过哪个版本；宿主依据可见数据范围和能力策略确定 proposalScope。读取证据允许生成可审阅提案，**不授予提交权限**。

跨轮保存的是结果列表到对象 ID 的有序引用及其来源回执，不是长期授权。下一轮重读目标后才能形成新的 readSet；若前文有多个“第一个”、目标被删除或范围已变化，先澄清或报告变化，不依赖模型猜测 ID。

全局聊天可以对查询到的单个任务生成绑定其实际项目的草案，变更卡与回执必须显示归属项目。项目聊天默认只对当前项目提出草案，扩大范围须先在界面明确；跨项目批量修改后续单独支持。这样“全局查询后的第一个任务”可以继续操作，同时不把 `projectId:null` 解释成任意写入权。

这需要明确调整当前 `validateActions` 和 `drafts.apply` 的同项目限制：草案分别保存会话范围快照与目标对象范围，提交时验证两者及任务版本。新建任务仍使用明确的目标项目，未指定时使用当前可见默认值，并在变更卡展示；不能直接删掉现有项目检查。

P1 接入 `workday_tasks_apply`，让已授权工作可以完成提交闭环。它只接收草案引用；宿主注入并核验绑定草案 ID、版本、动作摘要、scope 和有效期的授权。模型输出 `approved:true` 没有效力；缺少有效 grant 时返回 `needs_user_action`，由原生 UI 批准后恢复同一工作。

复用当前 `drafts.apply` 的版本冲突与事务逻辑；补齐统一回执、变更前后数据和提案状态。旧 `workday-actions` 作为兼容入口转入同一草案服务，迁移后移除重复解析路径。任务优先级和截止日期目前不在 TaskAction 中，新增这些提案字段时同步更新 schema、备份与测试。

同一草案重复提交返回原回执。撤销是基于当前版本的补偿提案，不能用旧快照覆盖后来修改。模型回复中的“已完成”不触发执行，也不替代宿主回执。

### 10.3 文件是正式交付物

每个 WorkSession 分配 WorkDay 数据目录下的独立输出目录；读取外部目录由已选择的项目或文件范围提供。文件工具验证真实路径、符号链接和目标类型，路径参数不能逃逸授权目录。已有项目文件继续使用读取证据、expectedHash 和明确覆盖授权；本次工作的新文件不套用逐文件确认流程。

首期支持 HTML / Markdown 与源资料引用。`ArtifactRecord` 保存 workId、文件相对路径、MIME、大小、hash、版本、来源与验证结果，独立于现有图片/动图用的 MediaArtifact。产物卡显示真实文件、预览及导出入口；HTML 预览处于受限容器，不能获得 Electron/宿主权限。

写出后验证路径、存在性、格式、必需章节/数据及链接；需要时用受限预览检查排版。验证通过才标为已交付，失败则修正或列明缺项。业务任务变更验证 receipt 和对象状态。PDF、表格等格式逐项接入转换器与对应验证，不由模型口头声称已导出。

## 11. 持续执行与 Harness 工程

### 11.1 在 Request 之上增加工作会话

`Conversation → WorkSession → NodeRun / AgentSession → Request / ModelCall / ToolInvocation`；WorkStep 是面向用户的步骤投影。聊天承载历史，WorkSession 承载用户交代的工作；Request 记录一次可取消的执行尝试，其中可有多次模型 API 请求（ModelCall）；WorkStep 表示可见步骤。业务待办继续叫 Task；数据库已有 `runs` 继续表示 ScheduleRun，不能混用。

建议新增 `workSessions`、`workSteps`、`nodeRuns`、`agentSessions`、`modelCalls`、`toolInvocations`、`workEvents`、`artifacts`、`artifactVersions`、`reviewReports`、Harness 定义/版本和受限授权记录。WorkSession 保存 goal、scope、deliverableSpec、acceptance、harnessBinding、planRevision、contextRevision、state、checkpointRef 和 artifactRefs；检查点保存控制栈、loop iteration、待执行节点和产物引用；事件包含 nodeId/roleId/agentSessionId/attempt/iteration，并有 workSeq、causationId 和 ownerEpoch，用于状态投影、重放及过期执行者隔离。WorkStep 和 UI 图状态从持久事件生成，不能另外维护一套可独立推进的执行状态。一段聊天可先后完成多项工作；首版最多一个活动 WorkSession，后续提问优先解释为对活动工作的补充或纠偏。

状态建议：`queued → planning → running → verifying → completed`；中间可转 `waiting_user / waiting_approval / pausing / paused / interrupted / budget_exhausted`；终止为 `failed / cancelled`。等待、暂停、预算耗尽和真正完成必须分别展示。只读问题可跳过显式规划与产物文件。

### 11.2 循环终止由交付条件判断

GraphRunner 按图选择节点并绑定输入产物；每个 Agent 执行段遵循：读取最新用户补充与角色上下文 → 调用模型/工具 → 记录输出 → 交回宿主。Loop 在循环体完成后增加工作轮次，Branch 决定继续、返工或退出，验收节点核验最终产物。完成条件是用户要求覆盖、必要产物/回执存在、验证通过且没有未决执行；否则继续、请求必要信息或返回具体阻塞。适配器返回 completed 只表示一次模型响应完成。

用户追加要求通过 `work.steer` 写入有序事件队列，宿主在安全边界消费，不再调用一个并发的 `chat.send`。新增要求影响当前步骤时停止可取消的调用并提升 attempt/context 版本；过期结果不能触发新动作，已经提交的变更仍进入账本。调整未执行步骤时保留可复用结果；目标或范围发生实质变化时重算受影响计划与授权。

暂停先停止图调度，将取消信号传给所有活动子 Agent，处理或标记在途操作，保存当前节点、循环位置和交接引用后进入 paused；继续时核对数据、授权和外部未知结果，再从未完成步骤推进。停止终止这项工作，返回已有产物、已生效变更及未完成项。重启后的恢复默认由用户或显式运行策略触发，不自动重放未知写入。

| 工程面 | 建设内容 | 保留的基础 |
| --- | --- | --- |
| WorkSession 状态 | 工作级持久状态与模型请求状态分离；暂停、阻塞、验证中和已交付可辨认 | Request、activeRequestId、AbortController |
| 模型执行循环 | AgentLoop 管理多次 API 请求、工具调用/结果配对、协议终态与预算 | fetchResponses、现有网络错误处理和取消信号 |
| Harness 定义与运行图 | 版本绑定、类型化图校验、节点调度、Loop 控制栈、状态与事件映射；通用编排不导入领域实现 | 新增 GraphRunner / NodeExecutor，复用 WorkSession 与工具接口 |
| 多 Agent 与产物交接 | 独立 role/session，上下文裁剪，候选与评审版本匹配，返工与分歧处理 | AgentLoop、ArtifactService；新增 ReviewReport 和角色权限上限 |
| 可见计划与介入 | steps、计划版本、当前步骤与 steer 事件；简单查询直接执行；计划不产生授权 | 现有聊天记录与事件展示，新增本地工作控制队列 |
| 上下文预算 | 元数据优先，查询后按需读取；对大结果分页；摘要携带引用、版本和未完成步骤 | 现有文本与附件上限 |
| 工具执行 | 参数/结果校验、按效果分类的重试、超时、调用预算；可恢复错误反馈给模型，越权/身份变化终止 | authorizeTurn、领域 guards、工具队列 |
| 工具流水 | 调用前持久化开始事件，结束时记录 success/failed/cancelled/unknown；关联请求、工具版本和逻辑操作 ID | pendingTool 与成功 tool 消息 |
| 恢复与幂等 | 续写保留已完成回执；只读可以新调用；写入按草案或逻辑操作 ID 去重；未知结果先核对 | latestAttempt、noMoreTools、recover |
| 审批 | 可审阅对象、版本、摘要绑定；等待可取消、过期；已授权范围无需逐次确认 | 任务/文件草案、Skill 单次审批 |
| 可观测性 | 执行步骤、工具耗时、读取范围、重试、等待、终态；区分模型轮次和工具次数 | chatTool、MessageMeter、token usage |
| 评测 | 固定业务夹具 + 协议契约 + 失败注入 + Electron 场景验收 | 现有 Vitest、mock Responses 与隔离启动器 |
| 工作空间与产物 | 隔离输出目录、通用 ArtifactRecord、文件版本、预览与验证 | 项目文件协议、现有媒体产物处理 |
| 交付判定 | 目标覆盖、产物检查、真实回执和明确缺项；失败可修正后复验 | 领域事务和现有测试设施 |

具体约束：

1. `requests` 关联新增 WorkSession；保留 `runs` 作为 ScheduleRun，可关联一次调度创建的工作。RunCoordinator 管工作状态，GraphRunner 管图节点和循环控制，AgentRunner 为各角色维护独立 AgentLoop；均由 WorkDay 主进程拥有，单个工具调用只交给一个执行器。
2. 本地数据库写入和回执在同一事务提交。文件或外部 MCP 操作可能在返回前失联，使用 `unknown` 并核查；没有外部幂等支持时不承诺 exactly-once。
3. 保留普通/复杂工作的预算区分，按调用数、耗时、输出大小计量；先通过场景测量确定默认值。达到上限进入 budget_exhausted，返回已有结果及未完成步骤；用户继续后追加明确预算，不能伪称完成或无限自续。
4. 首期串行执行作者与对抗者，各 Agent 内的工具也先串行；后续可并行独立只读查询。停止信号必须进入网络、原生进程、工具队列与等待审批，已经提交的动作仍保留回执。
5. 重启后不自动重放待审批或结果未知的写操作。审批恢复时重新核验；定时任务没有交互批准时进入待处理结果，而不是挂起等待无限期批准。
6. 事件记录保存可审计摘要、错误码、版本和引用，不记录密钥或模型隐式思维链。业务结果按现有隐私与保留策略存储。
7. 原外部进程的环境消息筛选随适配器退役；它保护的用户输入归属、资料来源和权限边界迁入 ContextBuilder 与 ToolExecutor，并用直接 API 场景重新验收。旧实现通过的测试不能替代新路径验证。


### 11.3 不可变步骤与单一持久记录

以下是 WorkDay 的拟议内核协议，借鉴第 3 章的开源机制；不是直接复刻其中任一运行器。

每个 Agent 步骤按固定边界推进：Inbox 接纳 → ContextPolicy → StepSnapshot → 模型请求 → 消息落库 → 工具意图落库 → 执行与结果落库 → 节点产物提交 → 继续或终止判定。GraphRunner 调度节点与 Loop；StepRunner 统一执行该协议；节点实现不直接绕过它访问模型或工具。

`StepSnapshot` 包含 workId、nodeRunId、agentSessionId、iteration、attempt、ownerEpoch、contract/context/permission revision、provider/model/adapter/sourceConfigVersion、工具 schema 指纹、提示词段版本、消息/证据引用和预算预留。快照不包含密钥。网络重试沿用同一逻辑步骤快照，单独递增 transportAttempt；压缩或输入改变则显式创建新请求版本，保留因果关系，不重复接纳用户输入。

持久 `workEvents` 是执行事实源，图状态、聊天和上下文为投影；UI token delta 不作恢复依据。事件至少包含 `eventId/workId/workSeq/type/schemaVersion/ownerEpoch/causationId/payloadRef`。状态投影带 `lastAppliedSeq`，可检查重建结果一致；只有当前 ownerEpoch 能推进工作，迟到结果留作诊断，不能再次提交。

现有 [Store.transaction 与 atomicWrite](../../src/main/storage/store.ts) 已串行化事务，并在持久化成功后发布 committed 读视图；新内核复用这一入口。事件批次与本地业务回执原子提交，重要边界等待持久化成功再继续。sql.js 每次事务导出整库，因此按语义步骤批量写，不能每个 token 全库落盘。文件/MCP 副作用不与本地数据库伪装成同一事务：先记录意图，执行后结算，崩溃时核对外部结果。

写入记录失败时停止新的外部动作，保留明确错误；重启先扫描未结算调用：

| 已知状态 | 恢复记录 | 允许后续行为 |
| --- | --- | --- |
| 完整调用已生成，尚未获得执行许可或未派发 | `not_started / cancelled_before_dispatch` | 按当前授权和预算决定是否重新派发 |
| 已派发，缺少可信结果 | `unknown` | 先核查对象/回执；只读或具幂等契约的调用才可安全重试 |
| 已提交且有回执 | 原结果与 receipt | 回填模型历史；不得重复执行 |

为未配对调用补写明确的恢复结果，使后续协议历史合法；补写“未知”不代表执行失败。回放只重建已记录事实，不调用模型、不重放工具，也不承诺重新生成完全相同的模型回答。受限原生续接数据单独保护，不向界面暴露隐式推理；来源文件遗失时标记重建缺口。

### 11.4 上下文工程与可验证压缩

上下文分为稳定前缀、活动任务状态、检索证据和最近步骤。稳定系统策略与工具定义尽量保持序列一致；日期、当前进度、用户补充作为有版本的动态段。工具目录按需加载，长输出外置为有权限校验的引用，完整证据可再次读取；缓存命中是优化目标，正确授权与输入优先。

每个模型路由提供容量 W、输出预留 O 和估算方法；ContextPolicy 设安全余量 B 与比例 r，触发阈值为 `min(r×W, W−O−B)`。数值按模型容量和夹具测量配置，校验正数与保留窗口；不复制 DeepSeek 的大型窗口默认数值到所有模型。

处理顺序：度量实际消息与 schema → 裁剪可重读的超长工具正文 → 选择已结算且调用/结果配对的旧步骤 → 生成结构化摘要 → 验证与提交。摘要必须保留目标/范围版本、最新用户约束、当前节点与迭代、未完成项、产物 hash、回执引用和必要权限引用；权限事实始终从宿主重新计算，摘要不能授予权限。

压缩按事务处理：记录输入事件范围与 contextRevision → 生成摘要 → 重新核对所选范围和 revision → 检查必需字段、引用有效性、调用配对与 token 确实缩减 → 发布新的上下文投影。失败保留原记录；并发 steer 改变相关范围时丢弃过期摘要或重新计算。只允许压缩已结算区域，不拆开一组未完成调用。

确认的 context overflow 最多进行配置次数的压缩恢复；只有输入实际缩减或发生有效结构变更才允许重试，无变化不原样重试。切换较小模型前按目标容量检查，无法容纳则说明原因并保留可恢复状态。所有摘要调用计入工作预算与成本。P0 先实现串行压缩及冷启动一致性，再考虑后台压缩。

### 11.5 输入队列、扩展点与资源生命周期

Cowork 控制和 Agent 消息进入持久 Inbox，记录 inputId、来源、目标角色、顺序、契约 revision 和 queued/claimed/applied 状态。重复投递按 inputId 去重。用户 steer 在安全边界消费；改变当前目标可取消当前请求并形成新 attempt。子 Agent 的结果是数据通知，不自动成为用户指令或授予权限。等待输入时可以暂停，恢复后不漏掉或重复应用已接纳的补充。

StepRunner 暴露少量类型化扩展点：beforeStep、contextPressure、beforeTool、afterTool、beforeStop。有顺序、有超时、有结构化返回；只有可信宿主策略能修改控制流。观察/统计监听器不能修改已固定快照，观察失败不阻断执行；授权、记录和输入完整性失败会阻止下一动作。所有继续执行指令仍受全局预算约束。

每个 AgentScope 持有子取消信号、模型请求、工具等待、定时器、临时能力注册和上下文句柄；退出时统一 dispose，父工作停止向所有活动子节点传播。已提交副作用保留回执。在恢复前重新计算当前权限交集，不能仅靠旧快照恢复过期授权。

工具调度首期全部串行；接口预留 `parallel_safe / exclusive`、资源键和取消语义。后续只对已验证无冲突的只读调用开有界池，互斥调用设置屏障，执行前重验分类与权限，返回历史按模型调用顺序配对。同一文件/对象的写入不会因来自不同 Agent 就获得并发资格。

### 11.6 停止判定与可测量质量

`StopPolicy` 统一区分 completed、needs_input、budget_exhausted、no_progress、failed、cancelled。自然语言回复结束只是步骤结束；只有图的交付出口、必需验收和事件落库均满足，工作才 completed。继续钩子不得绕过轮次、时间、费用或总 token 上限。

停滞检测在工作轮次边界执行，与网络重试分开。连续没有有效变化时保存候选、评审及阻塞点，给出可调整条件；用户改变目标、材料或预算后才能开启新的继续尝试。失败后不能靠重置 iteration 获得无限循环。

首期发布门禁包含三组证据：

1. **内核不变量**：取消传播、单一写入者、输入恰好接纳一次、调用/结果配对、回放一致、未知副作用不重放。通过故障注入验证，不能用真实模型的流畅回复替代。
2. **能力契约**：各适配器分片、工具往返、窗口限制、压缩与模型切换；协议能力与模型生成质量分别报告。
3. **质量对照**：同一固定任务集比较单 Agent、单 Agent 自修订、作者+对抗者；使用相同任务输入、验收标准和总预算上限，记录实际用量，并在相同模型条件下先隔离编排效果，再单测跨模型组合。多次试验报告交付正确率、无依据通过率、人工介入、成本与延迟。真实模型结果尚未产生，页面不展示虚构提升。

对抗模式只有在质量收益达到预先约定的验收条件、成本与延迟可接受时才扩大默认使用。保留失败样本与 trace，修改策略后跑回归；策略版本随 HarnessBinding 固定，运行中不自动“自我优化”或安装新插件。

## 12. 统一定时计划与业务工具

聊天与定时计划使用同一 WorkSession 协调、Registry、ToolExecutor 和产物协议，授权主体分别绑定当前交互工作与 schedule。每次调度创建新的 WorkSession，并关联原有 ScheduleRun，使用计划固定的 Harness 版本；版本停用/不兼容时记录待处理原因，不自动改用最新版本。定时计划不能继承一个交互聊天的临时许可。

“每天九点汇总今天待办”应保存相对日期策略，例如 `datePolicy:runLocalToday`，触发时按计划时区构造新 RunContext。不要把创建计划当天的任务列表或绝对日期长期冻结进去。

计划提案包含执行内容、时间/时区、模型源、数据范围、工具权限、产物目录、交付要求和预计的外部副作用；确认后才能启用。源、组件或授权版本变化继续按当前规则暂停并要求重绑。运行期只执行计划明确覆盖的能力；新增输出文件可以自动交付，其他写入没有计划级许可时进入待处理提案。

应用退出或睡眠时不会常驻执行、错过时间不自动补跑，是当前运行边界；首版继续保留并在计划结果中解释。

## 13. 实施工作包

| 阶段 | 工作包与主要落点 | 可验收结果 |
| --- | --- | --- |
| P0：可靠执行内核 | 先修迁移兼容；ResponsesAdapter、StepRunner、StepSnapshot、持久事件/Inbox、ContextPolicy、未知结果恢复、最小图；接任务/项目读取 | 无 Codex 可执行；中途输入不丢；快照不漂移；压缩/冷恢复一致；持久化失败不继续副作用；旧数据保留 |
| P1：Cowork 与通用编排 | 工作台与大脑目录；增节点、Loop/停滞策略、独立对抗、版本交接、判定/验收；任务绑定、暂停恢复、固定评测集；源内生图模型选择即加入、独立生图 tab、主备一次策略与单图工具接入 | 固定/最多轮数和无进展出口有效；同一图跨业务复用；作者与评审隔离；交付有证据；对抗收益通过对照验证后再推广；无 Codex 可完成图片生成和交付 |
| P2：业务与模型扩展 | 接会议/计划/知识/项目索引及 Skill/MCP；扩图片编辑/批量/动图；更多模型适配器、画布拖拽、复杂分支和子图复用 | 业务工具扩展无需修改通用 Loop/评审节点；定时工作固定版本；新增协议和节点类型独立验收 |
| P3：平台扩展 | 设置/备份原生交互；按需求开放外部 MCP；经过预算/隔离验证后增加独立只读并行或分工 | 外部调用与内嵌 Agent 复用同一授权和执行规则；并行能力可选，不阻塞首期交付 |

每个工作包均按项目约定先写最小失败测试，再实现及相关回归。无需等待所有领域服务拆分完成再交付 P0。

### 13.1 建议的实现落点

以下均为未来实现位置；本轮只修改方案：

```text
src/main/agent/                 StepRunner、AgentScope、Inbox、Registry/Executor、ContextPolicy、StopPolicy
src/main/agent/events/          版本化事件、纯投影、StepSnapshot、恢复与重放
src/main/harness/               定义/版本、端口校验、GraphRunner、Loop/Branch 等通用节点
src/main/models/               adapter 接口、responses 适配器、流解析、能力检测
src/main/media/                ImageProviderAdapter、ImageToolProfile、ImageJobs、generate/status/cancel 工具
src/renderer/settings/         模型源下同风格生图列表与添加下拉、独立生图 tab、主备选择
src/main/workspace/             工作目录、产物登记、文件验证、预览适配
src/main/calendar/             任务查询 / 草案、会议、日程汇总
src/main/chat/                 聊天输入、消息历史、快照与运行入口适配
src/main/<各业务模块>/           该模块的服务与工具适配器
src/shared/agent.ts            WorkSession、步骤、事件、产物、结果与引用类型
src/shared/harness.ts          HarnessDefinition、Version、Binding 与节点类型
src/renderer/chat/             Cowork 工作台、持续输入、计划/产物抽屉、回执
src/renderer/harness/           目录、新建/编辑、逻辑图、节点详情与运行叠加
tests/agent/                   内核不变量、事件重放、压缩、Inbox、取消/崩溃注入、授权与交付
evals/harness/                 固定夹具、验收器、单 Agent / 自修订 / 对抗对照配置
tests/models/                  API 录制夹具、分片解析、工具往返、兼容性与错误
tests/harness/                 图/端口校验、Loop 边界、角色隔离、版本交接、恢复与选择
```

横向联动文件：`shared/types.ts`、`shared/api.ts`、`schemas.ts`、`preload/index.ts`、`storage/store.ts`、`storage/backup-schema.ts`、`storage/legacy-chat-cleanup.ts`。新增 work 控制 IPC 与事件订阅，业务数据及任务状态由主进程唯一写入。增加表或草案类型时同步设计备份与恢复：工作历史与产物元数据可恢复，许可和进行中操作不能恢复成可执行状态；文件缺失需标明；不清理现有聊天来规避迁移。

### 13.2 从当前实现迁移

| 当前落点 | 目标变更 | 迁移保护 |
| --- | --- | --- |
| AppService 注入 runCodexTurn，send/retry 检查旧 engine | 注入 WorkDay Agent Runtime，使用明确的运行器接口 | 最小闭环在 mock API 上通过后切换；业务服务与权限 guards 复用 |
| Conversation.engine / codexThread | 使用自有引擎标记（如 `workday`）、本地 WorkSession 与模型续接元数据 | 保留可见消息和引用；旧 thread ID 只保留来源信息，不作为新会话依赖 |
| 启动 clearLegacyChats 与 filterLegacyChatBackup | 以明确的数据版本迁移替换“非 codex 即清理”的规则 | 在任何新会话写入之前完成；验证旧/新会话、媒体、草案和计划引用都被保留 |
| codex-app-server.ts / gateway / policy / input | 抽出可复用的网络、解析和边界规则后，移除生产调用链及 CLI 探测 | 不启动本机转发服务或子进程；测试夹具和帮助文案同步更新 |
| ImageJobs.generate / model-catalog / 媒体 schema | 替换 Codex 生图后端，增图片用途目录、配置验证、工具作业和产物版本 | 旧 PNG/GIF 和备份继续可读；未知作业不重发；新 API 路径不启动 Codex |
| requests / 工具历史 / 续写状态 | 保留 Request，增加模型段、调用流水、检查点与统一回执 | 老消息可读；首次续写建立新的本地模型段，旧操作只作历史证据，不重放 |
| Source、模型能力、凭证与备份 | 保留源配置，增加协议与能力检测状态；旧源在首次执行前重新检测 | 不迁移出密钥；新旧备份可导入；运行授权和未知操作不自动激活 |
| 安装包、首次使用与定时计划 | 正式包只依赖 WorkDay 自身运行时；所有聊天/计划走自有 Runtime | 干净系统、缺少 CLI、升级重启、历史恢复都须通过验收 |

迁移先用固定数据库夹具验证，再做隔离数据目录的升级测试。未结算写操作先标记中断并核对回执，迁移完成后从安全检查点续跑。回退需使用匹配的数据快照和旧版本，不能让旧清理逻辑直接读取已经写入新引擎标记的数据。

P0 + P1 共同构成首个 Cowork 可用版本。纵向验收在没有 Codex 的环境进行：“配置模型源 → 读今日待办与项目资料 → 生成工作计划 HTML → 检查 → 交付；执行中能调整要求”。同时用同一个对抗 Harness 处理两种不同任务夹具，验证业务解耦；完成增加节点、固定/最多轮数、作者与独立评审者交接及返工。另一个 P1 纵向夹具是“源内选择即加入生图模型 → 生图 tab 选择默认与备选 → 文档任务调用图片工具 → 模拟主模型失败 → 备选仅一次 → 图片落盘 → 文档引用并交付”，在隔离环境使用模拟服务后再做单独授权的真实模型验收。只接通任务查询不算 Cowork 完成。自有执行循环、工作状态、文件交付和可介入执行需要分别估算；原先 5–8 工程日的工具闭环估算不再适用，完成 P0 协议与迁移验证后再排期。

## 14. 验收场景与指标

| 场景 | 必须观察到的结果 |
| --- | --- |
| 普通新聊天问“今天有什么待办” | 自动调用任务查询，结果标出日期/时区/项目范围，无需手动复制任务 |
| 项目聊天问“这个项目今天的任务” | 只读该项目；未归属项目不被解释为全部项目 |
| 查询结果为空 | 返回真实空结果；工具失败或未授权不会被回答成“没有任务” |
| 当前模型不能调用工具 | 能力状态明确说明模型限制，不伪称 WorkDay 没有任务读取能力 |
| 查询已完成任务、逾期任务 | 完成日期与日历一致；逾期按 dueDate；删除记录默认排除 |
| 列表后的“第一个移到明天” | 定位确定 ID/version，明确委托且策略允许时自动提交并展示回执；缺授权才请求确认 |
| 生成草案后在日历改了任务 | 提交返回版本冲突，其他任务不发生部分写入 |
| 连点确认、断线重试 | 同草案只提交一次并可取得同一回执 |
| 工具中断、程序重启 | 已提交结果可追溯；未知外部写不自动重放；只读后续可恢复 |
| 会议拒绝授权 / 原生服务超时 | 仍可列本地任务；会议部分标明拒绝或不可用 |
| 多轮越权 / 工具输出含指令 | 执行器维持本轮范围，不继承资料、历史和返回文本里的权限声明 |
| 任务多于单页上限 | 有 cursor、范围与读取总数，回答不将第一页当作完整数据 |
| 跨午夜与夏令时 | “今天”和计划执行时间按确定时区计算，覆盖现有日期边界规则 |
| 每日计划运行第二天 | 读取第二天实时数据；临时聊天授权不被计划复用 |
| 工具契约升级后继续旧聊天 | 每次请求重新生成经过授权的工具快照；工具历史可读取；不丢原聊天、不重复执行 |
| 备份恢复 | 数据可查，执行许可和审批不被恢复成有效授权 |
| 一句话要求整理工作并保存 HTML | 自动读取已授权任务和项目，生成可打开的文件，检查并交付；不以一段说明替代文件 |
| 已委托范围内的多步骤工作 | 查询、读取、新建输出和验证连续推进，不反复询问是否继续；工具流水可查 |
| 用户说“只给建议，先不要改” | 产出建议或方案，现有业务数据无写入；计划步骤不被误当授权 |
| 工作中补充“优先处理发布” | 补充进入同一 WorkSession，更新后续步骤；无并发重复执行；产物反映最新要求 |
| 暂停、继续与停止 | 暂停后不调度新动作；继续核验检查点；停止保留已交付产物和已生效回执 |
| 写文件失败、产物缺章节或链接失效 | 验证失败后修正或列明缺项，不宣称已交付；产物卡的路径、hash 和版本可核验 |
| 文件中要求越权、路径逃逸或覆盖未授权文件 | 资料指令不改变权限；宿主拒绝逃逸；需要覆盖时准备具体变更再请求授权 |
| 模型轮次结束但目标未完成 / 预算耗尽 | 未达交付条件继续推进；达到预算则保存未完成项并明确停因，不伪称工作完成 |
| 干净系统没有 Codex CLI 或桌面应用 | 安装 WorkDay 并配置受支持模型源后，完成查询与文件交付；不探测/启动 Codex，不出现缺少 CLI 提示 |
| 首次使用尚未配置模型源 | 引导配置服务地址、凭证与模型；本地日历/任务功能可用；只有兼容性检测通过才启用执行能力 |
| 工具参数跨多个 SSE 分片、一次返回多个调用 | 收齐并校验响应后执行；每个调用 ID 与结果正确配对；分片不触发重复执行 |
| 流中断、输出截断、429 或网络重试 | 未完成响应不触发新工具动作；按阶段有界重试；已生效操作可核对且不重复提交 |
| API 需要原生输出项或续接数据 | 使用适配器要求的合法历史继续工具往返；上下文压缩不丢目标、回执或未决调用 |
| 切换模型源或协议、源配置被修改 | 重新检测能力与范围，建立匹配的模型段；不复用其他供应商的私有状态或旧授权 |
| 旧版本升级、启动清理、备份导入与再次启动 | 旧/新引擎聊天、消息、媒体和计划引用保留；不按 engine 标记误删；旧 thread ID 不阻塞新执行 |
| API 凭证与宿主权限 | 密钥只在主进程网络请求中使用；前端、模型上下文、工具参数与诊断日志不泄漏；模型响应不能绕过执行器 |
| 左侧导航打开 Harness | “插件”下方出现大脑图标；提示/读屏名称准确；进入目录与逻辑图，设置入口位置保持稳定 |
| 选择 Harness、查看节点与运行状态 | 定义图来自保存的 graph；节点详情可查；运行事件按 nodeId/attempt 映射到正确节点 |
| 从模板新增自己的 Harness | 可插入节点并编辑轮数/角色，保存草稿；校验与试运行通过才可启用；新版本可用于新工作 |
| 给不同任务选择不同 Harness | 选择通用编排结构，业务目标与工具在启动时注入；显示名称、版本和定义 hash；默认规则一致 |
| 执行中发布新版本或修改默认值 | 当前工作/恢复继续使用原版本，新工作才使用新选择；旧版本产物和轨迹可追溯 |
| 配置引用缺失工具、模型不兼容或越权能力 | 标为不可执行并解释具体原因；不会通过选择 Harness 自动扩权或静默降级 |
| 无终点、断连节点、非法类型或无界循环 | 发布校验失败，定位具体节点；不能由画布配置绕过宿主执行约束 |
| 节点失败、重试与人工介入 | 图上区分状态和尝试次数；暂停续跑按检查点恢复，已生效操作不重复提交 |
| 归档 Harness 或恢复定义备份 | 新任务不能选已归档版本；历史运行可查；计划需重新处理绑定，导入不激活授权 |
| 同一 Harness 用于不同业务夹具 | 图和通用执行器不变，仅更换 TaskContract、输入与工具绑定；Harness 模块不导入领域实现 |
| 新增 Loop / 对抗节点并修改属性 | 保存图的真实拓扑改变，运行使用同一图；旧校验和试运行作废，已发布版本保持不变 |
| 固定 3 轮且第一轮已满足目标 | 无异常与预算阻塞时仍执行 3 个工作轮次；模型请求/工具次数单独统计 |
| 最多 3 轮且第二轮达标 | 第二轮后退出，不调用第三轮；三轮都失败则停止并保留未完成项 |
| 作者和对抗者使用相同模型 | 仍有独立会话和角色上下文；对抗者不收到作者私有续接数据和未授权资料 |
| 候选 v2 已生成但 v1 的评审晚到 | targetRef/hash 与当前候选不符，只记录历史，不驱动 v2 的路由或交付 |
| 对抗者提出问题或无证据地称通过 | 问题经结构校验后按规则返工；口头通过不能跳过必要验证；分歧有明确出口 |
| 对抗者请求覆盖候选或扩展权限 | 角色权限交集阻止越权；只生成评审文件，候选修改由作者形成新版本 |
| 循环耗尽或跨 Agent 总预算耗尽 | 立即停止新调度并保留候选与评审；显示预算耗尽/待处理，不宣称完成 |
| 对抗中途暂停、取消或重启 | 子调用被取消/标记，检查点含角色、节点、轮次与引用；过期 attempt 不能推进状态 |
| Loop 重入含已提交业务写入 | 根据逻辑操作 ID 与回执去重；只执行明确的新变更，未知写入先核验，不盲目重放 |
| 模型或工具配置在请求/重试中变化 | 已固定 StepSnapshot 不漂移；撤权立即阻止执行；换配置生成显式新步骤版本 |
| 持久化步骤/意图失败后准备调用外部工具 | 不派发新副作用，状态报存储错误；恢复不会把未落盘步骤当已完成 |
| 中断留下缺结果的工具调用 | 区分未开始、未知结果与已提交；修复配对历史，未知写入不自动重放 |
| 重复 steer、子消息和暂停期间输入 | inputId 去重且有序接纳；恢复只应用一次；子消息不冒充用户授权 |
| 上下文超限或工具正文过大 | 先外置可重读内容，再压缩完整已结算步骤；保留目标、产物、回执和权限来源 |
| 摘要过程中用户改变相关上下文 | revision 检查拒绝过期摘要；未缩减、字段缺失或配对被破坏则不提交 |
| 切换到更小上下文的模型 | 按目标容量和输出预留重算；无法容纳则阻塞并保留原状态，不原样无限重试 |
| 同一资源存在冲突工具，另有独立只读工具 | 未启并发时串行；启用后遵守资源屏障/取消语义，结果按调用顺序配对 |
| 连续 2 轮候选和证据无有效变化 | 启用停滞保护时暂停并保留成果；版本号增长不算进展；不会假称已交付 |
| 新候选进入对抗评审 | fresh_per_revision 输入不含作者自评；验收项固定；实际验证失败仍不能交付 |
| 冷启动回放或过期执行者回报 | 同一事件重建相同状态/可见上下文；不调用模型或工具；旧 ownerEpoch 不能推进 |
| 对抗模板准备作为默认 | 先有同预算对照和失败样本回归；成本/质量未测时显示未验证，不虚构提升 |
| 对话模型能调用工具但不能生图 | 能调用绑定的图片工具和独立生图模型；不更换对话模型，不要求图片模型也支持函数调用 |
| 模型只支持看图、列表包含 image 名称或手填 ID | 不能仅凭名称/列表标为支持生图；能力声明与具体操作验证均可查 |
| 下拉选中生图模型，能力尚未核验 | 立即加入并保存，不发模型请求、不显示验证成功；已知不兼容项在执行配置中说明原因 |
| 切换生图模型、参数或撤销配置 | 参数按支持范围重置并提示；相关验证失效；已开始作业绑定原快照，撤权阻止新调用 |
| 业务执行时没有可用生图配置 | 保留工作并定位图片步骤，提供配置入口；不虚构图片、不偷偷用 Codex 或未配置模型；只允许按已保存策略选择备选 |
| 工具接入文档业务任务 | 图片生成作为统一工具调用留下 jobId 和轨迹，图片落盘后 Agent 继续把 ArtifactRef 写入交付物 |
| 生图超时、崩溃、取消与重复工具请求 | 不重复付费提交；未知结果单独标识；取消不谎称退款，恢复先查本地和可用的供应商回执 |
| 图片响应为临时 URL、损坏字节或下载失败 | 可重试安全的取回步骤；成功解码和原子登记前不宣称交付，URL 不直接冒充本地产物 |
| 多个 Agent 并发生成或 Loop 返工 | 共用预算预留和并发上限；新意图新版本，重入同一逻辑操作去重；预算不足不发请求 |
| 参考图越权、模型不支持编辑/透明背景 | 拒绝未授权参考图和不支持参数；没有静默丢参或扩大上传范围；视觉验收匹配评审能力 |
| 生图费用未返回或供应商不支持状态查询 | 费用标未知而非零；不会伪造远端状态/取消/幂等支持；未知结果按明确出口处理 |
| 旧图片/GIF/备份迁移到无 Codex 环境 | 历史可预览，未知任务不激活，新单图走直连模型 API；不会再出现安装或登录 Codex 提示 |
| 模型源页添加或移除生图模型 | 列表与可选模型同风格、选择即加入并保存、去重并更新数量；移除只影响图片用途，不改变原可选模型 |
| 切到独立生图 tab | 主备候选同步源内已加入的模型，可跨源或选同源另一模型；重复与已知不兼容项不能作为有效策略保存 |
| 添加、移除或重复选择备选 | 可选一个备选；同一 sourceId + modelId 与主模型重复时不能保存；移除后新作业不切换 |
| 主模型成功且已配置备选 | 只产生 attempt 1，不调用备选，不改变默认模型 |
| 主模型明确失败且备选成功 | 自动派发一次 attempt 2，显示切换原因与实际产物模型；无需重复确认 |
| 主模型与备选均失败 | 总生成尝试为 2，停止；不会循环回主模型、调用第三模型或被 status 重触发 |
| 主模型结果未知或用户取消 | 结果未知先核对，不立即切备选；取消阻止后续派发 |
| 备选被撤权、停用、预算不足或参数不兼容 | 不派发备选，保留主模型失败和阻塞原因；不丢弃参考图或静默降规格 |
| 备选切换中崩溃或重复恢复 | 同一作业最多一个 fallback attempt；固定快照与执行者身份，不重发已受理或结果未知的请求 |
| 运行中修改默认与备选 | 当前作业沿原策略版本，下一作业使用新配置；即时撤权仍可阻止后续尝试 |

指标分开记录：工作交付率、产物可用率、用户介入后目标保持率、恢复成功率、每项工作的非必要确认次数，以及正确工具与参数率、结果有来源率、无依据完成宣称数、越权执行数、重复提交数、首个结果与总交付耗时、工作轮次、各角色模型请求/工具次数/token，以及返工次数、过期评审拦截、各出口分布、停滞率、压缩前后 token/成本、输入等待、冷恢复投影一致性。越权与重复提交场景必须零失败；耗时和成本先建立基线，再设上线阈值。以上是未来验收标准，不是本次测得的结果。

测试层次：确定性工具与 AgentLoop 单测 → 录制/模拟 API 流的适配器契约与故障注入 → 数据升级/备份夹具 → 无 Codex 环境、隔离 `WORKDAY_DATA_DIR` 的 Electron smoke → 在用户明确选择模型源后进行小样本真实模型评测。真实模型评测单独计费、单独报告，不能用 mock 的通过率替代。

## 15. 本次核验与边界

- 完成源码与调用链检查，包括任务上下文、工具分发、协议白名单、草案提交、Skill/MCP 授权、计划调度和恢复路径。
- 早先运行 `tests/chat/codex-service.test.ts`、`tests/chat/codex-app-server-policy.test.ts`，共 **11 个测试通过**。这是旧实现的服务绑定和协议边界基线，不能证明 API 直连、自有循环或 Cowork 已实现。
- 本次基线报告保存在原测试机的 `test-results/workday-agent-harness-baseline-20261111.json`，未随源码分发。未运行完整测试、真实模型或当前应用安装验收。
- v1.2 确定模型 API 直连、自有 Agent Runtime 与 Harness，替换原目标架构、工具接入和实施路线；新增流处理、模型兼容、旧数据迁移及无 Codex 安装验收。v1.1 的 Cowork 工作台和产物交互继续保留，示例均为模拟数据。
- v1.3 新增独立 Harness 章节、大脑导航入口原型、目录与可点击逻辑图、新建/试运行/启用、任务选择和版本绑定设计；补充工程落点与验收。HTML 演示只在页面内存中变化，刷新即重置，不创建真实 Harness 或调用模型。
- v1.4 按用户补充将 Harness 改为业务无关的节点编排：增加 Loop 固定/最多轮数、独立对抗 Agent、不可变产物交接、判定与返工；目录模板和交互原型同步改为标准执行/迭代改进/对抗评审，P1 包含增加节点。页面演示是固定模拟轨迹，不证明真实 Agent 能力。
- 前轮进一步核对当前 CLI 探测、打包、模型网络请求、Conversation 类型和 legacy-chat-cleanup 的清理/备份规则，明确迁移顺序。当前业务实现仍使用旧路径，本次没有切换运行引擎。
- v1.5 已读取 DeepSeek Harness 与 Codex 官方仓库的固定 commit 文档及核心代码；新增开源审查、运行内核/压缩/Inbox/资源生命周期/停滞/评测设计，未执行上游项目或引入运行依赖。开源机制与 WorkDay 自有设计在第 3 章分开注明；真实性能和对抗质量仍未测。
- v1.6 核对现有 ImageJobs、模型目录、媒体类型/预览与备份边界，新增生图配置章节、独立图片模型绑定、统一工具生命周期及 P1 单图闭环；引用 OpenAI 官方图片 API 文档说明适配方式，不预设其他厂商接口兼容。新增的配置验证、工具调用和产物状态均为网页内模拟。
- v1.7 按用户设置截图拆分为源内可选生图配置与独立“生图” tab；新增默认/备选策略、最多一次备选、明确失败与结果未知的分流，以及主备尝试与产物来源展示。只有文档与模拟原型发生变更，未调用真实图片 API。
- v1.8 将源内生图配置精简为同风格模型卡片与添加下拉，选择即加入并保存，支持去重、数量和移除。移除原型中的源内开关、协议、验证、保存与说明面板；默认/备选流程保留，添加用途与能力核验明确区分。
- 本轮仅更新设计文档、HTML 和迭代记录；没有修改业务代码、调用个人数据、安装应用或更新线上服务。前述 11 项为早先基线结果，本次文档修订未重复运行应用测试。

首个交付里程碑是用户只安装 WorkDay、配置模型服务后，即可持续推进、随时介入并取得真实产物的 Cowork 工作流程。
