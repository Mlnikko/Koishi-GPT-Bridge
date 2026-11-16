# DeepSeek 网页接入

与其他网页后台共用扩展和配对流程，无需 DeepSeek API Key。按[安装说明](installation.md)更新并加载完整扩展，在同一浏览器用户配置登录 `https://chat.deepseek.com/`。
管理员发送 `/admin provider deepseek` 后正常聊天；`/admin provider chatgpt` 或 `gemini` 切回。各后台历史独立保存，`/chat new` 清除新话题的所有网页绑定。
`defaultWebProvider: deepseek` 只影响之后新建话题；工作模式仍使用 ChatGPT，本地模式仍使用 LM Studio。

| 能力 | 行为 |
| --- | --- |
| 文字、表格、代码 | 按顺序解析最终答案，不回传思考过程 |
| 图片问答与续聊 | 确认附件就绪，使用独立的 DeepSeek 会话 |
| 深度思考、搜索 | 使用网页当前设置，不映射 `/admin reasoning` |
| 生图、改图、`/draw` | 网页不提供生图改图；模板展开为文字，照常提交并回传答复 |
| Work、原生 @技能、文件库、音视频 | 未实现专门适配 |

SVG 代码属于文字回复，不计作生成图片。自动附件通道只接收图片，没有任意文件上传命令。
任务会激活专用标签页，结束后恢复原焦点；中途手动切换时尊重用户选择。处理时不要编辑、刷新或关闭任务页。
发送意图点击前持久化，断线、重载或提交状态不明时不自动重新提交。服务器繁忙明确失败并保留故障页；`/task retry` 只重发已有结果。

## 开发验收

```sh
npm run validate:deepseek -- --prepare
# 加载输出的隔离验收扩展，再运行：
npm run validate:deepseek
# 只验文字路径，报告标为 text-only：
npm run validate:deepseek -- --text-only
```

默认端口 `5150`，可用 `WEB_BRIDGE_PORT` 覆盖；数据目录用 `DEEPSEEK_ACCEPTANCE_ROOT` 指定。
覆盖文字/表格/代码、图片续聊、后台切换、模板提交与新话题，报告为验收目录的 `validation.json`。`/draw` 检查提交与答复，不要求生成图片。
使用真实网页及扩展、模拟 QQ 回执，不能视作真实 QQ 送达。通用检查见[扩展开发](extending.md#验证入口)。

## 历史现场验证

以下为 2026-11-07 的记录，不能代替当前源码复验：

- macOS / Chrome / 修订号 3：文字、表格、代码、切换后台续聊和新话题通过，QQ 为模拟回执；早期图片轮次遇网站附件解析失败和繁忙，保留失败记录。
- macOS / Chrome / 修订号 4：真实 QQ 验证文字、模板请求、图片问答、切换后台续聊及新话题。`/draw` 返回 SVG 代码，属于正常文字回复；开始时两次因残留草稿在提交前停止，处理草稿后明确重新发送通过。
- macOS / Edge / 修订号 4：隔离扩展通过文字、图片续聊、模板提交及新话题 4 轮，QQ 为模拟回执；Windows 登录后网页操作尚未复测。

本机记录在 `data/acceptance/deepseek-live/`（含 text-only 报告与失败轮次）、`data/acceptance/deepseek-qq-20261107/`，以及发布候选工作区 `data/acceptance/edge-0.5.0/deepseek/`，被 Git 忽略，不随发行包提供。
