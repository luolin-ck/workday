# 工程结构

文件先按 Electron 进程边界划分，再按功能归类。修改一个功能时，从对应模块查找实现、资源和测试；不要为了把同名文件集中在一起而跨越主进程与渲染进程边界。

## 源码入口

| 目录 | 职责 |
| --- | --- |
| [`src/main/`](../src/main/) | Electron 主进程：系统能力、持久化、模型请求和受限执行器 |
| [`src/preload/`](../src/preload/) | 主进程与界面之间的桥接入口 |
| [`src/renderer/`](../src/renderer/) | React 页面、交互、主题及界面素材 |
| [`src/shared/`](../src/shared/) | 两个进程共用的类型、协议与日期规则 |
| [`native/`](../native/) | macOS Swift 辅助程序源码；构建时在这里生成可执行文件 |

`src/main/index.ts` 保留应用启动入口，`src/main/service.ts` 保留服务编排；`schemas.ts`、`validation.ts`、`network.ts` 保留跨模块校验和网络边界。`src/main/keychain-access.ts` 涉及路径身份校验，继续保留在原位置。`src/preload/index.ts`、`src/renderer/main.tsx` 和 `src/renderer/style.css` 也保持稳定入口。

## 功能归类

| 功能 | 主进程 | 界面与资源 |
| --- | --- | --- |
| Skill | [`src/main/skill/`](../src/main/skill/)：Skill 运行时，`capability/` 保存创建和导入规则 | [Skill 详情](../src/renderer/skill/SkillDetail.tsx) |
| MCP | [`src/main/mcp/`](../src/main/mcp/)：连接与调用，`capability/` 保存创建和导入规则 | [插件管理页面](../src/renderer/plugin/plugins.tsx)中的 MCP 页签和连接授权 |
| Plugin | [`src/main/plugin/`](../src/main/plugin/)：组件包解析、迁移与 `capability/` 规则；包解析也服务于 Skill 导入 | [`src/renderer/plugin/`](../src/renderer/plugin/) 中的三类组件管理页面、Plugin 详情与试用 |
| 平台管理 | [`src/main/platform/`](../src/main/platform/)：三类组件共用的创作会话、私有能力注册、描述与副本识别 | [`src/renderer/shared/`](../src/renderer/shared/) 中的材料、预览及组件图标 |
| 快速打开 | 仅使用已有状态中的标题和元数据 | [搜索索引](../src/renderer/shared/quick-results.ts)、[页面目录](../src/renderer/shared/navigation.ts)、[键盘与分页](../src/renderer/shared/QuickOpen.tsx) |
| 对话 | [`src/main/chat/`](../src/main/chat/)：[本地附件续读](../src/main/chat/local-attachments.ts)、[媒体转换](../src/main/chat/local-media.ts)、协议、中断与消息统计 | [`src/renderer/chat/`](../src/renderer/chat/)：消息、输入、上下文选择与快捷命令 |
| 项目 | [`src/main/projects/`](../src/main/projects/)：GitHub、检出目录、[文本分段与搜索](../src/main/projects/project-text.ts)和修改提案 | [`src/renderer/projects/`](../src/renderer/projects/)：项目页面和侧栏 |
| [截图与长截图](screenshots.md) | [桌面取帧、拼接和网页捕获](../src/main/screenshots/)及[独立窗口桥接](../src/preload/screenshots.ts) | [截图菜单、对话渲染和预览](../src/renderer/screenshots/)共用[截图协议](../src/shared/screenshots.ts) |
| 对话浏览器 | [页面宿主与文件预览](../src/main/browser/)负责标签、[本机文件预览](../src/main/browser/disk-preview.ts)和操作权限。预览和附件共用[文件身份校验](../src/main/local-file.ts)。[Cowork 浏览器工具](../src/main/cowork/browser-tool.ts)按需在当前对话打开并绑定标签，接管、切换或本轮结束即停止操作 | [右侧分栏](../src/renderer/projects/ProjectBrowser.tsx)管理标签、导航和原生页面位置。[消息内容](../src/renderer/chat/ChatMessageContent.tsx)提供链接与附件入口。两端共用[浏览器协议](../src/shared/browser.ts) |
| 日历与计划 | [`src/main/calendar/`](../src/main/calendar/)：节假日、会议、提醒及天气服务。[执行记录](../src/main/calendar/schedule-runs.ts)与[时间点计算](../src/shared/dates.ts)由调度器在事务内写入结果 | [日历、日程与计划](../src/renderer/calendar/)、[天气界面](../src/renderer/weather/weather.tsx)和[天气图标](../src/renderer/weather/weather-art.tsx) |
| 手机查询 | [本机授权与连接](../src/main/mobile/link.ts)、[消息校验](../src/main/mobile/packet.ts)、[待办摘要](../src/main/mobile/answer.ts) | [连接设置](../src/renderer/settings/MobileLink.tsx)和[本机命令类型](../src/shared/mobile.ts) |
| 媒体 | [`src/main/media/`](../src/main/media/)：生图和媒体备份 | 展示复用对话模块 |
| 存储 | [`src/main/storage/`](../src/main/storage/)：数据库、凭证存储及备份校验。[草稿加密存储](../src/main/storage/composer-vault.ts)独立于业务备份 | 设置页面在 [`src/renderer/settings/`](../src/renderer/settings/) |
| 知识库 | [主题归并与写作](../src/main/knowledge/articles.ts)、[项目总结留存](../src/main/knowledge/project-summaries.ts)、[经验核验](../src/main/cowork/knowledge-distillation.ts)、[资料导入与分类](../src/main/knowledge/)、[对话指令](../src/shared/reference-request.ts)及主进程服务编排 | [`src/renderer/knowledge/`](../src/renderer/knowledge/) |

