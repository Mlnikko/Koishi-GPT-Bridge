# Gemini 网页接入

与 ChatGPT 共用扩展和配对流程，无需 Gemini API Key。按[安装说明](installation.md)更新并加载完整扩展，在同一浏览器用户配置登录 `https://gemini.google.com/app`。
管理员发送 `/admin provider gemini` 后正常聊天；`/admin provider chatgpt` 切回，`/mode 工作` 使用 ChatGPT Work。本机模型推理请使用独立插件 `koishi-plugin-lmstudio` 的 `/lm`。

各网页后台保留独立历史，切回后接续原会话；`/chat new` 创建空白话题，清除新话题的所有网页绑定。`defaultWebProvider: gemini` 只改变之后新建话题的默认后台。

| 能力 | 行为 |
| --- | --- |
| 文字、表格、代码 | 按回复中的顺序回传 |
| 图片问答 | 确认附件加载后提交，支持续聊 |
| 生图、改图 | 读取网站完整尺寸文件，张数与能力由账号决定 |
| 网页模型 | `/admin webmodel 网页模型名称`，按完整模型名称、模式名称或页面标识匹配；`default` 跟随网页 |
| 思考等级 | `/admin reasoning low\|medium\|high\|default`，与模型分别保存 |
| 原生 @技能、Gems、Canvas、Deep Research、音视频、Drive 文件 | 未实现专门适配 |

Gemini 依赖前台渲染，任务会激活浏览器和专用标签页，结束后恢复焦点；中途手动切换时尊重用户选择。处理时保持浏览器运行、任务页可见，不编辑它。
完整尺寸图片经网站下载流程读取，浏览器下载目录可能另留文件。技术失败保留诊断；`/task retry` 仅重发已有结果，重新生成需发送新请求。

模型和思考等级使用当前账号实际菜单，模型不支持该等级、名称不唯一或选项需要升级时会停止并说明原因。模型名称不存在时会列出页面选项。选择在下一条消息生效，已入队任务保持原设置；切换后台、新建话题和重启会保留选择，新话题清除远端历史绑定。
发送前先应用选项，填写消息后再次读回确认，确认失败不提交。`default` 让该选项沿用网页偏好。模型与推理设置自工作流修订号 9 起支持。当前开发版修订号为 10，修复长回复中途刷新时的加载计时，需重新导出并重载完整扩展。[网页执行期限](runtime.md#网页执行期限)

例如：先 `/admin provider gemini`，再 `/admin webmodel 网页上显示的模型名称`、`/admin reasoning high`，之后正常发送消息。

## 开发验收

```sh
npm run validate:gemini -- --prepare
# 加载输出的隔离验收扩展，再运行：
npm run validate:gemini
# 仅验模型与思考等级（使用同一验收扩展；模型填网页实际名称）：
GEMINI_MODEL='网页模型名称' npm run validate:gemini -- --settings-only
```

默认端口 `5149`，可用 `WEB_BRIDGE_PORT` 覆盖；数据目录用 `GEMINI_ACCEPTANCE_ROOT` 指定。
覆盖文字/表格/代码、图片续聊、生图、改图及新话题，报告位于验收目录的 `validation.json`。图片测试要求实际收到图片，网页拒绝不算通过。
使用真实网页及扩展、模拟 QQ 回执，真实 QQ 送达另行验收。通用代码和发行包检查见[扩展开发](extending.md#验证入口)。

`--settings-only` 在所选模型上依次验证 low/high，要求实际收到回复且提交证据中的模型标识、推理程度已确认，报告范围为 `settings-only`。这一路径不覆盖图片或真实 QQ。新增切换功能的真实 QQ 验收见下节；历史图片记录不代替切换功能的现场记录。

## 模型与思考等级真实 QQ 验收（2026-11-17）

macOS / Chrome、Gemini 工作流修订号 9，使用当前开发版插件与重新导出的扩展。所有命令与问题从 QQ Desktop 的机器人私聊发送，答复在 QQ 界面核对，未模拟 QQ 回执。

| 项目 | 提交前确认 | QQ 结果 |
| --- | --- | --- |
| `4 Hydrogen` + `low` | 模型标识和等级一致 | 36.0 秒，正确收到指定校验码 |
| 切到 `4 Argon` + `high` | 模型标识和等级一致，沿用同一网页会话 | 首次续聊请求收到网站拒绝；原样送达 QQ，内容续聊校验未通过 |
| `4 Argon` + `high` 计算复测 | 同一模型、等级和会话 | 42.1 秒，QQ 收到正确结果 `42` |
| 选择锁定的 `4 Carbon` | 账号不支持，未提交 | 14.1 秒，QQ 收到明确错误；没有提交记录，也没有自动降级 |
| 切到 DeepSeek 后再切回 | Gemini 仍保留 `4 Argon` + `high` | QQ 的模型与推理查询均一致 |

核心切换与保护流程通过，保留一次网站内容拒绝，不将该次内容续聊校验计为通过。记录和 QQ 截图位于本机 `data/acceptance/qq-web-settings-20261117/REPORT.md`、`validation.json` 及其 `jobs/` 子目录；该目录不随包分发。本轮没有重新验收图片、Edge、Windows 或 ChatGPT。

## 历史现场验证

以下记录对应 2026-11-07 的工作流，不能代替当前源码复验：

- macOS / Chrome / 修订号 7：真实 QQ 验证文字、看图续聊、生图、改图、切换后台和新话题。两轮 2816 × 1536 JPEG 从 QQ 另存后的字节与桥接结果、原生下载一致；期间有网页拒绝及提交前页面关闭，重新明确发起后完成。
- 修订号 8：修复长生成误判导航超时、列表空项目和供应商回调校验；macOS / Edge 隔离验收通过文字、看图、生图、改图、新话题 5 轮，QQ 为模拟回执。没有据此确认修订号 8 的真实 QQ 送达。
- Windows 登录页、单回复多图、同页连续原图下载及网络中断恢复仍需补充真实验收。

本机证据为 `data/acceptance/gemini-qq/validation.json` 和发布候选工作区 `data/acceptance/edge-0.5.0/gemini/validation.json`，被 Git 忽略，不随发行包提供。
