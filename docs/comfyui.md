# 在 WorkDay 运行本机 ComfyUI 工作流

点击侧栏的「工作流」，默认进入「对话流程」，可按项目只读查看原有的对话流程、版本和节点详情。要编辑 ComfyUI 节点，请切换到「画布」。已有聊天和计划保留原来的绑定。

## 首次使用画布

在「工作流 → 画布」点「安装并启动」。首次安装需要 Apple 芯片和 macOS 14 或更高版本。下载量约 350 MB，视已有缓存和 Python 环境而定。安装期间可切换到其他页面，请保持 WorkDay 运行。完成后自动打开官方节点编辑器，用无需下载模型的「文字色卡」示例开始编辑。再次进入时直接复用本机环境。

WorkDay 会先检查 `127.0.0.1:8188` 上的服务。如果已有 ComfyUI，会直接连接。若端口被其他程序占用，请释放端口后重试。Intel Mac 和较早的 macOS 可以继续使用已有服务。应用不会替换手动配置的运行目录链接。

点击安装才会从 GitHub 和 PyPI 获取固定版本的 ComfyUI、Python 工具和依赖。优先使用本机 Homebrew 的 uv，必要时获取官方 uv 并由它准备 Python 3.12。安装前核对源码、下载的 uv 和[依赖清单](../src/main/comfy/macos-arm64.lock)中的哈希。安装不包含模型和模板素材包。需要完整模板库时可连接自己安装的完整服务。

运行环境位于 WorkDay 数据目录下的 `comfy-local-*`，通过 `comfy-runtime` 链接使用。模型放在链接下的 `ComfyUI/models`。应用升级会保留该目录。若移动过环境或清理过 Python，请先恢复对应目录和解释器。若需重新安装，退出 WorkDay，先备份模型及工作流，确认 `comfy-runtime` 是链接后只将链接改名留存，再重新打开画布。保留原目录直到确认迁移完成。

## 本机和云端

首次使用默认 **仅本机**。打开本机画布、编辑工作流或运行文字色卡都不需要 Comfy 账号。WorkDay 的嵌入画布只连接 `127.0.0.1:8188`，隐藏云端账号、注册和订阅入口。仅在 WorkDay 中调整界面，外部浏览器和 ComfyUI 安装文件不变。模板库可能包含依赖付费节点或本机未安装模型的示例，模板可见不代表能在本机运行。

需要访问 Comfy Cloud 时，点击「画布」或「生图工作流」右上角的地球图标，打开「ComfyUI 网络设置」。

| 设置 | 保存后 |
| --- | --- |
| 仅本机 | 隐藏「打开云端」，拒绝从 WorkDay 打开云服务。 |
| 跟随系统 | 点击「打开云端」时使用系统网络设置。 |
| 本机 HTTP 代理 | 仅为云窗口使用 `127.0.0.1` 上已启动的 HTTP 代理。填写 1 至 65535 的端口，保留 8188 给本机画布。 |

