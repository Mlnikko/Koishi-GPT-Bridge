# 项目架构

主桥由 `src/index.cjs` 装配 QQ 消息、模型和任务队列。群画廊（`packages/group-gallery`）消费生成图片事件。QQ 消息按钮菜单由独立插件 `koishi-plugin-qq-button-menu` 提供，主桥通过 Koishi 服务向菜单注册帮助分类。Coser 盲盒（`koishi-plugin-coser`）、Danbooru 插画（`koishi-plugin-danbooru`）与本机 LM Studio（`koishi-plugin-lmstudio`）通过标准 Koishi 命令与服务机制协同。按改动查找源码和测试见[扩展开发](extending.md)。

## 运行关系

```mermaid
flowchart TD
  QQ["QQ 消息或按钮"] --> A["平台适配器、命令与 bot.cjs"]
  QQ -->|只 @ 机器人或点按钮| M["独立 QQ 消息按钮菜单"]
  A -->|无参帮助委托| M
  A -->|生成请求| Q["JobQueue：任务落盘与串行执行"]
  M -->|菜单按钮触发外部命令| EXT["独立 Koishi 插件（Danbooru / Coser / LM Studio 等）"]
  EXT -->|可选 chatgptBridge.submitImage| Q
  EXT -->|可选 chatgptBridge.web.run| W
  Q --> R["执行器与供应商注册表"]
  R -->|网页任务| W["WebBridge：串行执行网页任务"]
  W <--> B["浏览器扩展：ChatGPT / Gemini / DeepSeek"]
  Q -->|结果就绪| F["bot.cjs 完成回调"]
  F --> D["Delivery：按聊天发送到 QQ"]
  F -->|chatgpt-bridge/generated-images| G["群画廊插件：匹配指定群 → 上传队列 → 画廊"]
```

QQ 的 `JobQueue` 串行生成。结果落盘后先释放生成位置，再由完成回调安排发送，因此一条慢速 QQ 图片回复可以与下一条任务的生成同时进行。

- **群画廊**由 `koishi-plugin-group-gallery` 启用。普通任务或外部生图插件的网页结果就绪时，通过 `chatgpt-bridge/generated-images` 发布带原 Koishi 会话的事件，载荷包含 `jobId`、`provider`、`platform`、`isDirect`、`channelId`、`conversation` 和结果图片绝对路径列表 `files`。画廊插件筛选目标 QQ 群的 ChatGPT 结果，独立排队、上传和重试。

| 概念 | 当前取值 | 职责 |
| --- | --- | --- |
| mode | `chat` / `work` | 用户的操作方式及独立上下文 |
| provider | `chatgpt` / `gemini` / `deepseek` | 网页任务执行、能力声明、远端上下文 |
| platform | `qq` | 授权、用户身份、消息转换、发送与回复期限 |

`chat` 默认使用 `chatgpt`，可用 `/admin provider gemini`、`/admin provider deepseek` 或 `defaultWebProvider` 选择其他网页；`work` 固定使用 `chatgpt`。
注册表按明确的 provider ID 路由；缺少字段的旧记录才推断默认值。未知 ID 或不支持的模式直接失败。
能力声明控制图片输入、推理设置、网页模型与原生技能；本机模型推理完全交由独立插件 `koishi-plugin-lmstudio`（`/lm`）承担。

## 目录与依赖

