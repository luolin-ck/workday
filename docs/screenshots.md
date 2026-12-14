# WorkDay 截图与长截图

## 选择截图方式

在 Mac 上保持 WorkDay 运行，按 **⌘⇧A** 即可框选。点击窗口左上角的 **WorkDay** 可选择下列五种截图方式。右键点击 macOS 菜单栏的 WorkDay 图标也可选择「区域截图」或「滚动截图」。

| 方式 | 适用场景 | 操作 |
| --- | --- | --- |
| 区域截图 | 桌面上的一部分 | 按 ⌘⇧A，在同一块屏幕上拖动框选，松开后原地调整或标注 |
| 滚动截图 | 其他应用的长列表、文章、聊天记录 | 框选后手动向下滚动，WorkDay 自动拼接。在 WorkDay 里可按 ⌘⇧L |
| WorkDay 窗口 | 当前可见的应用界面 | 选择后直接预览 |
| 网页长截图 | 项目对话里打开的网页 | 让内嵌浏览器保持可见，等当前 HTTP 或 HTTPS 页面加载完成，再截取整页 |
| 对话长截图 | 从头到尾已渲染的对话 | 打开有消息的对话。截图会跳过输入框、操作按钮和外部图片，不改变阅读位置 |

以上为默认按键。在「设置 → 系统 → 快捷键」点击当前按键，再按下新组合即可保存。按 Esc 取消录入，「恢复默认」会重置全部三项。快捷键仅保存在本机。

区域截图在 macOS 正式版启动时注册为全局快捷键，退出后释放。如果菜单提示按键冲突，可在设置中换一组，或先在其他应用中释放该组合键，再点击窗口顶部的 WorkDay 重试。滚动截图和快速打开仅作用于 WorkDay 主界面。使用默认按键时，主界面也支持用 Ctrl 替代 ⌘。

桌面两种截图需要 macOS 屏幕录制权限。如果收到提示，到「系统设置 → 隐私与安全性 → 屏幕与系统音频录制」中允许 WorkDay，然后退出并重新打开。应用内三种截图无需此权限。

## 框选与标注

打开区域截图时，WorkDay 先在内存里定格鼠标所在显示器的工作区域。光标旁的放大镜帮助对齐像素。框选尺寸以实际导出的像素计算，Retina 屏幕上可能大于鼠标移动的距离。

- 拖动选区内部移动范围，拖动四角或边上的圆点调整大小。右键清除当前选区及标注，Esc 退出。
- 工具栏支持矩形、椭圆、箭头、画笔、马赛克、文字。单击工具后可调粗细及颜色，再次单击同一工具可回到移动模式。文字输入时按回车确认，Shift + 回车换行。
- 用 ⌘Z 撤销、⌘⇧Z 重做。按 ⌘S 保存 PNG，点蓝色对勾、按回车或 ⌘C 复制。未启用标注工具时，也可以双击选区复制。
- 需要长图时，在添加标注前点工具栏的「滚动截图」。如果已有标注，请先撤销。开始滚动后会重新读取实时画面，跟踪条留在选区外。

## 怎样把长图拼完整

1. 在内容起点框选正文，避开固定导航、视频、悬浮按钮和会刷新的区域。选区至少 96 × 96，在上方或下方预留 60 个逻辑像素让工具栏显示。
2. 等工具栏显示首帧高度，把鼠标放进选区。每次向下滚动约选区高度的三分之一到一半，等高度增加后继续。相邻画面需要有可辨认的重叠内容。
3. 看到「未对齐」时，稍微往回滚，找回上一段内容，再缓慢向下。长段空白或高度重复的表格可能无法匹配。此时可点「完成」保留已拼好的部分，再分段截图。
4. 到达末尾后点「完成」。预览里可选「全图」或「适宽」检查接缝。按 ⌘C 复制，按 ⌘S 保存 PNG。按 Esc 退出。

WorkDay 在本机处理截图。桌面模式从显示器画面裁出选区，滚动模式在拼接期间持续取帧。请先收起可能遮挡目标的通知。截图功能不会自动上传图片、写入剪贴板或保存到文件。保存或分享前，请检查画面中的个人信息。

## 边界与排查

- 桌面滚动只支持向下，最长 90 秒，最多 100 帧。单帧不超过 1200 万像素。达到限制时请检查预览是否包含末段。
- 成图宽度上限 8192 像素，高度上限 30000 像素，总计最多 3200 万像素。标注导出、网页与对话的 PNG 输入上限 64 MiB。超限时可缩小范围或分段截图。
- 网页长截图读取已经排版的页面。无限加载列表、懒加载图片、独立滚动面板可能无法全部展开，可先浏览以加载内容，或框选该面板用滚动截图。切换标签、导航或已有调试器占用时请在页面稳定后重试。
- 对话长截图只包含当前已渲染的消息。遇到未加载的历史内容或需保留外部图片时，可改用滚动截图。

## 开源选型

以下是调研时 GitHub 上显示的约数，Star 数会变化。前三项是滚动截图产品，后两项分别用于比较整页截取方案和选择对话渲染库。

| 项目 | Star | 能力与许可 | 在 WorkDay 中的用途 |
| --- | ---: | --- | --- |
| [ShareX](https://github.com/ShareX/ShareX) | 42.2k | Windows 截图工具，提供[滚动截图](https://getsharex.com/docs/scrolling-screenshot)，GPL-3.0 | 参考选区、滚动和检查成图的交互 |
| [Snow Shot](https://github.com/mg-chao/snow-shot) | 8.7k | 支持 macOS 和 Windows 滚动截图，[组件分别授权](https://github.com/mg-chao/snow-shot/blob/main/LICENSE.md)，截图及图像模块使用 GPL-3.0-or-later | 参考跨应用截图流程 |
| [eSearch](https://github.com/xushengfeng/eSearch) | 7.6k | 支持多方向滚动截图，GPL-3.0 | 参考手动滚动操作，本版专注垂直向下拼接 |
| [Puppeteer](https://github.com/puppeteer/puppeteer) | 96k | [fullPage 截图](https://pptr.dev/api/puppeteer.screenshotoptions)，Apache-2.0 | 参考整页捕获方式，复用 WorkDay 自带的 Chromium |
| [html-to-image](https://github.com/bubkoo/html-to-image) | 7.3k | 将 DOM 渲染为图片，MIT | 引入 1.11.13，按需加载，用于对话长截图。[许可副本](../public/html-to-image-LICENSE.txt) |

WorkDay 沿用 MIT 许可。桌面模式通过 [Electron desktopCapturer](https://www.electronjs.org/docs/latest/api/desktop-capturer) 取帧，使用项目内编写的[重叠匹配与拼接算法](../src/main/screenshots/stitch.ts)。前三个项目只用于产品调研，未复制其代码。用户手动滚动，应用无需模拟系统滚轮事件。

[网页模式](../src/main/screenshots/page.ts)通过 [Electron debugger](https://www.electronjs.org/docs/latest/api/debugger) 对当前页面调用 [Page.captureScreenshot](https://chromedevtools.github.io/devtools-protocol/tot/Page/#method-captureScreenshot)，使用 captureBeyondViewport 覆盖视口外内容，无需新开浏览器或远程调试端口。[对话模式](../src/renderer/screenshots/chat.ts)在渲染层复制消息布局，限制资源类型并阻止额外的网络读取。
