# Gemini 网页接入

在已[加载配对扩展](installation.md)的浏览器中登录 [Gemini](https://gemini.google.com/app)，由管理员在 QQ 发送 `/admin provider gemini`。各网站的[话题历史和设置](user-guide.md#对话与话题)独立保存。

## 选择模型和思考等级

| 目标 | 管理命令 |
| --- | --- |
| 固定模型 | `/admin webmodel 网页名称`，使用账号菜单中的完整模型名、模式名或页面标识 |
| 调整思考等级 | `/admin reasoning low`、`medium` 或 `high` |
| 恢复网页偏好 | `/admin webmodel default` 和 `/admin reasoning default` 分别取消指定 |

选择从下一条消息生效。发送前会再次核对菜单。找不到模型时查看提示中的可选项，名称不唯一、模型锁定或不支持所选等级时会停止提交。

- 支持文字、表格、代码、看图续聊，以及账号可用的生图和改图。完整尺寸图片经网站下载，浏览器下载目录可能另留一份。
- 任务页会切到前台渲染。处理时请勿编辑、刷新或关闭页面。回复已生成但未送达时，按[取回回复](user-guide.md#取回回复)操作。
- 暂未适配 Gems、Canvas、Deep Research、原生技能、音视频和 Drive 文件。

## 开发验收

以下命令在源码目录运行。先准备隔离扩展，再加载输出的目录。**后续验收会向真实网页发消息并消耗额度，QQ 使用模拟回执。**

```sh
npm run validate:gemini -- --prepare
# 加载验收扩展后，按需选择一项
npm run validate:gemini
GEMINI_MODEL='网页模型名称' npm run validate:gemini -- --settings-only
```

常规验收检查文字、表格、代码、切换后台后看图续聊、生图、改图和新话题。生图和改图须收到不同图片。`--settings-only` 只核对指定模型的 low、high 两轮回复和提交记录。

默认端口 `5149`，报告写入 `data/acceptance/gemini-live/validation.json`。可用 `WEB_BRIDGE_PORT` 和 `GEMINI_ACCEPTANCE_ROOT` 覆盖端口和目录，准备与运行时保持一致。[通用验证说明](extending.md#验证入口)

## 模型与思考等级真实 QQ 验收（2026-11-17）

macOS Chrome 修订号 9 通过模型和等级切换、锁定模型拦截、跨站设置保留。一次续聊被网站拒绝，QQ 收到拒绝说明，计算复测成功。该轮未重测图片。

## 历史现场验证

以下为 macOS 旧版记录，未覆盖当前版本或 Windows。

| 日期 | 环境 | 结果及限制 |
| --- | --- | --- |
| 2026-11-07 | Chrome，修订号 7，真实 QQ | 文字、看图、生图、改图和话题切换通过，两张另存原图与下载文件字节一致 |
| 2026-11-07 | Edge，修订号 8，模拟 QQ | 文字、看图、生图、改图和新话题通过 |

[查看旧版验收详情](https://github.com/Mlnikko/Koishi-GPT-Bridge/blob/v0.8.0/docs/gemini.md)
