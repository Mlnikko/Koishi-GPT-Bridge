# 命令速查

直接发文字、图片或引用即可继续对话，首次消息会自动创建话题。群内使用命令时需 @ 机器人，每行命令单独发送。群里只 @ 机器人（后面可留空格）也会打开 `/help` 菜单。

`/help` 在 QQ 私聊和群聊中打开帮助菜单，显示横幅、当前模式和权限。点「全部命令」或下方分类按钮查看用法。群聊启用 QQ 适配器的 `INTERACTIONS` 事件后，点击分类会按点击者的权限回复。只订阅群消息时，按钮会预填对应命令。QQ 明确拒绝菜单时自动回退到文本帮助。菜单进入审核或发送后回执丢失时只提交一次，需要时可用 `/help all` 查看文字版。完整参数用 `/help 会话`、`/help 任务`、`/help 资源`、`/help 通知`、`/help 管理` 或 `/help 群友` 查看，英文分类为 chat、task、resource、notify、admin、group。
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
| `/coser` | Coser 盲盒。搭配主桥生成写实 Cosplay 图并附角色出处，每天不限次数 |
| `/anime [标签]` | 从 Danbooru 随机抽一张插画，最多指定两个标签，前缀 `-` 表示排除。用 `/anime search 关键词` 查标签 |
| `/notify [on或off]` | 查看或开关当前聊天的个人过程通知，默认关闭 |
| `/admin` | 开发/管理账号的后台、模型与推理设置 |
| `/groupfriend [操作]` | 已配置群的群友状态与管理 |

普通用户看不到管理入口，未配置群友模式的聊天不显示 `/groupfriend`。工作模式的常用帮助显示技能，本地模式显示技能和预设。

## Coser 盲盒

启用主桥和 `qq-image-draw` 后，发送 `/coser` 或在帮助菜单点「Coser 盲盒」。群聊中的文字命令需先 @ 机器人。每次抽取会从已有 ACGN 作品中随机选一位角色，生成成年女性 Coser 的真人写实风格图片。发图后另发一行「角色名 · 《作品名》」，群聊中会在行首 @ 抽取人。

每天不限次数。提交后会收到任务编号，图片完成后回复到原聊天。配置了群画廊的 QQ 群中，盲盒新图也会自动上传。发送 `/task retry 任务编号` 可取回原图和角色出处。如果图片已送达、出处发送失败，重试会补发出处。在 `qq-image-draw` 设置中将 `enableCoser` 设为 `false` 可隐藏按钮并停用命令。

在 Koishi 的 `coserWorks` 表中每行可填一部作品。内置作品以及东方 Project、明日方舟、碧蓝航线、碧蓝档案、原神、绝区零可以只填作品名。角色列留空时，支持的作品会自动读取 Wiki 名录并缓存。填写角色列可指定范围，用顿号或逗号分隔。抽取时先等概率选作品，再在其中等概率选角色。整张表留空时使用内置作品。[配置示例](../koishi.example.yml)

## 随机二次元图

启用独立的 `danbooru` 插件后，私聊发 `/anime`，群聊先 @ 机器人。与新版主桥一起启用时可点帮助菜单的「随机二次元图」。从 Danbooru 历年收录的 G（General）、S（Sensitive）、Q（Questionable）级插画中随机取图，并排除标有 AI 生成或 AI 辅助的作品。QQ 确认发图后会另发图号、可用的画师信息及 Pixiv 作品编号或 X 帖文编号。[图库 API](https://danbooru.donmai.us/wiki_pages/help:api)

知道标签名时，可直接发 `/anime hatsune_miku`。想抽初音未来的雪景图，可发 `/anime hatsune_miku snow`，两个标签必须同时匹配。标签名里的下划线照写。

用 `/anime hatsune_miku -snow` 可排除标有 `snow` 的初音插画。也可以只写反向标签，例如 `/anime -comic -monochrome` 排除标有其中任一标签的作品。每条命令正反标签合计最多两个。

命令和菜单按钮默认排除 `male_focus`、`yaoi`、`furry`、`monster_girl`、`monster_boy` 五个标签，风景图和普通兽耳角色仍可抽到。插件设置中的 `animeExcludedTags` 可替换这份列表，设为 `[]` 可清空。

想查标签名时，可发 `/anime search 初音`。机器人按图库收录的标签和别名列出最多五条抽图命令，复制其中一条发送即可。

无需连接模型或网页扩展。搭配主桥时，搜索和标签抽图需要主桥支持带参数的图片命令。`danbooru` 中的 `enableAnime: false` 会关闭命令和按钮。

要每天向群里投放日榜插画，在 Koishi 的 `danbooru.animeDailyPush` 表中设置目标群 openid、北京时间和张数（1～10）。机器人按名次从最近已结束的 Danbooru 日榜前十中选取合格作品。[定时投放配置示例](../koishi.example.yml)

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

配置 `lmStudioPresetsDir` 后，`/preset list` 也会列出 LM Studio 预设。用 `/preset lmstudio/名称` 选择，用 `/preset show lmstudio/名称` 查看系统提示词和可应用的推理参数。桌面预设在 LM Studio 中维护。[配置与参数说明](user-guide.md#使用-lm-studio-桌面预设)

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
