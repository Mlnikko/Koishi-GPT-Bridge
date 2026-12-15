# DeepSeek 网页接入

在已[加载配对扩展](installation.md)的浏览器中登录 [DeepSeek](https://chat.deepseek.com/)，由管理员在 QQ 发送 `/admin provider deepseek`。各网站的[话题历史和设置](user-guide.md#对话与话题)独立保存。

## 切换深度思考

两列命令控制同一个网页开关，任选一列即可。网页没有独立的 API 模型版本选择器。

| 目标 | 推理命令 | 等效命令 |
| --- | --- | --- |
| 普通对话 | `/admin reasoning off` | `/admin webmodel chat` |
| 深度思考 | `/admin reasoning on` | `/admin webmodel reasoner` |
| 跟随网页 | `/admin reasoning default` | `/admin webmodel default` |

也接受 `deepseek-chat` 和 `deepseek-reasoner`。选择从下一条消息生效，智能搜索沿用网页设置。发送前无法确认指定开关时会停止提交。

- 支持文字、表格、代码和看图续聊。只回传最终答案，省略思考过程。
- 绘图请求按文字提交。网页可能返回说明或 SVG 代码，主桥按文字回传。附件仅支持图片，暂未适配原生技能、文件库和音视频。
- 任务页会切到前台，请勿编辑、刷新或关闭。服务器繁忙时会保留故障页，断线或提交状态不明时不会自动再发。[如何取回已有回复](user-guide.md#取回回复)

## 开发验收

在源码目录准备隔离扩展，再加载输出的目录。**后续验收会向真实网页发消息并消耗额度，QQ 使用模拟回执。**

```sh
npm run validate:deepseek -- --prepare
# 加载验收扩展后，按需选择一项
npm run validate:deepseek
npm run validate:deepseek -- --text-only
npm run validate:deepseek -- --settings-only
```

常规验收检查文字、表格、代码、切换后台后看图续聊、绘图请求的文字回复和新话题。`--text-only` 跳过图片，`--settings-only` 只核对 off、on 两轮回复及提交记录。

默认端口 `5150`，报告写入 `data/acceptance/deepseek-live/validation.json`。可用 `WEB_BRIDGE_PORT` 和 `DEEPSEEK_ACCEPTANCE_ROOT` 覆盖端口和目录，准备与运行时保持一致。[通用验证说明](extending.md#验证入口)

## 深度思考切换真实 QQ 验收（2026-11-17）

macOS Chrome 修订号 5 通过普通对话、深度思考续聊、模式别名和跨站设置保留。两轮均在 QQ 私聊核对回复，未重测图片。

## 历史现场验证

以下为 macOS 旧版记录，未覆盖当前版本或 Windows。

| 日期 | 环境 | 结果及限制 |
| --- | --- | --- |
| 2026-11-07 | Chrome，修订号 4，真实 QQ | 清理残留草稿后重新发起，文字、图片问答、续聊和新话题通过。绘图请求返回 SVG 代码 |
| 2026-11-07 | Chrome 修订号 3、Edge 修订号 4，模拟 QQ | Chrome 图片测试遇到解析失败和繁忙。Edge 文字、图片续聊、模板和新话题通过 |

[查看旧版验收详情](https://github.com/Mlnikko/Koishi-GPT-Bridge/blob/v0.8.0/docs/deepseek.md)
