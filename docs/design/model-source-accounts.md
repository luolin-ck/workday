# WorkDay 模型源：账号登录与自定义配置方案

**建议首版做三个入口：「ChatGPT 账号」「OpenAI API Key」「自定义服务」。** 后两种沿用现有模型源；第一种通过系统浏览器授权，让符合条件的用户选择使用 ChatGPT 计划额度。已部署 CLIProxyAPI 的用户直接填服务地址和代理访问 Key。多供应商账号托管、轮询和故障转移继续交给外部代理。

调研日期 2026-11-04。参照 [CC Switch v4.0.25](https://github.com/farion1231/cc-switch/releases/tag/v4.0.25)、[CLIProxyAPI v8.0.53](https://github.com/router-for-me/CLIProxyAPI/releases/tag/v8.0.53)、OpenAI Docs 和本地 WorkDay 工作树。下文区分源码已证实的行为和建议开发的能力。此次未用真实账号授权或验证套餐额度。

## 两个项目各做了什么

| 问题 | CC Switch | CLIProxyAPI |
| --- | --- | --- |
| 用户如何登录 | 账号和供应商配置分别维护。Claude 可以为每个账号启动独立配置目录的官方 CLI 登录。ChatGPT/Codex 则有自己的浏览器或设备授权流程，逐账号管理刷新凭据，供应商配置通过绑定项选择账号。 | 代理本身持有上游凭证。传统 Codex 浏览器登录创建随机 state 和 PKCE，监听回调，用授权码换令牌；也支持设备码。Kimi 等提供商走不同适配器。此版另有将 SIWC（Sign in with ChatGPT）绑定到**已有** Codex 凭证的管理流程。 |
| 自定义配置改在哪里 | 用户编辑一份供应商配置，程序按客户端生成生效文件。Claude 常用环境变量；Codex 第三方连接写入 `config.toml` 的 provider 配置。编辑器里粘贴的 Key 与最终写入的位置可以不同。官方 `auth.json` 有保留、仅本机暂存和恢复策略。 | 用户配置上游 URL、凭证组、模型原名和别名。调用方用**访问代理的 Key**，代理再使用**对应上游的凭证**。两种 Key 用途不同。v8 的 OpenAI 兼容配置在 `api-keys.openai-compatibility[]`，调用方认证在 `access.api-keys`。 |
| 切换何时生效 | 直接写入配置时取决于客户端，Codex 直连通常要重启。启用本地路由后，后续请求可以切上游；进行中的请求保留原路径。 | 每次请求按模型、别名和路由策略选上游，可配置轮询、冷却或粘性。通用兼容执行器可把请求转成上游 Chat Completions，并翻译流式事件。能列出模型和能完成 WorkDay 一轮对话是两项不同的验证。 |
| WorkDay 最值得采用 | 明确展示当前连接、账号、模型和用量归属；允许切换、重新授权和恢复。 | 把凭证、模型映射和协议能力分开；支持把既有代理当成一个可测试的外部模型源。 |

CC Switch 源码与手册：[账号入口](https://github.com/farion1231/cc-switch/blob/a3eafa408ae679db2e3401fca767ed2b89d9a2b2/src/components/settings/AuthCenterPanel.tsx#L192-L215) · [Claude 独立登录目录](https://github.com/farion1231/cc-switch/blob/a3eafa408ae679db2e3401fca767ed2b89d9a2b2/src-tauri/src/services/claude_account/mod.rs#L1-L12) · [Codex 托管账号与绑定](https://github.com/farion1231/cc-switch/blob/a3eafa408ae679db2e3401fca767ed2b89d9a2b2/src-tauri/src/proxy/providers/codex_oauth_auth.rs#L1-L42) · [Codex 配置切换与登录恢复](https://github.com/farion1231/cc-switch/blob/a3eafa408ae679db2e3401fca767ed2b89d9a2b2/src-tauri/src/services/provider/codex_login.rs#L1-L15) · [切换生效范围](https://github.com/farion1231/cc-switch/blob/a3eafa408ae679db2e3401fca767ed2b89d9a2b2/docs/user-manual/en/2-providers/2.2-switch.md#L84-L122)。

CLIProxyAPI 源码：[Codex 登录](https://github.com/router-for-me/CLIProxyAPI/blob/01b24f1f95dc9b309765212c52b25b25e005ff01/sdk/auth/codex.go#L49-L197) · [SIWC 绑定前提](https://github.com/router-for-me/CLIProxyAPI/blob/01b24f1f95dc9b309765212c52b25b25e005ff01/internal/api/handlers/management/oauth_siwc.go#L192-L274) · [上游配置、Key 与模型映射](https://github.com/router-for-me/CLIProxyAPI/blob/01b24f1f95dc9b309765212c52b25b25e005ff01/config.example.yaml#L917-L978) · [凭证文件原子写入](https://github.com/router-for-me/CLIProxyAPI/blob/01b24f1f95dc9b309765212c52b25b25e005ff01/internal/auth/codex/token.go#L45-L95) · [流式协议转换](https://github.com/router-for-me/CLIProxyAPI/blob/01b24f1f95dc9b309765212c52b25b25e005ff01/internal/runtime/executor/openai_compat_executor.go#L359-L545)。两个项目均采用 MIT 许可；若复制实质代码，保留相应版权与许可声明。上游账号的使用范围另看提供方授权。[CC Switch 许可](https://github.com/farion1231/cc-switch/blob/a3eafa408ae679db2e3401fca767ed2b89d9a2b2/LICENSE) · [CLIProxyAPI 许可](https://github.com/router-for-me/CLIProxyAPI/blob/01b24f1f95dc9b309765212c52b25b25e005ff01/LICENSE)。

## 用户会怎么用

沿用「设置 → 模型源 → ＋」，选完类型才展示相应字段。首版可以只有 OpenAI 一个支持网页登录的提供方。

| 入口 | 用户操作 | 保存后的体验 |
| --- | --- | --- |
| ChatGPT 账号 | 点击「使用 ChatGPT 继续」，在系统浏览器选账号、工作区并同意计划用量授权。WorkDay 收到有效回调后展示账号标签和权限状态。 | 读取该账号有权展示的模型，作为独立来源出现在模型选择器。用量归属显示「ChatGPT 计划」。账号失效可重新登录，也可断开。 |
| OpenAI API Key | 沿用已上线的官方地址和密钥输入。 | 显示「OpenAI API 项目计费」。即使名称相似，也与 ChatGPT 计划分别选择。 |
| 自定义服务 | 填名称、Base URL 和访问 Key。可提供「CLIProxyAPI」预设，例如本机服务 `http://127.0.0.1:8317/v1`，实际端口可改。获取模型或手填模型 ID 与显示名。 | 使用代理暴露给客户端的模型名或别名。费用或配额由该服务决定。用户管理代理时仍在代理自己的界面操作。 |

保存和列模型分别显示结果。「验证对话」由用户点击，提示会消耗所选来源的用量。切换默认源作用于新对话；在已有对话中明确换账号时，开始新的底层线程，并让用户决定是否带入旧内容。生成中锁定本轮的账号与模型。额度不足明确显示来源和原因，让用户选择下一步，避免一次订阅请求静默转成 API 计费。

## 为什么 WorkDay 能接，以及要改哪里

当前普通聊天、项目聊天和计划已使用本机 Codex App Server。子进程使用隔离目录，经带随机令牌的回环网关访问 WorkDay；网关构造并约束上游 Responses 请求。现有模型选择通过 `sourceId + modelId` 区分同名项，凭证由 Electron 主进程加密保存。官方 API Key 和自定义 Responses 源已存在，首版可以复用整个聊天入口。[模型源设置](../../src/renderer/settings/settings.tsx) · [源与模型引用](../../src/shared/types.ts) · [App Server 启动与线程绑定](../../src/main/chat/codex-app-server.ts) · [网关](../../src/main/chat/codex-app-server-gateway.ts) · [现行引擎记录](../iterations/2026-11-04-1818-codex-dialog.md)

1. **增加显式认证类型。** 现在主要凭 Base URL 区分官方与兼容源，但官方 API Key 和 ChatGPT 计划会访问同一个官方域名。给来源增加 `authKind`（API Key、OAuth、无鉴权），OAuth 来源再引用本机 `accountId`。保留现有源 ID、模型引用和启停状态。旧备份按原有语义恢复；账号绑定恢复成“需重新登录”。同一邮箱可能对应不同注册或工作区，选账号时用验证后的注册身份，不以邮箱作唯一键。[现行类型](../../src/shared/types.ts) · [备份格式](../../src/main/storage/backup-schema.ts)
2. **由 WorkDay 发起并管理官方授权。** 对符合条件的开源或本地运行应用，OpenAI 已有让用户授权 ChatGPT 计划用量的公开路径。首次用 WorkDay 自己的名称、持久化的安装 host ID 及动态注册身份；先监听回环地址，再开系统浏览器。每次生成独立 state、nonce 和 PKCE S256，匹配回调并用签发的 client ID 换令牌；验签、issuer、audience、过期时间和 nonce 通过，且获得 `chatgpt.tokens.use.direct` 后才允许推理。付费发行或远程托管产品应单独确认适用资格。此处推荐这条官方路线。第三方实现中的固定客户端身份、订阅后端地址和用户全局 CLI 凭证，不作为 WorkDay 的接入依赖。[适用范围](https://developers.openai.com/siwc/token-sharing-open-source) · [官方注册与登录](https://developers.openai.com/siwc/token-sharing-open-source/sign-in)
3. **让主进程按来源供给鉴权。** 发请求前按账号串行刷新，原子替换轮换后的令牌；普通刷新沿用同一绑定，重新绑定另一个账号才改变身份版本、隔离线程并暂停受影响的计划。保留现有本机网关，CLI 继续只拿本轮回环凭证，网关只把 OAuth access token 发给固定的官方推理目的地。刷新、撤销走授权服务的专用端点。在“断开”中停止该账号的新请求、撤销会话并清除本机令牌，远端撤销失败要如实显示。现有 Credentials 的单值上限为 4096 字符，需验证或新增有界的加密 OAuth 记录，覆盖 ID/access/refresh token 的实际长度；公开 IPC、备份和日志只保留非敏感状态。[凭证存储](../../src/main/storage/credentials.ts) · [官方刷新与断开](https://developers.openai.com/siwc/token-sharing-open-source/profiles-and-sessions)
4. **模型发现和“测试连接”要按认证类型实现。** 当前目录解析 `data[].id`，ChatGPT 计划的目录则读取 `models[]`，展示可见项的 `display_name`，发送其 `slug`。当前设置测试发送非流式请求、字符串 input 及 `max_output_tokens`。计划入口要求数组 input、`store:false` 和 `stream:true`，且该预览不支持这个 token 上限字段。改为复用受限的流式文本探测，只有 `response.completed` 才显示成功；列出模型或收到第一段文字都不能判成功。原有两种来源保留各自兼容策略。[目录解析](../../src/main/model-catalog.ts) · [现有连接测试](../../src/main/service.ts) · [OpenAI 模型与推理](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference)
5. **单独验收 WorkDay 工具。** 官方预览的 function/custom 工具有命名空间或 `additional_tools` 约束，而 WorkDay 当前仅放行无 namespace 的 `workday_tool`，并按同一规则检查历史与返回事件。先跑通纯文本；随后在网关做窄范围的双向映射，校验工具名、调用 ID、权限与返回，而非放宽全局白名单。若往返未通过，该来源先标为仅文本；项目工具、Skill、MCP、计划和图片作业按实际能力开放。本地执行的 WorkDay 工具与服务端托管 MCP 是两件事。[WorkDay 工具策略](../../src/main/chat/codex-app-server-policy.ts) · [历史与工具输出筛选](../../src/main/chat/codex-app-server-input.ts) · [官方预览限制](https://developers.openai.com/siwc/token-sharing-open-source/preview-limitations) · [官方 App Server 示例](https://developers.openai.com/siwc/token-sharing-open-source/codex-app-server)

## 分期与验收

| 阶段 | 可交付结果 | 通过条件 |
| --- | --- | --- |
| **第一步：自定义连接** | 给已有自定义源增加 CLIProxyAPI 预设、脱敏配置导入预览，区分“获取模型”和“验证对话”。复用 WorkDay 的模型 ID、显示名字段。 | 用本地模拟代理验证目录、别名、首条流式回复、取消与中途失败。并排配置官方 Key 和代理 Key，请求各用各的凭证；变更代理主机需重新确认并重新填写适用密钥。 |
| **第二步：ChatGPT 登录验证** | 在开发版做浏览器授权 → 模型列表 → 首条文本回复。复用当前 App Server 和 WorkDay 网关。 | 先模拟回调重放、用户取消、账号不匹配、scope 缺失和令牌轮换，再由持有人用自愿授权的合资格测试账号完成端到端。验证重启续聊、额度拒绝和断开；未通过时仍可选现有来源。 |
| **第三步：开放给日常使用** | 确认文本稳定后开放工具往返、多账号选择和计划任务，补齐诊断及备份恢复。 | 同邮箱的两项注册可区分；刷新并发只执行一次；A 的历史、令牌和工具结果不进入 B；中途失败不重复执行工具；断开或恢复备份后计划不会自行改用其他计费来源。 |

自定义源以表单为主，「从配置导入」接受版本化的 WorkDay JSON。下面是一份**拟议格式**。导入预览展示真实目标主机和模型变更，保存时单独填写代理访问 Key。`id` 填代理对客户端公开的模型标识，`name` 只用于 WorkDay 显示。完整 TOML/YAML 的上游密钥、执行命令、环境变量和管理配置不进入导入契约。

```json
{
  "schemaVersion": 1,
  "name": "我的 CLIProxyAPI",
  "protocol": "responses",
  "baseUrl": "http://127.0.0.1:8317/v1",
  "models": [{ "id": "team-chat", "name": "团队聊天" }]
}
```

选择本机 HTTP 可连接用户自己部署的代理。远程新预设优先 HTTPS，兼容存量 HTTP 地址时在移交凭证前明确提示。账号经过验证后才成为活动来源。Claude 等其他厂商的网页登录须分别确认适用的授权方式和协议，已有外部代理可先作为兼容入口。

**立项建议：先通过“外部代理一轮对话”和“ChatGPT 官方登录一轮对话”两个验证点。** 这两项足以决定用户能否用自己的账号或配置开始聊天。内置通用代理、接管机器上的 CLI 配置和自动账号池可留到有明确跨应用需求再评估。
