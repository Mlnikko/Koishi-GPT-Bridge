# Koishi AI Chat Bridge

把 **ChatGPT、Gemini、DeepSeek 网页和本机 LM Studio 接入 QQ**，支持连续聊天、看图、生图改图、原生技能和多话题管理。DeepSeek 网页本身不提供生图、改图；桥接照常提交相关请求并回传网页答复。DeepSeek 未适配原生技能。
网页模式复用已登录的网页账号，无需模型 API Key；能力和额度以账号为准。

> 0.5.2 整理命令与账号权限，新增群会话共享开关和可选群友模式，修复长耗时多图回传。升级后请配置 `adminUsers` 管理账号，并更新、重新加载浏览器扩展；原数据与配对信息继续沿用。

项目原名 ChatGPT Bridge；npm 包名 `koishi-plugin-chatgpt-bridge`、市场搜索名和配置键 `chatgpt-bridge` 保持兼容，无需因更名迁移聊天数据或重新配对。

[npm](https://www.npmjs.com/package/koishi-plugin-chatgpt-bridge) · [安装与迁移](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.5.2/files/docs/installation.md) · [使用手册](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.5.2/files/docs/user-guide.md) · [包内文件](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.5.2)

## 三种模式

| 模式 | 命令 | 用途 |
| --- | --- | --- |
| 聊天 | `/mode 聊天` | 连续问答、图片理解，以及网页支持的生图、改图 |
| 工作 | `/mode 工作` | ChatGPT Work 任务与网页账号已安装的原生 @技能 |
| 本地 | `/mode 本地` | LM Studio 文字或视觉模型，支持角色预设与本机技能文本 |

三种模式各自保留历史和设置。直接发送文字、图片或引用消息即可，默认进入聊天模式。
网页会话失效时，确认消息尚未提交后会自动新建会话并重试一次。

## 安装

需要 **Koishi 4、Node.js 20+**，并先配置好 QQ 适配器。
网页模式还需要同机 **Chrome / Edge 120+**；本地模式需要启动 LM Studio 服务并加载模型。

1. 在 Koishi 插件市场搜索 `chatgpt-bridge` 安装。
2. 在插件配置中填写 `allowedUsers` 私聊白名单，启用插件。
3. 网页模式：打开插件配置页上方的 **浏览器扩展安装与连接**（也可从左侧菜单进入），选择 Chrome 或 Edge。Koishi Desktop 中点击 **保存 Chrome / Edge 扩展 ZIP 到本机**，在系统窗口选择保存位置；独立浏览器中点击 **下载 Chrome / Edge 扩展 ZIP**，直接触发浏览器下载。将 ZIP 解压到固定文件夹。
4. 在同机 Chrome 打开 `chrome://extensions`，开启开发者模式并点击「加载未打包的扩展程序」；Edge 则打开 `edge://extensions`，开启「开发人员模式」并点击「加载解压缩的扩展」。选择解压后包含 `manifest.json` 的文件夹，并在同一浏览器用户配置中登录需要使用的 ChatGPT、Gemini 或 DeepSeek。
5. 回到安装向导，确认 **浏览器已连接**，然后在 QQ 私聊机器人发送 `/help`。

ZIP 已自动使用当前实例的实际端口和配对信息。请保留解压后的扩展文件夹，浏览器后续会继续从这里加载。只使用 LM Studio 时无需安装浏览器扩展。
没有 Koishi 控制台的部署方式，参见[手动导出扩展](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.5.2/files/docs/installation.md)。
两种浏览器使用同一份扩展；切换浏览器前先停用原浏览器中的此扩展，同一 Koishi 实例同时只启用一份扩展。
扩展与 Koishi 需要保持运行。更新插件并重启 Koishi 后，从向导重新获取 ZIP，解压覆盖原扩展文件夹，再在所用浏览器的扩展管理页点击重新加载。
旧版源码部署升级前，请按[迁移说明](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.5.2/files/docs/installation.md)指定原数据目录。

## 使用示例

每行作为一条 QQ 消息发送，等待上一条完成后再发送下一条。

**聊天与改图**（需账号支持图像生成）：

```text
/mode 聊天
/chat new 插画
生成一张暖色水彩插画：窗边的白色陶瓷杯、绿植和一本书，无文字。
保留构图，把背景改成浅蓝色。
```

**网页原生技能**（需预先在网页安装同名技能）：

```text
/mode 工作
/skill summarize-text
请整理下面的讨论记录，列出结论和待办：……
```

**本地模型**：

```text
/mode 本地
你好，请介绍一下你自己。
```

本地模式返回文字；看图需要视觉模型。本机技能只加载 `SKILL.md` 文本，不执行附带脚本或工具。

## 常用命令

| 命令 | 作用 |
| --- | --- |
| `/help`、`/help 分类`、`/help all` | 常用帮助、分类用法、全部入口 |
| `/chat`、`/chat new [名称]` | 话题列表、新话题，沿用设置并保留旧话题 |
| `/chat use 编号`、`/chat rename 名称`、`/chat close [编号]` | 切换、改名、关闭话题 |
| `/mode 模式` | 切换聊天、工作或本地 |
| `/task [任务编号]` | 查看任务进度；管理账号还能检查连接 |
| `/task stop [编号]`、`/task retry [编号]` | 停止任务、取回已有结果 |
| `/skill [名称]` | 查看或选择技能 |
| `/prompt`、`/draw 角色名` | 图片模板与生成 |
| `/preset` | 本地角色预设 |
| `/notify [on或off]` | 查看或开关个人过程通知 |
| `/admin` | 管理入口：provider 后台、model 模型、reasoning 推理设置 |
| `/groupfriend` | 已配置群的群友状态与管理 |

同一话题一次处理一条消息；用 `/chat new` 开始空白上下文，`/chat use 编号` 切回旧话题。旧 `/new`、`/status`、`/logs` 等写法继续兼容，详见[命令速查与兼容表](docs/commands.md)。
命令权限默认分级：普通用户可聊天、管理个人会话和使用资源；`/admin` 下的后台、具体模型与推理设置、公共模板/预设的 create/edit/delete，以及共享群会话的管理操作需要开发/管理账号。`/help all` 仅显示当前账号可用操作，详见[命令权限表](docs/command-permissions.md)。
技能、模板、预设的创建与管理参数见[使用手册](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.5.2/files/docs/user-guide.md)。

## 配置与数据

- `allowedUsers`：私聊用户的 QQ openid 列表；`["*"]` 允许所有私聊用户。
- `commandPermissions`：默认 `true`，启用普通用户与开发/管理账号分级；`false` 恢复旧版开放命令。
- `adminUsers`：开发/管理账号的 QQ openid 列表，默认 `[]`、不支持 `*`；升级后需配置管理账号，私聊仍须符合 `allowedUsers`。
- `groupChat`：默认关闭；启用后，群内任何成员 @ 机器人均可调用，结果在群内可见。
- `groupChatShared`：群内共享会话，默认 `false`（各成员独立）；开启后，同群成员共享当前话题、上下文及会话设置，`/chat new`、`/chat use`、`/task stop` 等操作对全群生效，分级开启时需要管理权限。不同群和私聊仍各自独立；切换开关保留两种模式各自的历史。
- `groupFriendGroups`：群友模式白名单，默认 `[]` 关闭；指定群共享最近文本记忆，支持 @ 回复和随机插话，独立于 `groupChat`。需要 QQ 全量群消息接入，见[群友模式](docs/group-friend.md)。
- `dataDir`：新安装默认 `<实例>/data/codex-image-local`，保存会话、任务和图片。
- `defaultWebProvider`：新话题默认网页后台，`chatgpt`（默认）、`gemini` 或 `deepseek`；已有话题用 `/admin provider` 切换。
- `webBridgePort`：默认 `5141`，须与扩展一致；自定义配置参见[安装说明](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.5.2/files/docs/installation.md)。

普通消息默认最多 1500 字、2 张参考图，每图 10 MB。更多选项见[配置示例](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.5.2/files/koishi.example.yml)。
群友模式默认保留最近 100 条、24 小时内的消息，使用独立的 10000 字上下文预算；随机回复概率 2%、冷却 60 秒、每小时最多 10 次尝试。群内 @ 机器人发送 `/groupfriend` 查看状态，管理员使用 `/groupfriend clear` 清空共享记忆。
消息按所选后台提交给 ChatGPT、Gemini、DeepSeek 或本机 LM Studio；数据保留在部署电脑的数据目录中。

## 更多文档

- [0.5.2 更新内容与升级步骤](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.5.2/files/docs/release-notes.md)
- [安装、扩展配对与旧版迁移](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.5.2/files/docs/installation.md)
- [完整使用手册](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.5.2/files/docs/user-guide.md)
- [重启、诊断与故障排查](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.5.2/files/docs/operations.md)
- [架构与开发验证](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.5.2/files/docs/architecture.md)

MIT License

## 开发与扩展

代码按应用、领域、供应商适配器和机器人平台适配器分层。新增网页后台或平台前，阅读仓库中的
[架构总览](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.5.2/files/docs/architecture.md)、[扩展开发](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.5.2/files/docs/extending.md) 和 [运行机制](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.5.2/files/docs/runtime.md)。
已加入 [Gemini](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.5.2/files/docs/gemini.md) 和 [DeepSeek](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.5.2/files/docs/deepseek.md) 网页适配器。DeepSeek 支持文字、看图与续聊；`/draw` 按模板展开为文字提交，结果由网页决定。Telegram 尚未实现。
