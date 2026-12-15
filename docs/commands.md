# 命令速查

每条命令单独发送，`[ ]` 内是可选参数。群内请 @ 机器人，只写昵称无效。普通文字、图片或引用可直接发，见[使用手册](user-guide.md)。

## 主入口

- `/bridge.help` 查看常用帮助，`/bridge.help all` 查看本账号可用的全部命令。按分类查用法可发 `/bridge.help 会话`（含技能）、`/bridge.help 任务` 或 `/bridge.help 管理`。
- **前缀**　按 Koishi 的配置替换 `/`。若只允许严格前缀 `!`，请发 `!chat` 或 `!bridge.task stop`，斜杠命令不会执行。
- **同名命令**　短名优先交给已注册它的插件，例如 `/help`。可改用 `/bridge.chat new 读书`、`/bridge.task retry 编号`、`/bridge.skill`、`/bridge.admin`。对方卸载后短名恢复。若加载时 `bridge` 已被占用，整组改用 `chatgpt-bridge.*`，如 `/chatgpt-bridge.help`。
- **带图命令**　其他插件可接管自己的带图指令。无人接管时，即使图片在 `/lm` 等命令前，主桥也只在本地提示，不执行命令，也不转发到网页。

## QQ 消息按钮菜单

[安装菜单插件](installation.md#qq-消息按钮菜单)后，`/bridge.help` 可打开按钮菜单，发送失败时回退到文字。`/panel` 和群内单独 @ 的行为由 `commandName` 和 `openOnBareMention` 控制。

Koishi 指令权限和菜单按钮请选完整命令名。升级后将旧短名按钮改绑 `/bridge.chat.new`、`/bridge.task.stop` 等。菜单最多 5 行、每行 5 个按钮，指令不可用时隐藏对应按钮。群内自动模式需订阅 QQ 的 `INTERACTIONS` 事件才能按点击者权限执行并用 `event_id` 回复，仅接收群消息时会预填指令。

## 话题与任务

| 命令 | 作用 |
| --- | --- |
| `/chat`、`/chat 编号` | 列出话题或切换到指定话题 |
| `/chat new [名称]`、`/chat.new [名称]` | 保留旧话题，新建空白话题并沿用设置 |
| `/chat close [编号]` | 关闭当前或指定话题，处理中须先等待或停止 |
| `/task [任务编号]` | 查看进度及送达情况，管理员省略编号时还会检查后台连接 |
| `/task stop [任务编号]`、`/task.stop [任务编号]` | 停止任务 |
| `/task retry [任务编号]` | 取回已保存的回复，未发完时从未确认的一段继续 |

话题编号 8 位，任务编号 12 位。省略任务编号时优先查当前话题的最近任务。关闭话题后仍可凭任务编号取回保留期内的回复。共享群操作见[权限表](command-permissions.md#群内共享会话)。

## ChatGPT 技能

| 命令 | 作用 |
| --- | --- |
| `/skill`、`/skill list [页码]` | 查看当前选择及本机技能列表 |
| `/skill show [名称]`、`/skill show --page 页码 [名称]` | 查看技能正文或错误，省略名称时查看已选技能 |
| `/skill 名称`、`/skill off` | 在 ChatGPT 话题中选择或关闭技能，保留对话历史 |

网页账号须已安装同名技能。见[配置本机技能库](user-guide.md#配置本机技能库)。

## 管理设置

`/admin` 查看管理帮助。下表命令省略参数时查询当前话题设置。模型和推理程度的具体选项见[各后台设置](user-guide.md#推理设置回复与恢复)。

| 命令 | 作用 |
| --- | --- |
| `/admin provider [后台]` | 切换到 `chatgpt`、`gemini` 或 `deepseek` |
| `/admin webmodel [名称]` | 选择网页模型或 DeepSeek 模式，`default` 取消指定 |
| `/admin reasoning [程度]` | 设置推理程度，`default` 跟随网页，ChatGPT 用 `instant` 恢复即时 |
