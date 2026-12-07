# 群友模式（第一版）

指定群内的成员共享最近消息记忆。机器人收到普通群消息时先记录，再决定是否随机接话；被 @ 时优先尝试回复。机器人实际发送成功的回答也进入记忆，重启插件后继续保留。

## 开启

1. 在 QQ 侧为目标群开启机器人“接收所有消息”，让平台推送 `GROUP_MESSAGE_CREATE`。本插件不能替 QQ 开通权限，也不能补取启用前或离线期间未收到的历史。
2. 使用支持全量消息、@ 转换及群管理员角色的 QQ 适配器。已核对 `@satorijs/adapter-qq 4.14.1` 的发布源码支持这些字段；实际安装版本由 Koishi 实例管理，不随本插件打包。
3. 在插件配置中设置明确的群 `channelId`（QQ 群 openid），保存并重载插件：

```yaml
groupFriendGroups: ['目标群 openid']
groupFriendAdmins: ['可选的管理员 openid']
groupFriendProvider: chatgpt
groupFriendProbability: 0.02
groupFriendCooldownMs: 60000
groupFriendHourlyLimit: 10
groupFriendHistoryMessages: 100
groupFriendHistoryHours: 24
groupFriendContextChars: 10000
```

`groupFriendGroups` 默认是空数组，表示关闭；不支持 `*`。它独立于普通群聊开关 `groupChat`：只配置群友名单即可启用这些群，其余群继续遵循原有权限。`allowedUsers` 仍只控制私聊。

后台支持 `chatgpt`、`gemini`、`deepseek`、`lmstudio`（使用 `lmstudio` 需安装并启用可选插件 `koishi-plugin-lmstudio`）。未配置 `groupFriendProvider` 时使用 `defaultWebProvider`。本地后台使用 `lmStudioModel`；留空且服务只有一个聊天模型时会自动选择。

## 群内命令

以下命令都需要 **@ 机器人**。群主、群管理员、`groupFriendAdmins` 及全局 `adminUsers` 中明确列出的成员可以修改设置；角色来自 QQ 适配器提供的成员信息，不根据昵称或消息正文判断。本群角色只授权群友管理，其他命令遵循[命令权限](command-permissions.md)。

| 命令 | 行为 |
| --- | --- |
| `/groupfriend` 或 `/groupfriend status` | 查看状态、后台、群编号、记忆条数、随机策略及是否收到过未 @ 的消息 |
| `/groupfriend on` | 恢复本群群友模式 |
| `/groupfriend off` | 停止群友采集和回复，取消未完成的群友生成；已保存记忆仍按保留期限保存 |
| `/groupfriend clear` | 清空本群共享消息记忆并取消旧生成，旧任务不再继续发送 |
| `/groupfriend provider deepseek` | 切换本群后台，保留共享记忆 |

群设置按平台、机器人账号和群隔离，并保存到磁盘。`on` 只能恢复已经在配置白名单里的群，不能从聊天中添加其他群。移除配置中的群会停止处理该群。

修改群设置或清空记忆时，原消息编号和状态变更一起保存。QQ 重投同一条命令时会跳过变更及任务取消，清空之后的新消息仍可用于后续回答。

原有 `/chat new`、`/chat`、`/mode`、`/admin provider` 等命令管理普通会话：默认各成员独立，开启 `groupChatShared` 时同群共享；这些命令不改变群友后台和共享记忆。群友模式启用时，普通聊天统一使用群记忆；`/task stop` 不会停止群友任务，群友旧任务不开放 `/task retry`，需要重新 @ 机器人。群友模式关闭后，若 `groupChat: true`，恢复普通群聊 @ 入口，按 `groupChatShared` 选择共享或个人会话。

## 记忆范围与模型上下文

- 保存最近 100 条、最近 24 小时内的消息，任一限制达到即移除较早消息；两项均可配置。包含群成员的文本和普通命令，以及机器人确认发送成功的群友回答。管理群友模式的命令不写入记忆。
- 每条记录带时间、昵称和稳定的匿名成员标识，区分重名成员；模型提示词不额外传入真实 openid。群与私聊记忆互不混用。
- 单条记录最多保留 `maxTextChars` 字，超长内容截断。图片、语音、视频等仅记录占位信息，不能凭这些占位内容回答媒体细节；直接引用的可用文字会纳入记录。
- 每次回复使用独立的、总长度不超过 `groupFriendContextChars` 的快照，优先保留最近消息。本地后台同时受 `lmStudioHistoryChars` 限制。该预算独立于普通消息默认 1500 字的输入上限。
- 网页后台每次新建会话，本地后台不叠加个人历史，防止重复累积快照。群记忆由本地存储维护，切换后台不丢失。第一版不做长期摘要，超过保留范围的内容不再进入后续回答。
- 群消息会在触发生成时发送给选定的模型后台。消息文件位于 `dataDir/group-memory/`，采用原子写入和文件权限 `0600`，启动后的重复推送也会去重。

`clear` 清空用于后续回答的群记忆，不删除既有任务存档或模型网站已创建的对话，也不重置去重和随机限频。任务存档仍遵循 `retentionDays`。清空或关闭时已经发出的消息、已经向 QQ 提交的单段发送无法撤回，但后续段落会停止发送。

## 随机回复和并发

普通文本消息默认以 2% 概率尝试插话，每群至少间隔 60 秒，每小时最多 10 次随机尝试。设概率为 0 或小时上限为 0，可只保留 @ 回复。额度和冷却跨重启保留，失败的尝试也计入，避免离线时反复重试。

被 @ 的消息不受随机概率、冷却和随机小时上限限制；仍受队列容量、模型服务状态和 QQ 回复时限限制。当前群正在生成或发送时，新的消息继续记忆，普通消息不会叠加任务；@ 消息会提示稍后再问。全局队列正在处理其他任务时，新的随机任务会跳过，让显式任务先执行。

自身消息、其他机器人消息、系统事件不触发群友回复。普通命令只有 @ 时执行，不参与随机触发。随机任务不发接收确认、进度或失败通知；错误记到日志。群友回答最多发送四段，为 QQ 的被动回复次数限制留出余量。

## 验证接入

先在目标群发送一条不带 @ 的普通文字，再 @ 机器人发送 `/groupfriend`。应显示“已收到未 @ 的群消息”。若一直没有，检查群全量消息设置、事件订阅、适配器版本，以及 Koishi 上游过滤插件；修改本插件的回复概率不能补救上游缺失的消息。

再让另一名成员 @ 提问刚才的内容，验证共享记忆。将概率暂设为 1 可验证随机插话，验证后改回正常概率。检查管理员可以 `clear`，普通成员被拒绝；重启后记忆、后台和随机额度应保留。

QQ 官方参考：[全量群消息事件](https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/group_message_create.html)、[消息收发与时限](https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/overview.html)。
