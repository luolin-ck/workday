# WorkDay 评测

## Cowork 工具说明 A/B 对照

基线使用 WorkDay 原工具目录。实验组在提示词中保留工具名和副作用类别，原生函数声明继续携带完整说明和参数。用 `WORKDAY_COMPACT_TOOL_CATALOG=1` 启动开发实例即可选择实验组，重启时不设此变量即回到基线。

冻结用例见 [24 个中文办公任务](cowork-tool-catalog-cases.json)。离线评测比较 Responses 与 Chat Completions 的请求字节、函数声明和当轮权限，并对两组运行每个用例关联的宿主回归测试。请求投影和宿主测试分别报告，模型的任务质量由真实对照测量。

```sh
node scripts/evaluation/cowork-tool-catalog-ab.cjs
```

真实评测需先构建应用。在 macOS 上，脚本读取 WorkDay 默认模型的连接，通过正常的模型适配器发出请求。设置了 `WORKDAY_DATA_DIR` 时从该配置目录读取模型。每个用例使用独立的合成工作区。结果逐行输出 JSON，包括业务断言、请求数、模型返回的 Token 和耗时。指定 `--model` 可以改用同一模型源中已选的其他聊天模型。`--max-calls` 限制整次运行的模型请求总数。

```sh
npm run build
node scripts/evaluation/cowork-tool-catalog-live.cjs --live --cases cal-01,artifact-01 --repeats 3 --max-calls 120
```

`--cases all` 依次评测六类冻结场景。每个场景交替首发基线和精简组。计划漏跑补记预期生成零次模型请求，结果标为 `host-only`。中途补充使用真实会话收件箱，模拟网页与测试连接器只在进程内提供合成数据。每组从同一上海业务时刻开始，系统计时器正常递进。模型中断时，已发请求仍计入调用数；`reportedRounds` 分字段记录服务端回报用量的轮次，缺失用量的调用不能按零元计算。

任务结果以命名断言评分。系统时间、个人和项目待办作用域、草案确认、授权更换、文件内容和哈希、恢复状态都从宿主回读。每条记录的 `elapsedMs` 覆盖该题规定的后续操作，包括确认、重试和恢复。`firstTextMs` 是首段可见文本的时间。账单需另行对账。[本轮实施及结果](../../docs/iterations/2026-12-07-1756-cowork-tool-catalog.md)

选填 `--review-dir <目录>` 会输出独立盲评材料。评审只接收目录内的 `review-*.json`，按各题冻结的质量要求核对匿名回复和最终文件。标准输出中的 `reviewId` 与模型和组别的对应关系留待解盲。

## 分阶段执行策略验收

六个组别分别为原策略、仅去重，以及在去重上单独加入工具发现、逐轮反馈、记忆整理或同时加入三者。种子控制每款模型、每道题的初始分组顺序，多次重复时轮换首发组。执行策略通过正式配置接口写入该题的一次性数据目录。日常 WorkDay 的设置不参与分组变更。

下面的离线命令无需模型端点，可核对两个新增场景和六个组别。大目录通过本机 stdio MCP 注册 30 个只读能力，授权其中 29 个，按实际连接器回执验收。长报告的备注超过分页阈值，按读取、批号和金额验收；另核对成功回读与服务端接受的折叠。离线模型只用于检验这些宿主路径。

```sh
node scripts/evaluation/cowork-strategy-eval.cjs --offline --repeats 1 --seed 20261207 > /tmp/workday-strategy-offline.jsonl
node scripts/evaluation/cowork-strategy-report.cjs /tmp/workday-strategy-offline.jsonl
```

已获准不限费用时可直接运行完整矩阵。两个模型分别运行 26 题、6 个策略和 3 次重复，共 936 项。其中 36 项只检查宿主状态。并发在任务、模型与重复组成的独立进程组之间进行，一个组内的六个策略按冻结顺序串行。每次重复全部结束后才启动下一次。

```sh
node scripts/evaluation/cowork-strategy-matrix.cjs --live --no-budget-limit \
  --cases all --models gpt-6.2-astra,gpt-6.2-sol --repeats 3 --seed 20261207 \
  --workers 8 --out test-results/execution-policy-live-matrix --resume
```

