# 命令速查

直接发文字、图片或引用即可继续对话，首次消息会自动创建话题。群内使用命令时需 @ 机器人，每行命令单独发送。

`/help` 显示当前模式的常用入口，`/help all` 按分类显示当前账号可用的全部入口。完整参数用 `/help 会话`、`/help 任务`、`/help 资源`、`/help 通知`、`/help 管理` 或 `/help 群友` 查看；英文分类为 chat、task、resource、notify、admin、group。
`/help 聊天`、`/help 工作`、`/help 本地` 可预览对应模式的常用帮助。

## 主入口

| 入口 | 用途 |
| --- | --- |
| `/help [分类或 all]` | 常用帮助与分类用法 |
| `/chat` | 话题列表；new/use/rename/close 管理话题 |
| `/mode [聊天或工作或本地]` | 查看或切换模式，各自保留上下文 |
| `/task [任务编号]` | 任务进度；stop 停止，retry 取回回复 |
| `/skill [名称或操作]` | 查看、选择已安装技能 |
| `/preset [名称或操作]` | 查看、选择本地模型预设 |
| `/prompt [名称或操作]` | 查看、选择图片模板 |
| `/draw 角色名` | 用当前模板生成，可追加 `\| 参数名=内容` |
| `/notify [on或off]` | 查看或开关个人过程通知 |
| `/admin` | 开发/管理账号的后台、模型与推理设置 |
| `/groupfriend [操作]` | 已配置群的群友状态与管理 |

帮助只展示以上 11 个主入口。普通用户看不到管理入口，未配置群友模式的聊天不显示 `/groupfriend`。本地模式的常用帮助显示技能和预设，网页模式显示图片模板与生成。

## 话题与任务

| 命令 | 作用 |
| --- | --- |
| `/chat` | 列出当前聊天中自己的话题与编号 |
| `/chat new [名称]` | 开启空白上下文，沿用模式、技能、预设、模板等设置，保留旧话题 |
| `/chat use 编号` | 切回指定话题及其历史 |
| `/chat rename 名称` | 重命名当前话题，最多 40 字，可包含空格 |
| `/chat close [编号]` | 关闭当前或指定话题；处理中需先停止 |
| `/task [任务编号]` | 查询任务；管理账号不带编号时还会检查后台连接 |
| `/task stop [任务编号]` | 停止当前或指定任务 |
| `/task retry [任务编号]` | 重发已取回的回复，不重新生成；部分发送失败时从未确认的一段继续 |

同一话题一次处理一条消息。个人话题和任务始终检查所属用户与聊天位置，管理账号也不能访问其他人的私聊记录。
`groupChatShared: true` 时，同群成员共用话题。普通用户可查看、提问和取回结果，新建、切换、改名、关闭、停止及修改共享设置需要管理账号；通知偏好仍各自保存。

## 技能、预设与图片模板

三种资源使用相同的基础写法：不带参数或 `list [页码]` 查看列表，`show [名称]` 查看正文，直接填写名称选择，`off` 关闭。例如：

```text
/skill summarize-text
/preset show 角色设定
/preset 角色设定
/prompt 角色海报
/prompt preview 孙悟空
/draw 孙悟空
```

`/skill` 在工作模式调用网页已安装的原生技能，在本地模式使用本机技能正文。`/preset` 作用于本地模式，`/prompt` 与 `/draw` 使用网页后台。图片模板的 `preview` 只预览，不提交模型。

开发/管理账号用 `/preset create 名称` 或 `/prompt create 名称` 后换行填写完整正文；edit 同样填写完整正文，delete 名称 删除公共资源。普通用户只浏览和使用。技能文件由部署方在本机维护。

## 管理与群友

| 命令 | 作用 |
| --- | --- |
| `/admin provider [后台]` | 查看或切换 chatgpt/gemini/deepseek，各后台历史分别保留 |
| `/admin model [模型编号]` | 列出本机模型；带编号选择模型并进入本地模式 |
| `/admin webmodel [名称]` | Gemini 按网页模型或模式名称选择；DeepSeek chat/reasoner 对应普通／深度思考模式；default 跟随网页 |
| `/admin reasoning [程度]` | ChatGPT 聊天 default/instant/medium/high/xhigh/pro，工作 default/instant/pro 或档位 1–9；Gemini default/low/medium/high；DeepSeek default/on/off |

管理账号由 `adminUsers` 配置，分级由 `commandPermissions` 控制，具体见[命令权限表](command-permissions.md)。
群友模式有独立的群权限：普通成员用 `/groupfriend` 查看状态，群主、群管理员、配置的群友管理员或开发/管理账号可用 on/off/clear/provider 管理本群。详见[群友模式](group-friend.md)。

## 旧命令兼容

旧写法继续可用，帮助和操作提示统一使用新写法。新旧入口调用相同的处理逻辑与权限检查。

| 旧写法 | 推荐写法 |
| --- | --- |
| `/new [名称]` | `/chat new [名称]` |
| `/chat 编号` | `/chat use 编号` |
| `/rename 名称` | `/chat rename 名称` |
| `/close [编号]` | `/chat close [编号]` |
| `/status [编号]` | `/task [编号]` |
| `/stop [编号]` | `/task stop [编号]` |
| `/retry [编号]` | `/task retry [编号]` |
| `/logs [on或off]` | `/notify [on或off]` |
| `/provider [后台]` | `/admin provider [后台]` |
| `/model [编号]` | `/admin model [编号]` |
| `/reasoning [程度]` | `/admin reasoning [程度]` |
| `/webmodel [名称]` | `/admin webmodel [名称]` |

`/backend` 继续兼容并保留管理权限，日常切换模式用 `/mode`。`/chat list`、`/task status [编号]` 也可使用，帮助中不重复展示。
