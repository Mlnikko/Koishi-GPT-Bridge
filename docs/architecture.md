# 项目架构

项目由 Koishi 入口装配，任务和回复管线共用，模型供应商与机器人平台独立扩展。
当前实现为 ChatGPT、Gemini、DeepSeek 网页、LM Studio 和 QQ；Telegram 尚未接入。DeepSeek 不提供生图或改图能力。
安装和命令保持兼容，运行数据不因目录重构搬迁。

## 运行关系

```mermaid
flowchart LR
  K[Koishi Session] --> P[机器人平台适配器]
  P --> A[命令与应用服务]
  A --> Q[持久化队列]
  Q --> R[执行器与供应商注册表]
  R --> C[ChatGPT 供应商]
  R --> E[Gemini 供应商]
  E --> W
  R --> S[DeepSeek 供应商]
  S --> W
  R --> L[LM Studio 供应商]
  C --> W[本机网页桥接协议]
  W --> B[浏览器供应商分发]
  B --> G[ChatGPT 工作流与 DOM]
  B --> V[Gemini 工作流与 DOM]
  B --> F[DeepSeek 工作流与 DOM]
  L --> H[本地模型 HTTP]
  G --> O[有序回复片段]
  V --> O
  F --> O
  H --> O
  O --> D[共享发送游标与重发]
  D --> P
```

| 概念 | 当前取值 | 职责 |
| --- | --- | --- |
| mode | `chat` / `work` / `local` | 用户的操作方式及独立上下文 |
| provider | `chatgpt` / `gemini` / `deepseek` / `lmstudio` | 任务执行、能力声明、远端上下文 |
| platform | `qq` | 授权、用户身份、消息转换、发送与回复期限 |
| legacy backend | `web` / `lmstudio` | 旧配置与记录兼容字段，不用于新增供应商编号 |

`chat` 默认使用 `chatgpt`，可用 `/admin provider gemini`、`/admin provider deepseek` 或 `defaultWebProvider` 选择其他网页；`work` 固定使用 `chatgpt`，`local` 默认使用 `lmstudio`。
注册表按明确的 provider ID 路由；缺少字段的旧记录才推断默认值。未知 ID 或不支持的模式直接失败。
能力声明控制图片输入、推理设置、原生/本地技能和预设；具体实现仍须二次校验，
例如 LM Studio 的具体模型是否支持视觉。

## 目录与依赖

```text
src/
  index.cjs                    Koishi 装配入口
  commands/                    命令注册、参数与帮助
  app/                         用例编排、任务执行、共享回传
  core/                        会话、队列、模式、适配器契约与注册表
  adapters/
    providers/                 网页共用恢复与状态、LM Studio 状态/模型
    platforms/                 平台策略：当前为 QQ
    koishi/                    Koishi 元素与引用消息转换
    transports/                网页桥接 HTTP、LM Studio HTTP 与持久化
  lib/                         回复工具、媒体、原子文件、扩展打包
browser-extension/
  background.js                配置、定时轮询、供应商分发
  providers.js                 明确注册已安装的网页工作流
  bridge-client.js             本机协议、参考图读取、结果上传
  worker-state.js              共用状态保存、临时焦点与恢复
  providers/chatgpt/worker.js   ChatGPT 状态机、会话/草稿/提交保护
  providers/chatgpt/page.js     可序列化注入的 DOM 操作
  providers/gemini/             Gemini 工作流、DOM 和完整尺寸图片读取
  providers/deepseek/           DeepSeek 工作流、附件和最终答案解析
  popup.*                      状态显示
client/                        Koishi 安装向导
scripts/                       安装、打包与诊断工具
test/                          契约、行为回归、跨模块集成
```

| 模块 | 允许依赖项目内的模块 |
| --- | --- |
| lib | lib |
| core | core、lib |
| adapters | adapters、core、lib；供应商和机器人平台之间禁止互相依赖 |
| app | app、core、lib；使用注入的适配器，不能导入具体实现 |
| commands | commands、app、core、lib |
| index | 全部，负责创建并注入实际实现 |

应用与适配器通过参数连接，而不是互相导入。`test/architecture.test.cjs` 检查依赖方向、循环、
入口可达性以及浏览器入口不包含站点 DOM/工作流；变更目录时同步维护约束。

## 关键接口与所有权