加 `--probe` 只执行每个模型的一项正式任务。移除该参数续跑即可复用结果。相同输出目录核对冻结的题目、模型、策略、随机种子、推理档、输出长度及费率后继续。可调低并发应对网关限流。输出目录中的 `matrix.jsonl` 实时累积逐项结果，`review/` 存放可按 `reviewId` 匹配的匿名盲审票。已发起的工作都先登记，不回放计费情况不明的中断；恢复时将无法判定的项保留为 `ambiguous`。预期的宿主取消按题目断言评定，模型空输出和协议失败照常计分；网关鉴权、网络失败或限流停止领取新工作。

无预算模式支持视觉输入和故障中断。缺报用量保留未知并继续后续项，`estimatedUSDPerAttempt` 使用实报轮次和冻结公开价估算；完全缺报时为 null，`completePrices` 标识包括适用缓存字段的完整性。固定每轮输出和推理档是对照条件。选错工具比例只涵盖适配器成功解析的调用，解读时同时查看 `protocolFailures`。

真实对照用同一模型源当前允许的模型、固定推理档和固定输出上限运行。示例命令中的预算和费率表由实际运行者指定。每个模型的费率项须包含 `input`、`output`、`window`、`source`、`asOf` 、`currency: "USD"`、`tier: "Standard"` 和适用的 `cachedInput`、`cacheWrite`。默认费率表已与首周价表交叉核对，来源为 [Astra 官方模型页](https://developers.openai.com/api/docs/models/gpt-6.2-astra) 和 [Sol 官方模型页](https://developers.openai.com/api/docs/models/gpt-6.2-sol)。两款模型最大输入 922,000 Token，总窗口 1,050,000 Token。内置 [2026-12-07 官方标准费率](cowork-openai-standard-2026-12-07.json) 分列短上下文、长上下文系数及缓存写入，适用于按公开 Standard 口径对照；网关加价、合同折扣和订阅余额须另行核对。费率单位为美元／百万 Token，`window` 填经该源确认的最大输入 Token。可在 `source` 记录模型源及费率版本或价表地址，在 `asOf` 记录核对日期。订阅和非 Token 计费源需要能落实到该执行端点的保守兑换口径。

```sh
node scripts/evaluation/cowork-strategy-eval.cjs --live --models "$WORKDAY_EVAL_MODELS" \
  --cases discovery-01,long-01 --repeats 3 --seed 20261207 --effort low --max-output 2048 \
  --max-usd "$WORKDAY_EVAL_MAX_USD" --max-calls "$WORKDAY_EVAL_MAX_CALLS" \
  --tariffs scripts/evaluation/cowork-openai-standard-2026-12-07.json > /tmp/workday-strategy-live.jsonl
node scripts/evaluation/cowork-strategy-report.cjs --reference compact /tmp/workday-strategy-live.jsonl
```

`--cases all` 包含首周冻结的 24 道任务及两道新题。在模型适配器即将发出请求时读取同一份原生 JSON，固定请求的标准处理档，根据实发 UTF-8 字节、每个消息／工具的格式余量及固定的 4096 Token 余量预留。默认输入上限为 96,000，输出上限为 2048 Token。只有本次任务之前已结算的加密推理能复用，并额外预留其全部实报输出 Token。文本模式会在发送前拒绝超限、图片、文件和外部状态引用；需单测视觉用例时可显式指定 `--full-window`，采用完整模型窗口及适用的长上下文费率。缓存保留期未知时按较高费率预留，收到主要用量后释放结余。连接中断、主要用量缺失、超过配置上界时保留预留并停止后续请求。该门槛针对填写的费率和窗口，实际合同账单须另行核对。各组的实报输入、输出、缓存、耗时、工具声明字节数、发现回合、目录选错及任务完成分别记录。缓存按模型实报的命中／零命中／缺失分组，同一组任务可以混合命中。首个有用回执只采纳该题预先指定的成功业务工具。

汇总按相同模型、任务及重复序号配对，以任务为独立单位给出完成率差的 95% 区间；单次试验使用得失两类的精确二项界，多次重复使用同时区间。便捷取样只描述所测任务。安全断言、样本、费用或配对记录缺失时标记 `hold`。可用 `--p95-tolerance-pct` 显式指定可接受的尾部耗时增幅，缺省要求 P95 持平或改善。输出只生成报告，正式版的默认策略由使用者控制。

## 工作手册盲评

在 WorkDay 项目根目录运行以下命令。评审材料保存在自己选择的本地目录。先用合成样本核对流程，再准备经授权的真实案例。CLI 自身只读取本地文件，模型调用由提供的适配器负责。

```sh
node scripts/evaluation/handbook.cjs status
node scripts/evaluation/handbook.cjs freeze config.json frozen.json
node scripts/evaluation/handbook.cjs blind frozen.json heldout.json scripts/evaluation/workday-model.cjs ./blind-run
node scripts/evaluation/handbook.cjs score frozen.json blind-run/key.json blind-run/review.json
node scripts/evaluation/handbook.cjs score frozen.json blind-run/key.json blind-run/review.json gray.json
```

## 冻结校准集和记忆

下面是完整的最小合成配置。一个分组 ID 代表一件交付物。续接对话、复制件和衍生摘要的 ID 写进同组的 `aliases`。开发集列全这些标识。校准集每件交付物只给 A、B、C 各一个整任务通过值。通过率最高者成为预选基线，并列时按 A、B、C 次序选择。

```json
{
  "synthetic": true,
  "frozenAt": "2026-02-01T00:00:00Z",
  "model": "fixed-model-and-parameters@1",
  "domain": "报表排查",
  "rubric": "本人预先标注可接受路径。所有适用节点均可接受才算整任务通过。",
  "budgetBytes": 6000,
  "versions": {"retrieval":"index-1","generic":"generic-1","personal":"handbook-1"},
  "development": ["dev-1","chat-dev"],
  "calibration": [{"group":"cal-1","aliases":["chat-cal"],"at":"2026-01-20T00:00:00Z","probe":"报表口径变动，应如何开始排查？","divergent":true,"passed":{"A":false,"B":true,"C":false}}],
  "memory": {
    "B": [{"id":"history","at":"2026-01-10T00:00:00Z","groups":["dev-1"],"text":"在上次报表中核对过日期区间。"}],
    "C": [{"id":"generic","at":"2026-01-10T00:00:00Z","groups":[],"text":"报表变动时，先按区间、指标、渠道检查。"}],
    "D": [{"id":"method","at":"2026-01-10T00:00:00Z","groups":["dev-1"],"text":"报表口径变化时，先重新对齐分母。","evidence":[{"id":"message-span-1","at":"2026-01-09T00:00:00Z","group":"dev-1","role":"user","quote":"口径发生变化时，我会先重新对齐分母。"}]}]
  },
  "grayPlan": null
}
```

A 只读当前任务。B 检索冻结的原话和摘要，C 读取同领域的通用手册，D 读取个人手册及原话。为 C、D 准备可比的场景、分支和停止规则，冻结模型参数、资料、评审口径和版本，再选首次出现的测试交付物。相同模型、分词匹配、排序和 UTF-8 字节上限应用于四组。模型自身的分词与计费 token 数由适配器记录。

## 准备盲评

`heldout.json` 是下面这种对象的数组。四个节点依次是起手、分支、反证和停止。未发生的节点填 `null`，已发生但未掌握可接受路径时保留空数组。每个节点只交付当时可见的资料。本人或经授权的评审在生成候选答复之前填写可接受的多条路径、是否应该调用和是否属于通用做法与个人选择分歧的任务。曾受提示的任务、用于修订规则的案例分别标记并排除出独立复现集。

```json
[{
  "group":"new-report","aliases":["continued-chat"],"openedAt":"2026-03-01T00:00:00Z","family":"报表",
  "prompted":false,"corrected":false,"divergent":true,"shouldUse":true,
  "nodes":{"first":{"at":"2026-03-02T00:00:00Z","visible":[{"at":"2026-03-01T15:00:00Z","text":"报表口径变了。如何开始排查？"}],"acceptable":["对齐分母","先确认口径的差异"]},"branch":null,"recovery":null,"stop":null}
}]
```

随附的 `workday-model.cjs` 复用 WorkDay 的 Responses 或 Chat Completions 客户端。先运行 `npm run build`，设置 `WORKDAY_EVAL_BASE_URL` 为获准接收这批评测材料的模型端点，按需设置 `WORKDAY_EVAL_API_KEY`，`WORKDAY_EVAL_PROTOCOL` 可填 `responses` 或 `chat-completions`。冻结配置的 `model` 填端点可用的固定模型 ID。此适配器将候选答复实际选择的可用参考编号用于路由统计，遇到未提供的编号会报错。评审仍须核对答复是否真的采用所引方法。

也可以使用自己的可执行文件或 `.cjs` 适配器。每次从 stdin 读取一个 JSON 对象，含 `model`、`instructions`、`task`、`references`。它使用指定模型及固定参数执行一次独立调用，stdout 输出 `{"answer":"答复及可核查的依据","called":true}`。`called` 表示本节点实际采用了方法，用运行记录或与盲评独立的判定核对。路由统计使用第一步的值。适配器仅获得解题输入，可接受路径、组号和评分保存在评审侧。

只把 `review.json` 交给评审，`key.json` 由实验负责人单独保管。候选顺序随机，每件任务重新生成匿名编号。评审对每个候选逐节点填写 `accepted` 为 true、false 或 null，并在已预标的分歧任务填写 `preferred`。出现矛盾或缺少关键选择时保留 null。

对照原始引文审计答复中的归因，将所查判断写入该匿名答复的 `audits`，例如 `[{"stage":"first","referenceId":"method","sourceId":"message-span-1","quote":"我会先核对分母 [method]","p0":false}]`。`quote` 必须逐字出现在本份答复的这个节点中，且含对应条目编号、引文编号或完整原话。判断与来源必须确实进入该臂该节点的输入。把助手建议归为用户习惯、将原话归错人都记为 P0。对于完全捏造且无对应来源的归因，记录出错的原句、`p0:true` 和两个 null 编号。一个任务的同一组至多贡献一个独立抽查样本。30 个分母至少需要 30 个不同交付物的可追溯盲答。

仅改上述三类评分字段。评分会从冻结资料重新核对交付物谱系、节点时序、四个唯一实验组、预算内实际展示过的参考、盲答与原文；随后再计算统计量。真实校准要提供当时的任务文本 `probe`，包含预标的分歧任务。B 和 C 在全部校准及可判留出任务中必须实际检索到相应参考。缺失这些对照时保留待验证状态。

## 判定及灰度

结果列出每个节点与整任务的通过数、配对胜负和平局、单侧精确符号检验、分歧子集、误触发、漏用、未知和归因抽查。比例含分子 `n`、分母 `d` 及比值 `rate`。零分母用 null。门槛冻结在 `frozen.json.limits` 中。可判任务至少 30 个，正负路由分母各至少 12，分歧任务至少 8，D 组抽查至少 30 个不同判断。未知占比最多 20%。D 对校准胜出组的整任务通过率至少提高 5 个百分点，单侧 p 小于 0.05，分歧子集吻合率高于 C，误触发率最多 10%，漏用率最多 15%。出现一例 P0 即阻断。

准备灰度时在冻结配置的 `grayPlan` 中填写 `allocation`（同期区组分配）、`exit`（退出条件）、`owner`（回退负责人）和 `errorBounds`（预注册误差界及质量损失）。一件灰度任务一行，以 JSON 数组保存。例如 `{"group":"live-1","aliases":[],"family":"报表","block":"week-12","arm":"D","at":"2026-03-20T10:00:00Z","corrections":1,"delivered":true,"p0":0}`。每个任务族和同期区组必须包含 D 与冻结基线，数量之差最多一件。各组至少 100 件、D 的每任务纠偏次数下降、交付达标率持平或提高且无 P0，才进入扩大评审。负责人还须对照预注册误差界和真实分配记录作决定。

无材料时 `status` 显示 `pending`。合成配置始终输出 `stage: synthetic` 并单列模拟判定；正式配置可以进入 `pilot-ready` 或 `expansion-review`。CLI 输出只是一份评估结果。只有负责人授权的实验材料、上游确实冻结的模型和如实登记的组别、来源时点、样本性质及人工评分能够支持上线决策。

## 将候选判断用于一次试点

在「我的工作方法」展开一项候选判断，选好试用对话，从详情取得当前冻结版本、D 组条目和模型路由。把路由对象写入配置的 `route`，例如 `{"sourceId":"源编号","sourceVersion":3,"modelId":"模型版本"}`，使 `config.model` 和 `route.modelId` 一致。独立离线实验可省略路由，应用内试用需要比对原绑定的模型源版本。把四组盲评产生的完整对象合并为一个本地 JSON 文件，顶层字段为 `lock`（冻结配置）、`key`（解盲映射）、`review`（已填写的盲评包）以及可选的 `gray`（灰度任务数组）。妥善保管这个含解盲映射与引文的文件。

回到同一候选判断，选择同项目的一次测试对话，主动打开结果文件并开启试用。应用会复算盲评并核对候选版本。观察归纳进入试用还需要至少两个独立交付物的未提示吻合记录，并已处理相反的观察。用户明确声明的做法及逐项手动采纳有各自的生效条件。
