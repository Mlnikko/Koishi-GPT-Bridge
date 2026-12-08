# 项目架构

主桥由 `src/index.cjs` 装配 QQ 消息、模型和任务队列。群画廊（`packages/group-gallery`）消费生成图片事件。QQ 消息按钮菜单由独立插件 `koishi-plugin-qq-button-menu` 提供，主桥通过 Koishi 服务向菜单注册帮助分类。Coser 盲盒（`koishi-plugin-coser`）、Danbooru 插画（`koishi-plugin-danbooru`）与本机 LM Studio（`koishi-plugin-lmstudio`）通过标准 Koishi 命令与服务机制协同。站点生图工作台（Studio）由主桥接装配。按改动查找源码和测试见[扩展开发](extending.md)。

## 运行关系

```mermaid
flowchart TD
  QQ["QQ 消息或按钮"] --> A["平台适配器、命令与 bot.cjs"]
  QQ -->|只 @ 机器人或点按钮| M["独立 QQ 消息按钮菜单"]
  A -->|无参帮助委托| M
  A -->|生成请求| Q["JobQueue：任务落盘与串行执行"]
  M -->|菜单按钮触发外部命令| EXT["独立 Koishi 插件（Danbooru / Coser / LM Studio 等）"]
  EXT -->|可选 chatgptBridge.submitImage| Q
  Q --> R["执行器与供应商注册表"]
  R -->|本地任务| L["可选 koishi-plugin-lmstudio 服务"]
  R -->|网页任务| W["WebBridge：串行执行网页任务"]
  S["StudioWorker（可选）"] -->|ChatGPT 生图| W
  W <--> B["浏览器扩展：ChatGPT / Gemini / DeepSeek"]
  Q -->|结果就绪| F["bot.cjs 完成回调"]
  F --> D["Delivery：按聊天发送到 QQ"]
  F -->|chatgpt-bridge/generated-images| G["群画廊插件：匹配指定群 → 上传队列 → 画廊"]
```

QQ 的 `JobQueue` 串行生成。结果落盘后先释放生成位置，再由完成回调安排发送，因此一条慢速 QQ 图片回复可以与下一条任务的生成同时进行。

