# WorkDay 的 macOS 更新

首次安装从 [GitHub Releases](https://github.com/luolin-ck/workday/releases/latest) 下载对应的 ZIP。Apple 芯片选 arm64，Intel 选 x64。解压后将 WorkDay.app 放入系统或个人的「应用程序」文件夹。0.2.0 之前的版本需要先手动升级一次。当前构建使用临时签名，未经 Apple Developer ID 签名和公证，macOS 可能限制首次打开。

## 在应用里更新

安装版启动约 4 秒后检查一次，运行中约每 4 小时检查一次。唤醒时会补查。0.2.1 起，在「设置」页右上角或 macOS 的「WorkDay」菜单中选择「检查更新」。仍在使用 0.2.0 时，可点标题栏 WorkDay 手动检查。检查仅向 GitHub 请求对应架构的公开版本清单，GitHub 能看到网络地址和请求信息。无需 GitHub 登录，也不会上传工作区数据。

发现新版会从窗口右下角浮出更新卡片。点「稍后」可收起，本次运行不再重复提醒该版本。随时可以手动检查并重新打开。「立即更新」重新查询最新稳定版，下载并验证更新，正常退出后替换并重启。下载持续有进度时没有总时限，连续 90 秒未收到数据会提示重试。开发环境和隔离测试目录不会自动检查或安装。应用目录需可写。若有任务执行中，请在任务结束后重试。

## 维护者发版

1. 在 main 上通过 `npm version X.Y.Z --no-git-tag-version` 更新两个包文件，在 `docs/releases/X.Y.Z.md` 写面向用户的说明。更新卡片展示前 1000 个字符的纯文本。
2. 运行类型检查、测试和构建，提交代码和说明。给同一提交打 `vX.Y.Z` 标签，推送 main 与该标签。日常提交跳过发布。若已有标签未触发构建，可用 Actions 的 Run workflow 输入原标签，或向 main 推送首行严格为 `Publish existing tag vX.Y.Z` 的提交。两个入口都会检出该标签的代码。
3. [发布流程](../.github/workflows/release.yml) 在两台不同架构的 macOS 运行器上构建，校验版本、解包及签名。两份 ZIP 和两份清单齐备才发布。检查 [Actions](https://github.com/luolin-ck/workday/actions) 与 Release 资产。请勿挪动已发布的标签，修复时递增版本。
4. 客户端按 [GitHub 最新版本固定链接](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases) 读取 `WorkDay-mac-<arch>.json`。下载地址由版本及架构在本地拼出，文件名为 `WorkDay-X.Y.Z-mac-<arch>.zip`。开发机可在打包后用 `node scripts/smoke/update-package-smoke.cjs` 验证客户端完整解包路径。

## 校验与恢复

更新以该仓库的 GitHub Release 为信任来源，核对长度、SHA-256、应用标识、版本、架构、链接范围和 macOS 签名完整性。校验值与安装包来自同一发布，仓库发布权限需要妥善保护。

安装器在应用同卷暂存新版。收到正常退出信号后才替换，保留一份旧应用在同级隐藏目录 `.workday-rollback-<用户数字 ID>.noindex`。新版在报告就绪前退出时会尝试恢复旧版。若 60 秒后新版进程仍在运行但未就绪，保留两份文件，不强制关闭。回滚只涉及应用程序，个人数据和凭证在独立目录。重要数据请另行备份。
