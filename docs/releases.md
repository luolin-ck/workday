# WorkDay 的 macOS 更新

首次安装从 [GitHub Releases](https://github.com/luolin-ck/workday/releases/latest) 下载对应的 ZIP。Apple 芯片选 arm64，Intel 选 x64。解压后将 WorkDay.app 放入系统或个人的「应用程序」文件夹。0.2.0 之前的版本需要先手动升级一次。当前构建使用临时签名，未经 Apple Developer ID 签名和公证，macOS 可能限制首次打开。

## 在应用里更新

如果 WorkDay 已在「应用程序」里，却仍提示从「应用程序」启动后更新，旧版可能误判了安装位置。这也会导致启动时没有更新提醒。GitHub 上的 0.2.4 至 0.2.6 包含这一判断。遇到此提示时，等当前任务结束，正常退出 WorkDay，手动安装一次 0.2.7 或更高版本，保留原安装位置和用户数据目录。

安装版启动约 4 秒后检查一次，运行中约每 4 小时检查一次。唤醒时会补查。0.2.1 起，在「设置」页右上角或 macOS 的「WorkDay」菜单中选择「检查更新」。仍在使用 0.2.0 时，可点标题栏 WorkDay 手动检查。检查仅向 GitHub 请求对应架构的公开版本清单，GitHub 能看到网络地址和请求信息。无需 GitHub 登录，也不会上传工作区数据。

安装版每次进入「设置」都会静默检查一次，切换设置页签不会重复检查。有新版时，「检查更新」按钮里会出现一个小感叹号。点击按钮可查看版本和更新说明。检查失败时不弹窗，仍可点击按钮手动检查。

在其他页面发现新版或手动检查时，右下角的卡片会显示版本变化和更新要点。长说明可点「查看详情」展开。点「稍后」后，本次运行不再重复提醒该版本，仍可手动检查。点「更新并重启 WorkDay」（旧版为「立即更新」）后，应用会重新查询最新稳定版，下载并验证更新，正常退出后替换并重启。下载持续有进度时没有总时限，连续 90 秒未收到数据会提示重试。开发环境和隔离测试目录不会自动检查或安装。应用目录需可写。若有任务执行中，请在任务结束后重试。

## 选择哪些版本显示使用指南

所有版本都可以在「设置」右上角打开「使用指南」。需要在首次安装或升级后自动介绍模型接入时，在 [version.ts](../src/main/version.ts) 的 `guides` 中加入目标版本与指南名称，例如 `['0.2.11', 'models']`。填写完整版本号，省略标签前缀 `v`。小修版本可以不加，用户仍可手动查看。指南随应用一起打包，不从 GitHub 正文读取内容。

主窗口按当前运行版本判断。打开过的版本在同一本机配置下不再自动提示，跳过中间版本也不会补弹。取消勾选「更新后自动显示新版使用指南」会关闭后续自动提示。重新勾选只影响之后首次打开的指定版本。已读记录和开关保存在本机，不随数据备份迁移。无法保存偏好时保留手动入口。

在隔离环境运行 [指南实窗检查](../scripts/smoke/usage-guide-smoke.cjs) 可以模拟旧版升级、同版重启和两条模型配置流程。

## 维护者发版

1. 在 main 上通过 `npm version X.Y.Z --no-git-tag-version` 更新两个包文件，按[更新说明规范](../AGENTS.md#每次发版的更新说明)编写 `docs/releases/X.Y.Z.md`。第一段写 1 至 3 条摘要，每行最多 21 个字。用空行隔开详情，升级提醒单独一行以「注意：」开头。全文最多 1000 个字符。参考 [0.2.5 示例](releases/0.2.5.md)。运行 `npm run check:release-notes`，修正所有报错并核对实际改动后再提交。
2. 运行类型检查、测试和构建，提交代码和说明。给同一提交打 `vX.Y.Z` 标签，推送 main 与该标签。日常提交跳过发布。若已有标签未触发构建，可用 Actions 的 Run workflow 输入原标签，或向 main 推送首行严格为 `Publish existing tag vX.Y.Z` 的提交。两个入口都会检出该标签的代码。
3. [发布流程](../.github/workflows/release.yml) 在两台不同架构的 macOS 运行器上构建，校验版本、解包及签名。两个架构都会在构建前的发布测试和生成更新包时校验说明，上传前再用客户端读取清单，核对说明与版本文件一致。任一检查失败都会阻止发布。两份 ZIP 和两份清单齐备后，核对 GitHub Release 正文与版本文件。若 GitHub 附加了变更记录或比较链接，执行 `gh release edit vX.Y.Z --notes-file docs/releases/X.Y.Z.md`，再读取正文确认一致。检查 [Actions](https://github.com/luolin-ck/workday/actions) 与 Release 资产。请勿挪动已发布的标签，修复时递增版本。
4. 客户端按 [GitHub 最新版本固定链接](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases) 读取 `WorkDay-mac-<arch>.json`。下载地址由版本及架构在本地拼出，文件名为 `WorkDay-X.Y.Z-mac-<arch>.zip`。开发机可在打包后用 `node scripts/smoke/update-package-smoke.cjs` 验证客户端完整解包路径。

## 更新后保留屏幕录制和日历授权

WorkDay 把快捷键保存在应用包外的 `shortcuts.json`。屏幕录制与日历访问由 macOS 管理。临时签名只标识当前构建，更新后系统可能再次询问。切换到正式签名时也可能需要重新授权一次。后续版本要沿用同一个开发者团队、应用标识和日历助手标识。[Apple 对应用签名身份的说明](https://developer.apple.com/documentation/technotes/tn3127-inside-code-signing-requirements/)

本地打包可在已有 Developer ID Application 签名身份的构建机上设置 `WORKDAY_MAC_TEAM_ID`。当前 GitHub 工作流未接入证书导入，仍使用临时签名。后续启用正式签名时，需要由具备工作流写权限的维护者在两个构建任务中导入证书并把 `WORKDAY_MAC_TEAM_ID` 传给打包步骤。证书和密码只存放在 Actions Secrets。使用受信任的发布标签。不要把证书或密码放进仓库、日志或聊天中。[构建机导入签名证书](https://github.com/Apple-Actions/import-codesign-certs)

两种架构共用团队设置。打包时校验主应用 `local.workday.desktop` 和日历助手 `local.workday.desktop.calendar`。指定团队后，缺证书、团队不匹配或签名失败都会终止打包。未设置团队时沿用临时签名。正式发版后应保留团队设置，证书到期时更换同团队证书。此流程不包含 Apple 公证。

首次验证需要在同一安装路径连续安装两份同团队签名的版本，分别测试主动截图与刷新日历。已授权时应能直接读取，用户拒绝或受系统策略限制时仍以系统设置为准。不要重置系统权限或复制授权数据库。

## 校验与恢复

更新以该仓库的 GitHub Release 为信任来源，核对长度、SHA-256、应用标识、版本、架构、链接范围和 macOS 签名完整性。校验值与安装包来自同一发布，仓库发布权限需要妥善保护。

安装器在应用同卷暂存新版。收到正常退出信号后才替换，保留一份旧应用在同级隐藏目录 `.workday-rollback-<用户数字 ID>.noindex`。新版在报告就绪前退出时会尝试恢复旧版。若 60 秒后新版进程仍在运行但未就绪，保留两份文件，不强制关闭。回滚只涉及应用程序，个人数据和凭证在独立目录。重要数据请另行备份。