通用界面组件、图标、主题和外观存储放在 `src/renderer/shared/`。[空态场景](../src/renderer/shared/art.tsx)、[组件徽章](../src/renderer/shared/ComponentIcon.tsx)和[窗口品牌标识](../src/renderer/shared/workday-mark.tsx)均为内联 SVG。空态用 `.art-plane`、`.art-face`、`.art-line` 和 `.art-ink` 表现层次，与徽章及天气共用 `.art-accent` 和 `.art-accent-soft`，详见[图层样式](theming.md#保留在-css--素材中的部分)。[品牌资源](../assets/branding/)保留独立 SVG、正式 PNG、macOS 应用图标和菜单栏模板。

平台内置规则随构建交付，不作为用户插件展示。详见[平台能力](platform-capabilities.md)。

## 脚本与测试

| 目录 | 用途 |
| --- | --- |
| [`scripts/build/`](../scripts/build/) | 编译原生辅助程序、复制平台规则等构建步骤 |
| [`scripts/release/`](../scripts/release/) | [GitHub 发版](releases.md)、macOS 打包与构建归档。主进程[检查与安装](../src/main/updates/)，标题栏展示[更新卡片](../src/renderer/shared/UpdateMenu.tsx) |
| [`scripts/fixtures/`](../scripts/fixtures/) | 隔离 Electron 启动器、模型及场景夹具；MCP 模拟服务在 `mcp/` |
| [`scripts/smoke/`](../scripts/smoke/) | 功能烟测；Skill、Plugin 专项在各自子目录 |
| [`scripts/browser/`](../scripts/browser/) | 浏览器验收入口；Plugin 专项在 `plugin/` |
| [`scripts/tools/`](../scripts/tools/) | 示例数据、组件迁移准备和天气检查工具 |
| [`tests/`](../tests/) | 按 `skill/`、`plugin/`、`platform/`、`chat/`、`projects/`、`calendar/`、`mobile/`、`weather/`、`appearance/`、`core/`、`tooling/` 分类 |
| [`tests/fixtures/`](../tests/fixtures/) | 跨测试共用的非秘密夹具，保持统一位置 |

从项目根目录运行常用命令：

```sh
npm run typecheck
npm test -- tests/skill/skill-runtime.test.ts
npm run build
npm run smoke
```

`npm run build` 先清理 `dist/`，再构建原生程序、主进程、规则资源和界面。测试文件中的目录定位、脚本入口和打包资源路径应与模块迁移同步更新。Electron 验收使用独立 `WORKDAY_DATA_DIR` 和 `scripts/fixtures/electron-fixture-launch.cjs`，不能使用个人数据。打包、安装及回滚约定见 [AGENTS.md](../AGENTS.md)。

## 派生产物与文档

- `dist/`：构建产物，主进程规则保留与源码对应的功能目录；不要手工修改。
- `release/`：应用包与回滚归档；调整源码目录不会自动更新正式应用。
- `test-data/`：本地隔离验证数据；`test-results/`：验证日志；`output/playwright/`：界面截图和烟测结果。
- `docs/`：维护中的工程说明；`docs/iterations/`：按实际时间记录的迭代历史，旧记录中的路径保留历史含义。
- [移动端跨网络控制方案](design/mobile-remote-control-plan.md)与[离线交互演示](design/mobile-remote-control-demo.html)记录了远期的多端控制设计。当前仅开放[单项目待办查询](guide.zh-CN.md#贾维斯手机查询)。

目录归类不改变运行期用户数据位置，也不移动或清理个人文件、安装组件和凭证。新增文件按实际职责放入现有模块；多模块共用代码才进入公共目录，避免重新堆回根目录。

## Cowork 与 Harness

- `src/shared/cowork.ts`：可移植图定义、固定版本引用、工作进度与产物投影。
- `src/shared/model-capability.ts`：显式工具策略与按模型源版本记录的能力观测。
- `src/main/chat/model-*.ts`：直接 Responses / Chat Completions 适配、完整流与工具批次验证。
- `src/main/cowork/`：业务无关 AgentLoop / GraphRunner、宿主工作协调、图版本管理、工具声明与受管产物服务。
- `src/main/skill/skill-registry.ts` 与 `skill-session.ts`：分层包发现、精确身份、任务内授权、首轮加载门禁和角色历史；复用既有受限资源读取。
- [`src/renderer/harness/`](../src/renderer/harness/) 在「工作流」中提供只读目录、版本与节点详情。聊天和定时任务通过同一选择器绑定已发布的对话流程。`src/renderer/chat/useSkillCatalog.ts` 为输入区提供当前项目的 Skill 目录。
- `src/main/service.ts`：业务范围、权限、IPC、模型源、定时执行和备份接线；执行模型不依赖 Codex。

详见 [Cowork 与 Harness](cowork.md)。
