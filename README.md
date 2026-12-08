# Koishi AI Chat Bridge

将 **ChatGPT、Gemini、DeepSeek 网页与可选的本机 LM Studio 插件接入 QQ**，支持连续对话、图片问答、多话题，以及网页支持的生图、改图和原生技能。
网页模式复用已登录账号，无需模型 API Key，能力与额度以账号为准。DeepSeek 不提供生图、改图或原生技能；相关文字请求仍会照常提交并回传答复。

包名 `koishi-plugin-chatgpt-bridge`，市场搜索名与配置键 `chatgpt-bridge`。项目原名 ChatGPT Bridge，更名不影响已有数据和配对。
当前发布版本为 **0.7.1**。版本差异见[更新记录](docs/release-notes.md)。

[npm](https://www.npmjs.com/package/koishi-plugin-chatgpt-bridge) · [安装与迁移](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.7.1/files/docs/installation.md) · [使用手册](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.7.1/files/docs/user-guide.md) · [发行包文件](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.7.1)

## 快速安装

需要 **Koishi 4（4.18+）、Node.js 20+** 和已配置的 QQ 适配器。网页模式需要同机 **Chrome / Edge 120+**；本地模式需启用独立的 [LM Studio 插件](https://github.com/Mlnikko/Koishi-LMStudio) 并启动本机模型服务。

1. 在 Koishi 插件市场搜索 `chatgpt-bridge` 安装。
2. 填写私聊白名单 `allowedUsers`；在 `adminUsers` 填写管理账号的 QQ openid，启用插件。
3. 打开控制台的 **浏览器扩展安装与连接**，选择 Chrome 或 Edge，点击 **生成配对扩展文件夹**，再点击 **复制路径并打开扩展管理页**。
4. 在扩展管理页启用开发者模式，点击「加载未打包的扩展程序」或「加载解压缩的扩展」，选中生成的文件夹。
5. 在同一浏览器用户配置中登录所需网页，回到向导确认 **浏览器已连接**，在 QQ 私聊机器人发送 `/bridge.help`。

只使用 LM Studio 可跳过扩展安装。Koishi 和所用服务需保持运行，手动连接时同一实例只启用一份浏览器扩展。
可在插件配置中开启 `autoLaunchBrowser`，选择首选浏览器和 `browserFallbacks` 后备浏览器；首选未安装、启动失败或扩展连接超时后自动顺延。配置后备时，两种浏览器均需加载当前扩展，由插件选择一个执行任务，见[自动启动浏览器](docs/installation.md#自动启动浏览器)。
更新插件并重启实例后，重新生成扩展文件夹，再在浏览器中点击「重新加载」。此前通过 ZIP 安装的用户可以继续从向导获取 ZIP 并覆盖原目录。保留原数据目录即可沿用网页会话与配对。
无控制台安装、旧版源码部署迁移见[安装说明](docs/installation.md)。

## 可选插件

| Koishi 配置键 | 单独启用 | 搭配主桥 |
| --- | --- | --- |
| `lmstudio` | 使用 `/lm` 与本机模型对话或问图 | 可作为独立群友插件的本机推理后台 |
| `group-gallery` | 连接现有画廊服务，续传本机积压的图片 | 收到指定 QQ 群的 ChatGPT 生成图后自动入队上传 |
| `qq-button-menu`（`koishi-plugin-qq-button-menu`） | 在 QQ 消息中展示可点击的 Koishi 指令按钮 | `/bridge.help` 可发送带主桥帮助分类的按钮菜单 |
| `coser`（独立插件 `koishi-plugin-coser`） | 查看作品池与抽取 Cosplay 摄影提示词 | 通过 `ctx.chatgptBridge` 提交写实 Cosplay 生图，也可把 `/coser` 加入按钮菜单 |
| `danbooru`（独立插件 `koishi-plugin-danbooru`） | 跨平台随机抽图、图库浏览与日榜推送 | 可把 `/anime` 等指令加入按钮菜单 |

本仓库运行 `npm run pack:plugins` 可生成群画廊安装包。已有群画廊配置的实例可以沿用原数据目录。[安装与迁移步骤](docs/installation.md#安装群画廊与独立扩展插件)

## 开始使用

直接发送文字、图片或引用消息即可，群聊需 @ 机器人。每行示例作为一条消息发送，等待上一条完成再继续。

| 模式 | 命令 | 用途 |
| --- | --- | --- |
| 聊天 | `/mode 聊天` | ChatGPT、Gemini 或 DeepSeek 连续问答、图片理解及网页支持的生图改图 |
| 工作 | `/mode 工作` | ChatGPT Work 与网页账号已安装的原生 @技能 |

```text
/chat new 插画
生成一张暖色水彩插画：窗边的白色陶瓷杯、绿植和一本书，无文字。
保留构图，把背景改成浅蓝色。
```

聊天和工作模式各自保留历史与设置。工作模式用 `/skill 名称` 选择网页已安装的技能。

旧版本地话题已退役。用独立 LM Studio 插件的 `/lm` 开始新的本机对话，或用 `/chat new` 或 `/chat use 编号` 进入网页对话。 [升级说明](docs/installation.md#安装本地模型插件)

| 常用命令 | 作用 |
| --- | --- |
| `/bridge.help`、`/bridge.help all` | 当前模式帮助、当前账号可用的全部入口 |
| `/chat`、`/chat new [名称]`、`/chat use 编号` | 查看、新建、切换话题 |
| `/task [编号]`、`/task stop [编号]` | 查询、停止任务 |
| `/task retry [编号]` | 取回已保存结果，不重新生成 |
| `/skill` | 工作模式的网页技能 |
| `/notify [on或off]` | 过程通知默认关闭，`/notify on` 开启简短提醒 |
| `/admin` | 管理账号的网页后台、具体模型与推理设置 |
| `/groupfriend` | 已配置群的群友状态与管理 |

完整参数见[命令速查](docs/commands.md)。命令默认分级，公共资源维护和共享群会话的修改需要管理权限，见[权限表](docs/command-permissions.md)。启用 `qq-button-menu` 后，可在控制台「QQ 消息按钮菜单」中选择帮助分类，并添加 `/anime`、`/coser`、`/lm.models` 等已安装的 Koishi 指令。见[菜单安装与配置](docs/installation.md#qq-消息按钮菜单)。

## 配置与数据

- `allowedUsers`：允许私聊的 QQ openid，`['*']` 允许所有私聊用户；`adminUsers` 为明确的管理账号列表，不支持 `*`。
- `groupChat`：默认关闭，开启后群成员可 @ 调用；`groupChatShared` 默认 `false`，开启后同群共享话题与设置。
- `groupFriendGroups`：默认空数组，按群启用共享文本记忆和随机接话，独立于普通群聊开关；需要 QQ 全量群消息接入，见[群友模式](docs/group-friend.md)。
- `defaultWebProvider`：新话题默认网页后台，默认 `chatgpt`，可选 `gemini`、`deepseek`；已有话题由管理员用 `/admin provider` 切换。
- `dataDir`：默认 `<实例>/data/chatgpt-bridge`；`webBridgePort` 默认 `5141`，向导自动配对实际端口。
- 按钮、横幅和帮助分类可在独立插件 `qq-button-menu` 中配置。

普通输入默认最多 1500 字、2 张图片、每图 10 MB。消息按所选后台提交，会话、任务及图片保存在部署电脑的数据目录。
更多配置见 [koishi.example.yml](koishi.example.yml)。

## 文档与开发

准备改代码时，可以按改动类型直接定位实现文件和回归测试。见[开发指南的对照表](docs/extending.md#按改动找代码和测试)。

| 要解决的问题 | 从哪里看 |
| --- | --- |
| QQ 消息经过哪些模块，模型结果由谁发送？ | [项目架构](docs/architecture.md) |
| 改队列、取消或重试时，哪些状态需要跨重启保留？ | [运行机制](docs/runtime.md) · [网页执行期限](docs/runtime.md#网页执行期限) |
| 如何配置一个功能，或排查已经生成但没有送达的回复？ | [使用手册](docs/user-guide.md) · [运维排障](docs/operations.md) |
| 一个改动在哪个版本可用，如何验证和发布？ | [更新记录](docs/release-notes.md) · [发布流程](docs/publishing.md) |

首次在源码仓库开发，运行 `npm ci --ignore-scripts` 安装依赖。改动后运行 `npm run check` 和 `npm test`。涉及扩展脚本、配对 ZIP 或发布文件时，再运行 `npm run check:package`，验证实际安装包。各站点的现场验收命令见[验证入口](docs/extending.md#验证入口)。

MIT License
