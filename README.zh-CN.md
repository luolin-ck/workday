<h1 align="center">
  <img src="assets/branding/workday-logo.svg" width="72" alt=""><br>
  WorkDay
</h1>

<p align="center">
  <strong>让 AI 从你的待办开始工作</strong><br>
  在 Mac 上选中一条待办，用项目里的资料写方案、查原文。明天打开，接着改。
</p>

<p align="center">
  <strong><a href="https://github.com/luolin-ck/workday/releases/latest">下载 Mac 版</a></strong> ·
  <a href="docs/guide.zh-CN.md">使用指南</a> ·
  <a href="README.md">English</a>
</p>

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/workday/agenda-dark.png">
  <source media="(max-width: 600px)" srcset="docs/images/workday/agenda.png">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/workday/today-dark.png">
  <img src="docs/images/workday/today.png" width="100%" alt="WorkDay 示例日历，下午两点有首页改版评审，对应的待办已带入 AI 输入框">
</picture>

## 把顾客的原话带进评审会

下午两点要评审咖啡店的新首页，顾客的反馈还散在几份访谈稿里。在「准备首页改版评审」旁点 **交给 AI**，请它对照项目里的访谈稿，挑出最该先改的一处。

一位老顾客每周都买同一款豆子，却每次都要重新搜。**首页要不要加个「再买一袋」按钮？**

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/workday/reply-dark.png">
  <source media="(max-width: 600px)" srcset="docs/images/workday/reply.png">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/workday/brief-dark.png">
  <img src="docs/images/workday/brief.png" width="100%" alt="项目对话示例，AI 引用第 3 份访谈，提出复购入口，并建议用加购耗时检验效果">
</picture>

## 让方案经得起追问

**这句话的上下文是什么？** 让 AI 在长篇访谈稿里查找关键词，读一读前后几段。打开对话旁的文件预览，边核对边改稿。

**如果上次买的豆子售罄了呢？** 让两个模型各自出方案，再让它们交换初稿、互相挑错。WorkDay 会把两边的意见汇成一份建议。

**下次改版，还要重讲一遍吗？** 重新打开对话，选过的待办和资料还在。开启自动记忆后，WorkDay 还能把同一项目、同一模型配置下的多次讨论整理成主题文章，下次直接引用。

---

**[下载 WorkDay](https://github.com/luolin-ck/workday/releases/latest)** · 支持 Apple 芯片和 Intel Mac。AI 功能可接入自己的模型服务或 Codex CLI。

工作记录保存在本机。使用 AI 时，相关内容可能发送给所选模型服务商并由其保存。[了解数据如何使用](docs/guide.zh-CN.md#数据与服务边界)

[安装与更新](docs/releases.md) · [从源码运行](docs/guide.zh-CN.md#从源码启动) · [参与贡献](docs/guide.zh-CN.md#源码结构与贡献) · [MIT 许可](LICENSE) · [图标许可](public/lucide-LICENSE.txt)