| 接口/模块 | 输入与职责 |
| --- | --- |
| `core/providers.cjs` | `forRecord(record)` 选供应商，`forTask(job)` 额外检查能力；不执行 IO |
| 供应商适配器 | `id / label / modes / capabilities / run / status`，可选 `models / resolveModel / close` |
| `core/platforms.cjs` | 按 `session.platform` 查询平台；未注册的平台不通过授权过滤 |
| 平台适配器 | `accepts / owner / read / generationDeadline / expiredMessage / isFresh / assertFresh / render / send` |
| `app/engines.cjs` | 校验话题、冻结的 mode/provider 和总期限；调用供应商，不判断具体网页或平台 |
| `app/delivery.cjs` | 按聊天串行回传、持久化游标、关闭后停止、显式重发；平台负责媒体编码和确认 |
| `app/browser-launcher.cjs` | 可选的首选/后备启动及新心跳等待，合并并发请求、分配等待预算；等待者全部取消后停止顺延，通过注入函数选择和启动浏览器，不退出用户浏览器 |
| `core/group-memory.cjs` | 按平台、机器人账号和群保存有界消息、去重记录、群设置和随机限频；构造上下文快照 |
| `app/group-friend.cjs` | 指定群采集、管理员命令、随机触发、群内生成/发送互斥及过期任务保护 |
| `core/web-providers.cjs` | 网页供应商 ID、模式、能力声明、会话编号校验的统一来源 |
| `adapters/providers/web.cjs` | 根据注册信息创建各网页适配器；隔离会话、共享状态查询与一次失效恢复，共用原期限 |
| `adapters/platforms/qq.cjs` | 原有白名单/@门槛、270 秒提交窗口、298 秒发送窗口和 QQ 确认规则 |

任务输入和结果使用有序片段，媒体保留本地资产引用；供应商不调用机器人发送接口，平台不读取网页 DOM。
`run()` 收到 `signal`、`remaining()`、`onProgress()`、`onThread()` 和当前话题。
结果持久化和跨重启恢复仍遵循原有收据规则。

网页传输由入口创建，并通过 `Providers` 的 `onClose` 回调统一关闭，不依赖某个网站适配器存在。
浏览器各站点继续拥有自己的工作流和 DOM；`worker-state.js` 只复用状态保存及窗口/标签页焦点恢复。
`Conversations` 按用户和聊天索引打开的话题，查询不扫描已关闭历史；修改仍在原子快照保存成功后发布数据、更新索引，并保留已有对象引用。
群记忆仅在消息、配置、限频或过期记录发生变化时写盘，重复消息和空闲清理不重写快照。

群友模式是独立于 `mode` 的参与策略。入口在普通 @ 过滤之外允许配置群进入采集；普通命令仍要求 @，沿用实际操作者身份。群友任务带 `groupFriend` 快照元数据，复用同一个队列，使用独立上下文预算，不绑定个人 `Conversations`。网页任务每次新建远端会话；LM Studio 不读写个人历史。发送前检查群记忆 epoch，确认送达后逐段写回共享记忆；清空、关闭或换后台会变更 epoch 并取消旧生成。随机任务没有进度通知，且不填充已经忙碌的全局队列。

普通群聊通过 `groupChatShared` 选择会话范围，默认仍按成员隔离。开启后，`app/session-scope.cjs` 按平台、机器人账号和群生成共享 owner，`Conversations`、任务队列及供应商历史使用同一范围，话题切换、模式设置与任务管理同步到全群。通知偏好和公共模板、预设的作者权限继续使用真实用户 owner；群友任务仍使用独立群记忆。个人与共享记录分别保存，切换配置不会迁移或合并历史。

命令角色与参数权限由 `core/command-permissions.cjs` 统一定义。注册表拒绝没有角色声明的新命令，在执行、创建会话或请求服务前检查权限，并从同一策略生成按身份过滤的帮助。混合命令按子操作检查；共享群会话的变更提高到管理权限。群友入口单独应用全局管理账号与本群角色，普通状态查询不触发后台连接探测。公共库的管理覆盖仅向已认证的管理账号传递，普通账号和开放模式继续遵守原创建者限制。

## 兼容边界

- npm 包名、插件名、命令、配置项、默认路由和桥接协议 v2 保持不变。
- 新入队任务保存 `provider`，防止排队期间切换供应商后执行到另一个后台；旧记录只读推断。
- `contexts.chat/work/local`、ChatGPT `webThreadId`、本地历史、QQ owner 和配对令牌沿用原格式。
- Gemini / DeepSeek 会话号保存在 `contexts.chat.providers.<provider>.threadId`；ChatGPT 的 `webThreadId` 原位保留。`providerContextOf()` 隔离设置，`/chat new` 清除各后台远端编号但继承选择与设置。
- 浏览器旧任务缺少 provider 时仍按 ChatGPT 恢复；明确的未知供应商失败，不回退到 ChatGPT。
- ZIP、控制台导出、CLI 安装共用 `lib/extension-files.cjs` 白名单，包含嵌套供应商脚本，不包含开发机器配置。
- 重构后的扩展需要重新导出并重载，不能只复制根目录的几个脚本。

新增供应商和平台的步骤见 [扩展开发](extending.md)。已有轮次识别、多图提取、收据、重发及异常恢复规则见 [运行机制](runtime.md)。
