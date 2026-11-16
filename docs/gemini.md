# Gemini 网页接入

与 ChatGPT 共用扩展和配对流程，无需 Gemini API Key。按[安装说明](installation.md)更新并加载完整扩展，在同一浏览器用户配置登录 `https://gemini.google.com/app`。
管理员发送 `/admin provider gemini` 后正常聊天；`/admin provider chatgpt` 切回，`/mode 工作` 使用 ChatGPT Work，`/mode 本地` 使用 LM Studio。

各网页后台保留独立历史，切回后接续原会话；`/chat new` 创建空白话题，清除新话题的所有网页绑定。`defaultWebProvider: gemini` 只改变之后新建话题的默认后台。

| 能力 | 行为 |
| --- | --- |
| 文字、表格、代码 | 按回复中的顺序回传 |
| 图片问答 | 确认附件加载后提交，支持续聊 |
| 生图、改图 | 读取网站完整尺寸文件，张数与能力由账号决定 |
| 网页模式 | 使用网页当前选择，不映射 `/admin reasoning` |
| 原生 @技能、Gems、Canvas、Deep Research、音视频、Drive 文件 | 未实现专门适配 |

Gemini 依赖前台渲染，任务会激活浏览器和专用标签页，结束后恢复焦点；中途手动切换时尊重用户选择。处理时保持浏览器运行、任务页可见，不编辑它。
完整尺寸图片经网站下载流程读取，浏览器下载目录可能另留文件。技术失败保留诊断；`/task retry` 仅重发已有结果，重新生成需发送新请求。

## 开发验收

```sh
npm run validate:gemini -- --prepare
# 加载输出的隔离验收扩展，再运行：
npm run validate:gemini
```

默认端口 `5149`，可用 `WEB_BRIDGE_PORT` 覆盖；数据目录用 `GEMINI_ACCEPTANCE_ROOT` 指定。
覆盖文字/表格/代码、图片续聊、生图、改图及新话题，报告位于验收目录的 `validation.json`。图片测试要求实际收到图片，网页拒绝不算通过。
使用真实网页及扩展、模拟 QQ 回执，真实 QQ 送达另行验收。通用代码和发行包检查见[扩展开发](extending.md#验证入口)。

## 历史现场验证

以下记录对应 2026-11-07 的工作流，不能代替当前源码复验：

- macOS / Chrome / 修订号 7：真实 QQ 验证文字、看图续聊、生图、改图、切换后台和新话题。两轮 2816 × 1536 JPEG 从 QQ 另存后的字节与桥接结果、原生下载一致；期间有网页拒绝及提交前页面关闭，重新明确发起后完成。
- 修订号 8：修复长生成误判导航超时、列表空项目和供应商回调校验；macOS / Edge 隔离验收通过文字、看图、生图、改图、新话题 5 轮，QQ 为模拟回执。没有据此确认修订号 8 的真实 QQ 送达。
- Windows 登录页、单回复多图、同页连续原图下载及网络中断恢复仍需补充真实验收。

本机证据为 `data/acceptance/gemini-qq/validation.json` 和发布候选工作区 `data/acceptance/edge-0.5.0/gemini/validation.json`，被 Git 忽略，不随发行包提供。