保存不会自动联网。点击「打开云端」才会在独立窗口打开 [Comfy Cloud](https://cloud.comfy.org/)。云窗口没有 WorkDay 的本地接口，不会自动上传本地画布、对话、密钥或工作流。请自行确认在云端提交的素材和操作。窗口使用临时会话，关闭后下次打开需要重新登录。先保存云端编辑并关闭云窗口，再切换网络设置。网络偏好只保存在本机，业务备份不携带。

云服务受官方账号、地区、计费规则和网络连通性限制。云窗口限制站点和新窗口，依赖跳转、弹窗的第三方登录和支付可能不可用。参见[官方云端说明及网络要求](https://docs.comfy.org/zh/get_started/cloud)。本地画布、聊天和定时任务始终走本机服务，开启云窗口不会为它们启用付费节点，也不会更改系统代理或 VPN。

WorkDay 按需启动的服务以离线模式运行，关闭第三方节点和付费 API 节点，模型库使用本机缓存。若复用用户已在 8188 上单独启动的服务，WorkDay 只能限制嵌入页面的请求，该服务及其节点的联网行为仍由其自身配置决定。

## 先试一次文字色卡

1. 先在「工作流 → 画布」完成安装，或启动已有的本机服务。
2. 在普通聊天输入区打开「选择工作流」（初始显示「普通聊天」），选择「ComfyUI → 文字色卡」。输入「晨光」并发送。
3. 聊天中应出现一张 512 × 320 的 PNG 和对应色号。相同文字生成相同颜色。这个示例只用 `EmptyImage` 和 `SaveImage`，无需下载模型或配置聊天 API 密钥。
4. 要定时运行，在「定时任务」的新建或编辑窗口中，打开「固定工作流」下的「选择工作流」，选同一工作流，填写提示词和时间。保存后可用「立即运行」验证，从「运行记录」查看对应聊天。自动执行需要启用计划、保持 WorkDay 运行且电脑唤醒。

## 保存和导入

- 在 **画布** 搭好节点后点「保存工作流」，输入名称，保存当前画布的可执行版本。若要保留布局以便继续编辑，另存一份 ComfyUI 画布文件。
- **导入 API** 可从「画布」或「生图工作流」页选择可信的 ComfyUI API 格式 JSON。每个节点需含 `class_type` 和 `inputs`。普通画布 JSON 需先转换为 API 格式。文件和保存后的工作流各有 2 MB 上限。
- **生图工作流** 列表先显示已保存的版本，内置示例排在末尾。更改名称或节点后重新保存会产生新版本，旧计划仍按原版本执行。同名版本可用短哈希区分。要移除计划正在使用的版本，先为计划改选工作流。
- **在画布中打开** 可从列表或详情进入。先保存当前编辑并关闭自动运行，确认后会在本机 ComfyUI 中创建临时副本。WorkDay 只按已校验的版本加载节点，不会提交运行请求。API 文件不含原始画布布局，节点会重新排布。编辑后点「保存工作流」另存，旧计划仍使用原版本。文字色卡在画布中显示固定颜色，按文字取色仅在聊天和计划执行内置示例时生效。

## 输入与结果

聊天和定时任务都直接向本机 ComfyUI 提交工作流。只使用本次输入的文字或计划的提示词，不附加聊天历史、附件、待办、知识库或工具授权。请自己准备工作流需要的模型。

| 节点的 `inputs` 示例 | 每次运行时的值 |
| --- | --- |
| `"text": "水彩画，{{prompt}}"` | 输入「海边」后得到「水彩画，海边」 |
| `"seed": "{{seed}}"` | 当次运行随机生成的 32 位非负整数 |
| `"filename_prefix": "WorkDay/Art-{{seed}}"` | 在文件名前缀中插入本次运行的同一个种子 |

只替换节点的直接字符串输入。自定义工作流未使用 `{{prompt}}` 时，聊天输入或计划提示词仅作运行备注。用 `SaveImage` 输出 PNG。WorkDay 在聊天中保存文字和最多 6 张图片，预览图也计入上限，每张下载上限为 20 MB。

业务备份包含聊天中已保存的文字和 PNG。请单独保留 API JSON、可编辑画布和模型。备份不复制数据目录中的 `comfy-workflows/`、`comfy-runtime` 软链接或 ComfyUI 安装文件。恢复到新目录后重新配置服务，导入所需工作流，核对计划绑定再启用。使用其他启动方式生成的 PNG 可能在元数据中保存提示词和节点参数，分享前请检查。

## macOS 安装

WorkDay 通过本机 HTTP 连接 [ComfyUI](https://github.com/Comfy-Org/ComfyUI)。ComfyUI v0.48.0 使用 [GNU GPL v3](https://github.com/Comfy-Org/ComfyUI/blob/v0.48.0/LICENSE)，WorkDay 原创代码使用 [MIT 许可](../LICENSE)。模型和前端组件各自遵循其许可。以下步骤仅用于自行管理环境。

已有兼容的本机安装时，可以直接选择下方一种启动方式。新安装可参考[官方手动安装指南](https://docs.comfy.org/installation/manual_install)。下面的示例使用 Git、Python 3.12 和全新的独立目录。完整依赖包含官方模板素材，模型需另行准备。

```sh
root="$HOME/WorkDay-ComfyUI"
mkdir "$root" &&
git clone --depth 1 --branch v0.48.0 https://github.com/Comfy-Org/ComfyUI.git "$root/ComfyUI" &&
python3.12 -m venv "$root/.venv" &&
"$root/.venv/bin/python" -m pip install -r "$root/ComfyUI/requirements.txt"
```

### 手动启动

在终端运行以下命令，保持终端打开。如果安装在其他位置，请调整 `root`。只监听本机，启用离线模式并关闭第三方节点。

```sh
root="$HOME/WorkDay-ComfyUI"
cd "$root/ComfyUI" &&
"$root/.venv/bin/python" main.py --listen 127.0.0.1 --port 8188 \
  --disable-auto-launch --offline --disable-all-custom-nodes \
  --disable-product-tips --disable-metadata
```

打开 [本机服务状态](http://127.0.0.1:8188/system_stats) 应能看到版本和设备信息。返回「画布」点「重试」。手动启动的服务由你管理，可在终端按 Ctrl+C 停止。

### 由 WorkDay 按需启动

安装根目录中必须同时存在 `ComfyUI/main.py` 和 `.venv/bin/python`。在 WorkDay 的实际数据目录创建名为 `comfy-runtime` 的软链接，指向该安装根目录。下例使用 macOS 默认数据目录，若启动 WorkDay 时指定了 `WORKDAY_DATA_DIR`，请在同一个环境中执行或将 `data` 改为对应的绝对路径。

```sh
root="$HOME/WorkDay-ComfyUI"
data="${WORKDAY_DATA_DIR:-$HOME/Library/Application Support/WorkDay}"
test -f "$root/ComfyUI/main.py" && test -x "$root/.venv/bin/python" &&
test -d "$data" && test ! -e "$data/comfy-runtime" && test ! -L "$data/comfy-runtime" &&
ln -s "$root" "$data/comfy-runtime"
```

请先运行一次 WorkDay，确保数据目录已创建。以上命令会保留已有链接。打开画布或运行工作流时，WorkDay 会优先连接 `127.0.0.1:8188` 上已有的 ComfyUI。端口空闲时才通过链接启动本机离线服务。退出 WorkDay 时只关闭它自己启动的进程。

若画布提示连接失败，先检查软链接、Python 环境和 8188 端口。首次启动可能较慢，可稍后点「重试」。若文字色卡成功而自定义工作流失败，检查节点、模型和输入参数。本机离线配置禁用了第三方节点和付费 API 节点。

## 开发验证

在支持的 Mac 上运行 `node scripts/smoke/comfy-setup-smoke.cjs` 检查首次安装引导和失败重试。带 `--install` 时会在独立的临时数据目录实际下载安装并重启，验证画布加载和环境复用，不执行生图或计划。

按 [开发说明](../README.zh-CN.md) 完成构建并配置 Playwright 后，确保本机 8188 端口空闲。在 WorkDay 仓库根目录执行以下命令，按实际安装位置调整路径。

```sh
node scripts/smoke/comfy-network-smoke.cjs
node scripts/smoke/comfy-cloud-smoke.cjs
WORKDAY_COMFY_TEST_RUNTIME="$HOME/WorkDay-ComfyUI" node scripts/smoke/comfy-smoke.cjs
```

测试目录与个人数据隔离。第一项检查设置和窄窗口，第二项使用临时回环代理和模拟网页检查独立云窗口，不会连接真实云服务。第三项从指定目录启动临时服务，用免模型节点检查本机画布、聊天和定时任务。