```text
src/
  index.cjs                    Koishi 装配入口（纯组装根）
  commands/                    命令路由、参数校验与业务命令组
  app/                         用例编排、对外服务门面、生图策略、浏览器启动、安装向导与共享回传
  core/                        会话、队列/策略、命令目录单一真相、权限、供应商策略声明与注册表
  adapters/
    providers/                 网页共用恢复与状态
    platforms/                 平台策略：当前为 QQ
    koishi/                    Koishi 元素/引用解析与原生命令注册
    transports/                网页桥接 HTTP（web-bridge）、协议与错误归类（web-protocol）、产物落盘（web-artifacts）
  lib/                         回复工具、媒体、原子文件、系统保存窗口、扩展打包
packages/
  group-gallery/               独立群画廊插件、上传队列与测试
browser-extension/
  background.js                配置、定时轮询、供应商分发
  providers.js                 明确注册已安装的网页工作流与能力声明
  bridge-client.js             本机协议、动态能力头、参考图读取、结果上传
  worker-state.js              共用状态保存、临时焦点与恢复
  provider-settings.js         站点无关的网页模型/思考开关通用状态机驱动器
  providers/chatgpt/           ChatGPT 状态机、会话/草稿/提交保护与 DOM 操作
  providers/gemini/            Gemini 工作流、DOM、专属设置（settings.js）与完整尺寸图片读取
  providers/deepseek/          DeepSeek 工作流、DOM、专属设置（settings.js）与附件解析
  popup.*                      状态显示
client/                        Koishi 控制台安装向导（ZIP）
scripts/                       安装、打包、诊断与发布脚本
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
| 供应商适配器 | `id / label / modes / capabilities / run / status`，可选 `close` |
| `core/platforms.cjs` | 按 `session.platform` 查询平台；未注册的平台不通过授权过滤 |
| 平台适配器 | `accepts / owner / read / generationDeadline / expiredMessage / isFresh / assertFresh / render / send` |
| `adapters/koishi/register-commands.cjs` | 将主桥根命令原生注册到 Koishi Commander，无前导 `/` 的普通文本经 `argv.next()` 放行给对话 |
| `app/engines.cjs` | 执行前校验话题和任务已保存的 mode/provider，将剩余超时预算和取消信号交给供应商 |
| `app/delivery.cjs` | 按聊天串行回传、持久化游标、关闭后停止、显式重发；平台负责媒体编码和确认 |
| `app/browser-launcher.cjs` | 可选的首选/后备启动及新心跳等待，合并并发请求、分配等待预算；等待者全部取消后停止顺延，通过注入函数选择和启动浏览器，不退出用户浏览器 |
| `core/web-providers.cjs` | 网页供应商 ID、模式、能力、上下文槽位、推理/模型策略与会话编号校验的单一真相 |
| `core/command-catalog.cjs` | 主桥命令目录、权限角色、群共享变更保护、帮助分类与 Koishi 原生根命令的单一真相 |
| `core/job-policy.cjs` | 可注入队列任务策略，将带文案生图的长度上限、查重键、输出裁剪与恢复语义与通用队列解耦 |
| `app/bridge-service.cjs` | `ctx.chatgptBridge` 冻结服务门面（`web` / `help` / `images` / `tasks` 及顶层兼容别名），自动补充结果图片绝对路径与 `kind` |
| `app/image-jobs.cjs` | 外部带文案生图任务的提交编排与双段图文 `Delivery` 策略 |
| `adapters/providers/web.cjs` | 根据注册信息创建网页适配器，隔离各站点会话。确认原会话已失效且任务尚未提交时，可在新会话尝试一次 |
| `adapters/platforms/qq.cjs` | 原有白名单/@门槛、270 秒提交窗口、298 秒发送窗口和 QQ 确认规则 |
| `packages/group-gallery/` | 独立群画廊插件：监听 `chatgpt-bridge/generated-images`，持久化待传图片并退避重试 |

供应商的 `run()` 收到 `signal`、`remaining()`、`onProgress()`、`onThread()` 和当前话题，返回有序的文字、代码或图片片段。媒体保留本地资产引用，平台负责转成 QQ 消息。`core/job-store.cjs` 保存任务，`app/delivery.cjs` 在平台确认每一段后推进发送游标。收据和重发规则见[运行机制](runtime.md)。

网页传输由入口创建，并通过 `Providers` 的 `onClose` 回调统一关闭。浏览器扩展按站点维护工作流和 DOM 操作，`worker-state.js` 共用状态保存及焦点恢复。

### 会话归属与权限

- **普通对话**由 `Conversations` 按用户和聊天索引。打开 `groupChatShared` 后，`app/session-scope.cjs` 用平台、机器人账号和群构造共享 owner，供话题、队列和供应商历史共用。通知偏好仍按实际用户保存。
- **命令权限**由 `core/command-permissions.cjs` 定义。注册表在执行命令前检查角色及参数，并据此生成可见帮助。共享群会话的变更检查管理权限，详见[命令权限](command-permissions.md)。

## QQ 消息按钮菜单与外部插件桥接服务

| 变更点 | 当前实现 |
| --- | --- |
| QQ 消息按钮菜单 | 独立插件 `koishi-plugin-qq-button-menu` 负责指令发现、按钮排布和控制台 `/qq-button-menu` 页面。主桥通过可选服务 `ctx.qqButtonMenu` 注册帮助分类，并委托无参 `/bridge.help` 发送菜单。 |
| 外部命令回调 | 菜单插件的 `lib/qq.cjs` 对 `INTERACTION_CREATE` 重投去重，并通过 `<passive eventId seq>` 包装 QQ 被动回复。 |
| 桥接生图与网页服务 | 外部插件通过可选服务 `ctx.chatgptBridge` 接入：`images`（`findJob` / `submit` / `send`）、`tasks`（`current` / `retry`）、`web`（`health` / `hasPendingWork` / `run`，图片片段自动携带解析后的 `file` 路径与 `kind`）和 `help`（`sections` / `describe` / `status`），并保留原有顶层兼容别名，类型定义见 `index.d.ts`。 |
| 选图与恢复 | `core/job-policy.cjs` 通过可注入策略钩子在带文案生图任务完成或重启恢复时取第一张图，`JobQueue` 的通用 `byLookupKey` 索引保证 `findImageJob(key)` 为 O(1) 查询。纯文字结果按生图失败处理。 |
| 群画廊解耦 | 外部生图插件在调用 `submitImage()` 时可显式传入 `publishToGallery: true`（如独立插件 `koishi-plugin-coser`），主桥不再硬编码特定插件前缀或文案规则。 |
| 发送与重取 | `app/delivery.cjs` 与 QQ 适配器先发送原生图片，再发送图文出处。两段分别记录回执，`/task retry` 从未确认的片段继续发。 |

## 兼容边界

- 配置键 `chatgpt-bridge` 对应 npm 包 `koishi-plugin-chatgpt-bridge`，插件导出名与默认数据目录统一为 `chatgpt-bridge`。网页扩展和服务端使用桥接协议 v2。
- 新入队任务保存 `provider`，防止排队期间切换供应商后执行到另一个后台。
- `conversations.json` 使用严格的 v2 网页结构（仅 `chat` / `work`），不识别的版本或模式会拒绝加载且不改写磁盘；`jobs/` 中无法识别的历史任务目录会自动跳过并保留在磁盘；`koishi.yml` 中的废弃配置键会在归一化时按白名单自动剥离。
- Gemini / DeepSeek 会话号保存在 `contexts.chat.providers.<provider>.threadId`；ChatGPT 的 `webThreadId` 原位保留。`providerContextOf()` 隔离设置，`/chat new` 清除各后台远端编号但继承选择与设置。
- 网页回调与图片上传必须显式携带匹配的 `provider`；未知或不匹配的供应商直接拒绝。
- ZIP、控制台导出、CLI 安装共用 `lib/extension-files.cjs` 白名单，包含嵌套供应商脚本，不包含开发机器配置。
- 重构后的扩展需要重新导出并重载，不能只复制根目录的几个脚本。

新增供应商和平台的步骤见 [扩展开发](extending.md)。已有轮次识别、多图提取、收据、重发及异常恢复规则见 [运行机制](runtime.md)。
