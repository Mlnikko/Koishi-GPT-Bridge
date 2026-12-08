# 命令速查

直接发文字、图片或引用即可继续对话，首次消息会自动创建话题。群内使用主桥命令时需 @ 机器人，每行命令单独发送。

`/bridge.help` 查看当前模式的常用帮助，`/bridge.help all` 查看当前账号可用的全部命令。可传入「会话」「任务」「资源」「通知」或「管理」查看分类，也可用「聊天」或「工作」预览对应模式。`/bhelp` 是主桥帮助的别名。实例安装 Koishi 自带帮助插件时，`/help` 由该插件处理。

## 主入口

| 入口 | 用途 |
| --- | --- |
| `/bridge.help [分类或 all]` | 常用帮助与分类用法 |
| `/chat` | 话题列表；new/use/rename/close 管理话题 |
| `/mode [聊天或工作或本地]` | 查看或切换模式，各自保留上下文（本地模式需启用可选 `lmstudio` 插件） |
| `/task [任务编号]` | 任务进度；stop 停止，retry 取回回复 |
| `/skill [名称或操作]` | 查看、选择已安装技能 |
| `/preset [名称或操作]` | 查看、选择本地模型预设 |
| `/notify [on或off]` | 查看或开关当前聊天的个人过程通知，默认关闭 |
| `/admin` | 开发/管理账号的后台、模型与推理设置 |
| `/groupfriend [操作]` | 已配置群的群友状态与管理 |

普通用户看不到管理入口，未配置群友模式的聊天不显示 `/groupfriend`。工作模式的常用帮助显示技能，本地模式显示技能和预设。

## QQ 消息按钮菜单

启用 `koishi-plugin-qq-button-menu` 后，主桥的无参 `/bridge.help` 会尝试发送 QQ 消息按钮菜单，菜单发送失败时可回退到文字帮助。菜单插件也可通过 `/panel` 或群里只 @ 机器人打开，分别由 `commandName` 和 `openOnBareMention` 配置。

- 用菜单插件的 `enabledSections` 选择展示的主桥帮助分类。`/bridge.help [分类]` 仍可直接查看文字帮助。
- 用 `buttons` 或控制台 **QQ 消息按钮菜单**（`/qq-button-menu`）添加已安装的 Koishi 指令。可设置按钮文字、点击行为、私聊或群聊范围以及管理员权限，菜单按 QQ 键盘 5 行 × 5 按钮上限排布。
- 群聊订阅 QQ 适配器的 `INTERACTIONS` 事件后，回调会按点击者权限执行并使用 `event_id` 被动回复。对自动模式的按钮，仅接收群消息时会预填指令。目标指令不可用时，对应按钮会隐藏。

## 话题与任务

| 命令 | 作用 |
| --- | --- |
| `/chat` | 列出当前聊天中自己的话题与编号 |
| `/chat new [名称]` | 开启空白上下文，沿用模式、技能和预设等设置，保留旧话题 |
| `/chat use 编号` | 切回指定话题及其历史 |
| `/chat rename 名称` | 重命名当前话题，最多 40 字，可包含空格 |
| `/chat close [编号]` | 关闭当前或指定话题；处理中需先停止 |
| `/task [任务编号]` | 查询任务；管理账号不带编号时还会检查后台连接 |
| `/task stop [任务编号]` | 停止当前或指定任务 |
| `/task retry [任务编号]` | 重发已取回的回复，不重新生成；部分发送失败时从未确认的一段继续 |

同一话题一次处理一条消息。个人话题和任务始终检查所属用户与聊天位置，管理账号也不能访问其他人的私聊记录。
`groupChatShared: true` 时，同群成员共用话题。普通用户可查看、提问和取回结果，新建、切换、改名、关闭、停止及修改共享设置需要管理账号；通知偏好仍各自保存。

## 技能与预设

技能和预设都支持用 `list [页码]` 查看列表，用 `show [名称]` 查看正文，直接填写名称选择，或用 `off` 关闭。

```text
/skill summarize-text
/preset show 角色设定
/preset 角色设定
```

`/skill` 在工作模式调用网页已安装的原生技能，在本地模式使用本机技能正文。`/preset` 作用于本地模式。

开发/管理账号可以用 `/preset create 名称` 或 `/preset edit 名称`，然后换行填写完整正文。用 `/preset delete 名称` 删除公共预设。普通用户可以浏览和使用预设。技能文件由部署方在本机维护。

启用可选 `lmstudio` 插件并在其中配置 `presetsDir` 后，`/preset list` 也会列出 LM Studio 桌面预设。用 `/preset lmstudio/名称` 选择，用 `/preset show lmstudio/名称` 查看系统提示词和可应用的推理参数。桌面预设在 LM Studio 中维护。[配置与参数说明](user-guide.md#使用-lm-studio-桌面预设)

## 管理与群友

| 命令 | 作用 |
| --- | --- |
| `/admin provider [后台]` | 查看或切换 chatgpt/gemini/deepseek，各后台历史分别保留 |
| `/admin model [模型编号]` | 列出本机模型；带编号选择模型并进入本地模式（需启用可选 `lmstudio` 插件） |
| `/admin webmodel [名称]` | Gemini 按网页模型或模式名称选择；DeepSeek chat/reasoner 对应普通／深度思考模式；default 跟随网页 |
| `/admin reasoning [程度]` | ChatGPT 聊天 default/instant/medium/high/xhigh/pro，工作 default/instant/pro 或档位 1–9；Gemini default/low/medium/high；DeepSeek default/on/off |

管理账号由 `adminUsers` 配置，分级由 `commandPermissions` 控制，具体见[命令权限表](command-permissions.md)。
群友模式有独立的群权限：普通成员用 `/groupfriend` 查看状态，群主、群管理员、配置的群友管理员或开发/管理账号可用 on/off/clear/provider 管理本群。详见[群友模式](group-friend.md)。