- **Studio** 由 `dataDir/studio-worker.json` 启用。`app/studio-worker.cjs` 轮询站点并按租约领取任务，直接调用 `WebBridge.run()`，从结果收据取图后回传工作台。任务目录按站点 URL 隔离。Studio 与 QQ 共用网页执行队列，QQ 取得执行机会时复核提交期限。[网页执行期限](runtime.md#网页执行期限)
- **群画廊**由 `koishi-plugin-group-gallery` 启用。普通任务、仍有效的群友任务或 Coser 盲盒结果就绪时，主桥接在投递 QQ 前通过 `app/generated-images.cjs` 发布 `chatgpt-bridge/generated-images`。事件按原 Koishi 会话过滤，载荷包含 `jobId`、`provider`、`platform`、`isDirect`、`channelId`、`conversation` 和结果图片绝对路径列表 `files`。画廊插件筛选目标 QQ 群的 ChatGPT 结果，独立排队、上传和重试。

| 概念 | 当前取值 | 职责 |
| --- | --- | --- |
| mode | `chat` / `work` / `local` | 用户的操作方式及独立上下文 |
| provider | `chatgpt` / `gemini` / `deepseek` / `lmstudio` | 任务执行、能力声明、远端上下文 |
| platform | `qq` | 授权、用户身份、消息转换、发送与回复期限 |

`chat` 默认使用 `chatgpt`，可用 `/admin provider gemini`、`/admin provider deepseek` 或 `defaultWebProvider` 选择其他网页；`work` 固定使用 `chatgpt`，`local` 默认使用 `lmstudio`。
注册表按明确的 provider ID 路由；缺少字段的旧记录才推断默认值。未知 ID 或不支持的模式直接失败。
能力声明控制图片输入、推理设置、原生/本地技能和预设；具体实现仍须二次校验，
例如 LM Studio 的具体模型是否支持视觉。

## 目录与依赖

```text
src/
  index.cjs                    Koishi 装配入口
  commands/                    命令注册、参数与帮助
  app/                         用例编排、任务执行、自然语言操作与共享回传
  core/                        会话、队列、模式、适配器契约与注册表
  adapters/
    providers/                 网页共用恢复与状态、可选 LM Studio 服务适配
    platforms/                 平台策略：当前为 QQ
    koishi/                    Koishi 元素与引用消息转换
    transports/                网页桥接 HTTP 与持久化
  lib/                         回复工具、媒体、原子文件、扩展打包
packages/
  group-gallery/               群画廊插件、上传队列及测试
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
| `app/engines.cjs` | 执行前校验话题和任务已保存的 mode/provider，将剩余超时预算和取消信号交给供应商 |
| `app/delivery.cjs` | 按聊天串行回传、持久化游标、关闭后停止、显式重发；平台负责媒体编码和确认 |
| `app/browser-launcher.cjs` | 可选的首选/后备启动及新心跳等待，合并并发请求、分配等待预算；等待者全部取消后停止顺延，通过注入函数选择和启动浏览器，不退出用户浏览器 |
| `core/group-memory.cjs` | 按平台、机器人账号和群保存有界消息、去重记录、群设置和随机限频；构造上下文快照 |
| `app/group-friend.cjs` | 指定群采集、管理员命令、随机触发、群内生成/发送互斥及过期任务保护 |
| `app/natural-commands.cjs` | 聊天模式与群友 `@` 提及下的自然语言操作路由、本地匹配、独立网页意图分类、权限与参数校验 |
| `core/web-providers.cjs` | 网页供应商 ID、模式、能力声明、会话编号校验的统一来源 |
| `adapters/providers/web.cjs` | 根据注册信息创建网页适配器，隔离各站点会话。确认原会话已失效且任务尚未提交时，可在新会话尝试一次 |
| `adapters/platforms/qq.cjs` | 原有白名单/@门槛、270 秒提交窗口、298 秒发送窗口和 QQ 确认规则 |

供应商的 `run()` 收到 `signal`、`remaining()`、`onProgress()`、`onThread()` 和当前话题，返回有序的文字、代码或图片片段。媒体保留本地资产引用，平台负责转成 QQ 消息。`core/job-store.cjs` 保存任务，`app/delivery.cjs` 在平台确认每一段后推进发送游标。收据和重发规则见[运行机制](runtime.md)。

网页传输由入口创建，并通过 `Providers` 的 `onClose` 回调统一关闭。浏览器扩展按站点维护工作流和 DOM 操作，`worker-state.js` 共用状态保存及焦点恢复。

### 会话归属与权限

- **普通对话**由 `Conversations` 按用户和聊天索引。打开 `groupChatShared` 后，`app/session-scope.cjs` 用平台、机器人账号和群构造共享 owner，供话题、队列和供应商历史共用。通知偏好和公共资源作者仍按实际用户保存。
- **群友回复**使用群记忆快照和独立的上下文预算，复用 QQ 队列。发送前会核对记忆版本（epoch），确认送达后才逐段写回。采集范围、随机触发和管理员设置见[群友模式](group-friend.md)。
- **命令权限**由 `core/command-permissions.cjs` 定义。注册表在执行命令前检查角色及参数，并据此生成可见帮助。共享群会话的变更与群友管理分别检查相应权限，详见[命令权限](command-permissions.md)。

## QQ 消息按钮菜单与外部插件桥接服务

| 变更点 | 当前实现 |
| --- | --- |
| QQ 消息按钮菜单 | 独立插件 `koishi-plugin-qq-button-menu` 负责指令发现、按钮排布和控制台 `/qq-button-menu` 页面。主桥通过可选服务 `ctx.qqButtonMenu` 注册帮助分类，并委托无参 `/bridge.help` 发送菜单。 |
| 外部命令回调 | 菜单插件的 `lib/qq.cjs` 对 `INTERACTION_CREATE` 重投去重，并通过 `<passive eventId seq>` 包装 QQ 被动回复。 |
| 桥接生图服务 | 外部插件通过可选服务 `ctx.chatgptBridge` 接入：`findImageJob(key)`、`submitImage(session, { key, prompt, caption, publishToGallery })` 与 `sendCommandImage()`；同时保留 `registerImageCommand()` 兼容历史扩展与自然语言 `natural` 操作。 |
| 选图与恢复 | `core/queue.cjs` 的 `jobOutput()` 在带 `imageReply` 标记的任务完成或重启恢复时取第一张图。纯文字结果按生图失败处理。 |
| 群画廊解耦 | 外部生图插件在调用 `submitImage()` 时可显式传入 `publishToGallery: true`（如独立插件 `koishi-plugin-coser`），主桥不再硬编码特定插件前缀或文案规则。 |
| 发送与重取 | `app/delivery.cjs` 与 QQ 适配器先发送原生图片，再发送图文出处。两段分别记录回执，`/task retry` 从未确认的片段继续发。 |

## 兼容边界

- 配置键 `chatgpt-bridge` 对应 npm 包 `koishi-plugin-chatgpt-bridge`，插件导出名与默认数据目录统一为 `chatgpt-bridge`。网页扩展和服务端使用桥接协议 v2。
- 新入队任务保存 `provider`，防止排队期间切换供应商后执行到另一个后台。
- `contexts.chat/work/local`、ChatGPT `webThreadId`、本地历史、QQ owner 和配对令牌使用统一 v2 结构。
- Gemini / DeepSeek 会话号保存在 `contexts.chat.providers.<provider>.threadId`；ChatGPT 的 `webThreadId` 原位保留。`providerContextOf()` 隔离设置，`/chat new` 清除各后台远端编号但继承选择与设置。
- 网页回调与图片上传必须显式携带匹配的 `provider`；未知或不匹配的供应商直接拒绝。
- ZIP、控制台导出、CLI 安装共用 `lib/extension-files.cjs` 白名单，包含嵌套供应商脚本，不包含开发机器配置。
- 重构后的扩展需要重新导出并重载，不能只复制根目录的几个脚本。

新增供应商和平台的步骤见 [扩展开发](extending.md)。已有轮次识别、多图提取、收据、重发及异常恢复规则见 [运行机制](runtime.md)。
