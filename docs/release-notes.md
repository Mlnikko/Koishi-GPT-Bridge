# 更新记录

[安装与升级](installation.md#更新插件与扩展) · [当前命令](commands.md) · [0.8.0 及更早版本的完整记录](https://github.com/Mlnikko/Koishi-GPT-Bridge/blob/v0.8.0/docs/release-notes.md)

## 0.8.1 · ChatGPT 统一输入框与多站点并行

**主桥和浏览器扩展须一起更新。** 先备份数据，升级主桥并重启实例。刷新控制台，重新获取配对 ZIP，覆盖原目录并重载扩展。即使本地测试包也显示 0.8.1，仍需替换。缺少统一输入框支持的旧扩展无法领取 ChatGPT 任务。[升级与迁移](installation.md#更新插件与扩展)

### ChatGPT 话题、技能与模型

- 移除 `/mode` 和 `/bridge.mode`。直接在当前话题用 `/skill 名称` 选择网页技能，`/skill off` 关闭。技能和普通消息沿用同一段对话。
- 旧话题迁至 v3。原选中分支保留编号，另一分支有历史或设置时拆成独立话题。`/task` 和 `/task retry` 按原分支查找任务。
- 未指定强度的聊天话题默认使用即时。旧工作分支未设置时继续跟随网页，数字档位需重新选择。用 `/admin reasoning default` 跟随网页，`instant` 清除固定模型并恢复即时。
- 支持 `/admin webmodel` 固定主列表模型，新增 `light`、`max` 档。发送前核对实际选择。新任务页误入 Codex 空白首页时，扩展尝试切回 ChatGPT，无法确认原会话时停止提交。[模型与推理设置](user-guide.md#推理设置回复与恢复)

### QQ 命令与回复

- 指令经 Koishi 原生权限与前缀检查，短名冲突时交给其他插件。旧菜单和权限配置请改用 `/bridge.chat.new`、`/bridge.task.stop` 等[完整名称](commands.md)。
- 修复群内仅提及昵称、使用自定义前缀或图片位于命令前时可能误发网页的问题。
- 长回复达到 QQ 发送额度前会提示用 `/task retry 编号` 续取。接收确认和进度提示也计入额度。合并相邻正文，减少长列表超过 200 个片段造成的回传失败。

### 浏览器扩展与插件接口

- 新增[一键导出 ChatGPT 资料空间图片](user-guide.md#一键导出-chatgpt-资料空间图片)。默认保留源图。勾选回收站选项后，扩展会在选图后和确认前复核下载。
- 不同网站可并行处理，同站任务仍排队。旧扩展未声明并行能力时按顺序处理。三站发送前均复核取消状态、提交记录和截止时间。
- 启动失败释放端口，拒绝重复接管在用的任务目录。热重载后，迟到回执不会覆盖新进度。
- 控制台改用 ZIP 下载或保存，移除旧的 `chatgpt-bridge/export-extension`。
- `web.run` 调用 ChatGPT 可直接传 `skill`，模式填 `chat` 或省略，停用 `work` 和数字档位。修复续聊编号传递和排队超时。新增 `canAccess`、`images.keyFor` 与生图事件声明，`tasks.current` 和旧别名返回独立快照。[开发指南](extending.md)

## 0.8.0 · 2026-12-09

- 切换话题改用 `/chat 编号`，创建时用 `/chat new 名称` 命名。移除 `/chat use`、`/chat rename` 和 `/notify`。过程通知改由 `notifyProgress` 控制，默认关闭。
- 帮助入口改为 `/bridge.help`。菜单分类 `resource` 改为 `chat`，移除 `preference`。取回回复用 `/task retry [编号]`。
- 本地模型和 QQ 按钮菜单改用[独立插件](installation.md#安装配套插件)。移除群友模式、内置图片抽卡、生图工作台和自然语言图片路由。旧配置中 `lmStudio*`、`groupFriend*` 和 `helpBanner` 会被忽略。
- 升级前请先备份并处理会话文件中的 `mode: 'local'` 记录，旧本地任务目录仍保留。[本地模型迁移](installation.md#安装本地模型插件)
- 开放 `ctx.chatgptBridge` 服务，修复跨插件超时与生图事件联动，简化控制台扩展安装。

## 0.7.1 · 2026-12-08

统一配置键和默认数据目录为 `chatgpt-bridge`，移除 v1 会话自动迁移和 `/backend`。原目录为 `data/codex-image-local` 时，请[指定或迁移数据目录](installation.md#数据目录与迁移)。新增类型声明，收紧媒体下载与网页回调校验。

## 0.7.0 · 2026-12-08

拆出 LM Studio 和 Danbooru 插件。支持 ChatGPT 网页参考图回传、QQ 群图片文件及引用，改进与其他 Koishi 命令的共存。

## 0.6.0 · 2026-11-26

群画廊和 QQ 趣味抽图拆为子插件。修复网页配图、任务取消、恢复后重复提交和回执丢失问题。Gemini 与 DeepSeek 分开计算页面加载和生成等待时间。

旧版资料见[安装与迁移](https://github.com/Mlnikko/Koishi-GPT-Bridge/blob/v0.6.0/docs/installation.md#安装群画廊和-qq-趣味抽图)、[每日冻梨](https://github.com/Mlnikko/Koishi-GPT-Bridge/blob/v0.6.0/docs/commands.md#每日冻梨)、[Coser 盲盒](https://github.com/Mlnikko/Koishi-GPT-Bridge/blob/v0.6.0/docs/commands.md#coser-盲盒)和[可选服务配置](https://github.com/Mlnikko/Koishi-GPT-Bridge/blob/v0.6.0/docs/operations.md#可选服务配置)。

## 0.5.4 · 2026-11-18

支持自动启动和后备浏览器，修复 ChatGPT 长对话或窗口最小化时的提交误判。

## 0.5.3 · 2026-11-17

新增 Gemini 与 DeepSeek 网页模型和推理设置。Koishi Desktop 支持通过系统对话框保存配对 ZIP。

## 0.5.2 · 2026-11-13

引入命令权限分级、管理账号及群内共享话题。网页可在 QQ 回复窗口结束后继续收集已提交的结果。

## 0.5.1 · 2026-11-07

新增 GitHub Actions 标签发布和手动演练。

## 0.5.0 · 2026-11-07

项目更名为 Koishi AI Chat Bridge，接入 Gemini 和 DeepSeek，分离网页、平台和传输模块。[当时的发布审查](https://github.com/Mlnikko/Koishi-GPT-Bridge/blob/v0.8.0/docs/release-readiness.md)

## 0.4.6 · 2026-11-05

增加 Edge 支持，改进多图合集回传和 Desktop 安装兼容性。

## 0.4.5 · 2026-11-01

新增控制台配对向导，改进回复关联、图片提取和重启后的发送进度恢复。

## 0.4.4 · 2026-10-26

修复 Windows 中文及空格路径下的技能复制，npm 文档链接固定到对应发行版本。

## 0.4.3 · 2026-10-26

网页会话失效且确认消息尚未提交时，允许新建会话重试一次。

## 0.4.0 · 2026-10-18

引入聊天、工作和本地三种模式，分别保存上下文和设置。后续版本已移除模式切换。
