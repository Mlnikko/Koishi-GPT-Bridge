# DeepSeek 网页接入

与其他网页后台共用扩展和配对流程，无需 DeepSeek API Key。按[安装说明](installation.md)更新并加载完整扩展，在同一浏览器用户配置登录 `https://chat.deepseek.com/`。
管理员发送 `/admin provider deepseek` 后正常聊天；`/admin provider chatgpt` 或 `gemini` 切回。各后台历史独立保存，`/chat new` 清除新话题的所有网页绑定。
`defaultWebProvider: deepseek` 只影响之后新建话题；工作模式仍使用 ChatGPT。本机模型推理请使用独立插件 `koishi-plugin-lmstudio` 的 `/lm`。

| 能力 | 行为 |
| --- | --- |
| 文字、表格、代码 | 按顺序解析最终答案，不回传思考过程 |
| 图片问答与续聊 | 确认附件就绪，使用独立的 DeepSeek 会话 |
| 深度思考 | `/admin reasoning on\|off\|default`，发送前切换并确认 |
| 模型入口 | `/admin webmodel chat\|reasoner\|default`，对应普通／深度思考开关，不选择 API 模型版本 |
| 智能搜索 | 保持网页当前设置 |
| 绘图请求 | 按普通文字提交并回传答复，DeepSeek 网页可返回说明或代码 |
| Work、原生 @技能、文件库、音视频 | 未实现专门适配 |

SVG 代码属于文字回复，不计作生成图片。自动附件通道只接收图片，没有任意文件上传命令。
任务会激活专用标签页，结束后恢复原焦点；中途手动切换时尊重用户选择。处理时不要编辑、刷新或关闭任务页。
发送意图点击前持久化，断线、重载或提交状态不明时不自动重新提交。服务器繁忙明确失败并保留故障页；`/task retry` 只重发已有结果。

当前网页没有独立模型选择器。`webmodel chat`（也接受 `deepseek-chat`）等同于 `reasoning off`；`webmodel reasoner`（也接受 `deepseek-reasoner`）等同于 `reasoning on`。这些是网页模式别名，不代表指定某个 API 模型或版本，任意模型名称会被拒绝。
选择按后台独立保存，下一条消息生效，已入队任务保持原设置；新话题继承选择并清除历史绑定。`default` 取消插件指定，沿用网页当前状态。应用后、填写消息后分别确认开关，状态不符不提交。
模型与思考设置自工作流修订号 5 起支持。当前开发版修订号为 6，修复长回复中途刷新时的加载计时，需重新导出并重载完整扩展。回复只包含最终答案，智能搜索沿用网页设置。[网页执行期限](runtime.md#网页执行期限)

## 开发验收

```sh
npm run validate:deepseek -- --prepare
# 加载输出的隔离验收扩展，再运行：
npm run validate:deepseek
# 只验文字路径，报告标为 text-only：
npm run validate:deepseek -- --text-only
# 仅验普通／深度思考切换（使用同一验收扩展）：
npm run validate:deepseek -- --settings-only
```

默认端口 `5150`，可用 `WEB_BRIDGE_PORT` 覆盖；数据目录用 `DEEPSEEK_ACCEPTANCE_ROOT` 指定。
覆盖文字、表格、代码、图片续聊、后台切换、文字绘图请求和新话题。报告保存在验收目录的 `validation.json`。
使用真实网页及扩展、模拟 QQ 回执，不能视作真实 QQ 送达。通用检查见[扩展开发](extending.md#验证入口)。

`--settings-only` 通过模型别名和推理命令依次验证 off/on，要求收到实际回复且提交证据中的开关值一致，报告范围为 `settings-only`。这一路径不覆盖图片或真实 QQ。新增切换功能的真实 QQ 验收见下节；历史图片记录不代替切换功能的现场记录。

## 深度思考切换真实 QQ 验收（2026-11-17）

macOS / Chrome、DeepSeek 工作流修订号 5，使用当前开发版插件及新版扩展，所有命令和问题从 QQ Desktop 的机器人私聊发送并核对真实回包。

- `/admin webmodel chat`：提交前确认 `off`，18.9 秒后 QQ 收到正确校验码。
- `/admin reasoning on`：提交前确认 `on`，25.6 秒后 QQ 同时收到上一轮与本轮字符串，验证同一远端会话续聊。
- `/admin webmodel reasoner`：QQ 回执及保存值均确认对应 `on`。
- 切回 Gemini 后，其 `4 Argon` + `high` 仍保留，DeepSeek 的 `on` 独立保存。

两轮推理请求都完成真实 QQ 回传。验收后恢复原 QQ 话题并确认原话题设置未变；实例保留本地开发版链接，原安装包已有备份，未发布 npm。证据位于本机 `data/acceptance/qq-web-settings-20261117/`，不随包分发。本轮不覆盖图片、Edge、Windows 或真实 API 模型版本选择。

## 历史现场验证

以下为 2026-11-07 的记录，不能代替当前源码复验：

- macOS / Chrome / 修订号 3：文字、表格、代码、切换后台续聊和新话题通过，QQ 为模拟回执；早期图片轮次遇网站附件解析失败和繁忙，保留失败记录。
- macOS / Chrome / 修订号 4：真实 QQ 验证文字、模板请求、图片问答、切换后台续聊及新话题。`/draw` 返回 SVG 代码，属于正常文字回复；开始时两次因残留草稿在提交前停止，处理草稿后明确重新发送通过。
- macOS / Edge / 修订号 4：隔离扩展通过文字、图片续聊、模板提交及新话题 4 轮，QQ 为模拟回执；Windows 登录后网页操作尚未复测。

本机记录在 `data/acceptance/deepseek-live/`（含 text-only 报告与失败轮次）、`data/acceptance/deepseek-qq-20261107/`，以及发布候选工作区 `data/acceptance/edge-0.5.0/deepseek/`，被 Git 忽略，不随发行包提供。
