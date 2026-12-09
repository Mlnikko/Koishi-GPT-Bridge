# 命令权限：普通用户与开发/管理账号

权限按操作影响范围划分：普通用户使用已有网页服务与技能，管理自己的对话和任务；开发/管理账号负责网页后台、网页模型、推理设置，以及会影响全群的共享会话操作。开发者和管理员使用同一类管理权限。

下表列出各命令的权限划分，完整参数见[命令速查](commands.md)。

## 配置与升级

在 Koishi 插件的“命令权限”配置中填写：

```yaml
commandPermissions: true
adminUsers:
  - '开发或管理账号的 QQ openid'
```

`commandPermissions` 默认 `true`，启用分级；`adminUsers` 默认 `[]`，此时所有账号只有普通用户权限。升级时需要填写管理账号后保存并重载插件。未配置管理账号不会阻止普通聊天。

设置 `commandPermissions: false` 可恢复旧版开放命令。

`adminUsers` 必须填写明确的 QQ 用户 openid，不支持 `*`。身份来自 QQ 适配器提供的 `userId`，昵称、消息正文和群管理员头衔不会授予全局管理权限。私聊和不同群的 openid 可能不同，需要把实际使用位置的账号编号分别加入。

访问入口仍由 `allowedUsers` 和 `groupChat` 控制。`allowedUsers: ['*']` 允许私聊使用，不授予管理权限；管理账号私聊也需要符合白名单。角色配置不会取消群 @ 要求或开启未启用的群。Koishi 控制台继续使用其自身的登录权限。

## 私聊和独立群会话的命令分工

以下表格适用于 `commandPermissions: true`；开发/管理账号也拥有普通用户权限。

| 命令或操作 | 普通用户 | 开发/管理账号 | 划分原因 |
| --- | --- | --- | --- |
| 普通文字、图片、引用消息 | 可用 | 可用 | 日常对话 |
| `/bridge.help`、`/bridge.help all`、`/bridge.help 聊天/工作` | 可用 | 可用 | 只显示本账号可执行的命令与操作 |
| `/chat`、`/chat new`（`/chat.new`）、`/chat use`、`/chat rename`、`/chat close` | 可用 | 可用 | 管理自己的话题 |
| `/task [任务编号]` | 当前会话任务查询 | 任务查询与后台连接诊断 | 普通用户无需探测部署服务 |
| `/task stop [任务编号]`（`/task.stop`）、`/task retry [任务编号]`（`/task.retry`） | 可用 | 可用 | 停止自己的任务、取回已有结果 |
| `/notify on/off` | 可用 | 可用 | 个人通知偏好 |
| `/mode`、`/mode 聊天/工作` | 可用 | 可用 | 切换聊天或工作模式，各自保留历史 |
| `/skill`、list/show、选择名称、off | 可用 | 可用 | 使用已安装的技能；聊天命令不提供技能文件写入 |
| QQ 消息按钮菜单中的指令（如 `/anime`、`/lm`） | 遵循对应指令的权限 | 可用范围由指令和菜单插件共同决定 | 用 `qq-button-menu` 的 `buttons` 或控制台「QQ 消息按钮菜单」配置。`adminOnly` 依据菜单插件的 `adminUsers` |
| `/admin`、`/admin provider` | 不可用 | 可用 | 管理帮助、查看或切换网页供应商 |
| `/admin reasoning` | 不可用 | 可用 | 调整网页推理档位 |
| `/admin webmodel` | 不可用 | 可用 | Gemini 网页模型；DeepSeek 普通／深度思考模式 |

管理权限不会开放其他用户的私聊会话或任务。`/chat`、`/task`、`/task stop` 和 `/task retry` 仍校验所属用户及聊天位置。

## 群内共享会话

当 `groupChatShared: true` 时，会话和设置影响全群，额外限制以下操作：

| 操作 | 普通用户 | 开发/管理账号 |
| --- | --- | --- |
| 普通聊天、`/task`、`/task retry`、个人 `/notify` | 可用 | 可用 |
| `/chat`、`/mode`，技能的 list/show | 只读可用 | 可用 |
| `/chat new`（`/chat.new`）、`/chat use 编号`、`/chat rename`、`/chat close`、`/task stop`（`/task.stop`） | 不可用 | 可用 |
| 切换模式或技能（包括 `/skill off`） | 不可用 | 可用 |

普通用户仍可接着大家的对话提问；首次消息会自动创建共享话题。需要重开、切换或停止共享话题时由管理账号处理。关闭 `groupChatShared` 后，普通用户恢复各自会话的管理操作。

## 帮助可见性与独立插件权限

`/bridge.help all` 仅显示当前账号可用的全部命令。普通用户看不到 `/admin` 管理命令；共享群中还会隐藏新建、切换、改名、关闭、停止等管理操作。权限或账号配置在保存并重载插件后生效。

