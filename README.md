# Koishi AI Chat Bridge

在 QQ 里与 **ChatGPT、Gemini、DeepSeek** 连续对话、看图和管理多个话题。插件通过同机浏览器使用已登录的网页账号，无需模型 API Key。ChatGPT 和 Gemini 还可按账号能力生图、改图，ChatGPT 支持网页原生技能。

[安装与迁移](docs/installation.md) · [使用手册](docs/user-guide.md) · [命令速查](docs/commands.md) · [权限表](docs/command-permissions.md) · [运维排障](docs/operations.md) · [更新记录](docs/release-notes.md)

> **升级到 0.8.1**　先备份数据。更新主桥后，重新获取配对 ZIP、覆盖原扩展目录并重新加载。旧话题会按原聊天和工作分支拆分，详见[升级步骤](docs/installation.md#更新插件与扩展)。

## 快速安装

准备 Koishi 4.18+、Node.js 20.3+、已连接的 QQ 适配器，以及同机的 Chrome 或 Edge 120+。

1. 在 Koishi 插件市场搜索 `chatgpt-bridge`。若尚未提供 0.8.1，可[安装本地包](docs/installation.md#开发部署与安装验收)。
2. 将自己的 QQ openid 填入私聊白名单 `allowedUsers`。需要切换网站或模型时，也将它填入 `adminUsers`。启用插件。
3. 在控制台打开 **浏览器扩展安装与连接**，保存或下载 ZIP，解压到固定目录。
4. 打开 `chrome://extensions` 或 `edge://extensions`，启用开发者模式，加载含 `manifest.json` 的文件夹。
5. 在该浏览器配置中登录所选网站。向导显示 **浏览器已连接** 后，私聊机器人发送 `/bridge.help`，再发一句话测试网页回复。

保持 Koishi 和浏览器运行。手动连接时每个实例只启用一份扩展。需要[自动启动与后备浏览器](docs/installation.md#自动启动浏览器)或[无控制台安装](docs/installation.md#无控制台时手动导出扩展)时，按安装说明配置。

## 开始使用

默认使用 ChatGPT。下面每行单独发送，收到回复后再继续。

```text
/chat new 读书
用三句话介绍《西游记》。
把刚才提到的人物整理成表格。
```

| 想做什么 | 在 QQ 中发送 |
| --- | --- |
| 查看或切换话题 | `/chat` 查看编号，再发 `/chat 编号` |
| 追踪、停止任务 | `/task`、`/task stop` |
| 取回已生成的回复 | `/task retry 任务编号`，只补发，不重新生成 |
| 使用 ChatGPT 已安装的技能 | `/skill 名称` 选用，`/skill off` 关闭 |
| 切换网站（管理员） | `/admin provider gemini`、`/admin provider deepseek`、`/admin provider chatgpt` |

短命令被其他插件占用时，加上 `bridge.`，例如 `/bridge.chat`。ChatGPT 默认使用即时，管理员可[调整模型与推理程度](docs/user-guide.md#推理设置回复与恢复)。

## 配置与数据

- 消息和图片会发给所选网站，消耗登录账号的额度。请先核对网站关于账号使用和自动化的条款，例如 [OpenAI 个人使用条款](https://openai.com/policies/terms-of-use/)。**不要分享配对 ZIP 或 `config.js`。**
- 群聊默认关闭。启用 `groupChat` 后，群成员 @ 机器人即可调用，私聊白名单不限制群聊。建议用 [Koishi 过滤器](https://koishi.chat/zh-CN/guide/plugin/filter) 限定群和机器人。
- 任务及附件默认长期保存在部署机的 `data/chatgpt-bridge/`，详见[数据保留与备份](docs/operations.md#数据保留与备份)。普通用户可用 `/skill show` 查看技能正文，请检查 `skillsDir` 中的内容。

## 可选配套插件

本机对话用 LM Studio 的 `/lm`，指令按钮用 QQ 消息按钮菜单，随机抽图用 Danbooru 的 `/anime`。三者均可[单独安装](docs/installation.md#安装配套插件)。

## 文档与开发

[配置示例](koishi.example.yml) · [架构](docs/architecture.md) · [运行机制](docs/runtime.md) · [按改动找代码和测试](docs/extending.md#按改动找代码和测试) · [复用 `ctx.chatgptBridge`](docs/extending.md) · [发布流程](docs/publishing.md) · [历史档案](https://github.com/Mlnikko/Koishi-GPT-Bridge/tree/main/docs/archive)

[npm 包](https://www.npmjs.com/package/koishi-plugin-chatgpt-bridge) · [0.8.1 安装说明](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.8.1/files/docs/installation.md) · [0.8.1 使用手册](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.8.1/files/docs/user-guide.md) · [0.8.1 发行文件](https://app.unpkg.com/koishi-plugin-chatgpt-bridge@0.8.1) · [MIT](LICENSE)
