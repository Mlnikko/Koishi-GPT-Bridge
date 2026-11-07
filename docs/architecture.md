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

`chat` 默认使用 `chatgpt`，可用 `/provider gemini`、`/provider deepseek` 或 `defaultWebProvider` 选择其他网页；`work` 固定使用 `chatgpt`，`local` 默认使用 `lmstudio`。
注册表按明确的 provider ID 路由；缺少字段的旧记录才推断默认值。未知 ID 或不支持的模式直接失败。
能力声明控制图片输入、图片生成、推理设置、原生/本地技能和预设；具体实现仍须二次校验，
例如 LM Studio 的具体模型是否支持视觉。

## 目录与依赖

```text
src/
  index.cjs                    Koishi 装配入口
  commands/                    命令注册、参数与帮助
  app/                         用例编排、任务执行、共享回传
  core/                        会话、队列、模式、适配器契约与注册表
  adapters/
    providers/                 ChatGPT 恢复、Gemini/DeepSeek 会话、LM Studio 状态/模型
    platforms/                 平台策略：当前为 QQ
    koishi/                    Koishi 元素与引用消息转换
    transports/                网页桥接 HTTP、LM Studio HTTP 与持久化
  lib/                         回复工具、媒体、原子文件、扩展打包
browser-extension/
  background.js                配置、定时轮询、供应商分发
  providers.js                 明确注册已安装的网页工作流
  bridge-client.js             本机协议、参考图读取、结果上传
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
| `adapters/providers/chatgpt.cjs` | 绑定 thread、失效解绑、明确未提交时仅恢复一次；复用原期限 |
| `adapters/providers/gemini.cjs` | Gemini 独立会话绑定、能力声明，复用网页传输；仅明确未提交的失效会话恢复一次 |
| `adapters/providers/deepseek.cjs` | DeepSeek 独立会话、图片问答；模板请求作为文字提交，原样回传网页答复 |
| `adapters/platforms/qq.cjs` | 原有白名单/@门槛、270 秒生成预算、298 秒发送窗口和 QQ 确认规则 |

任务输入和结果使用有序片段，媒体保留本地资产引用；供应商不调用机器人发送接口，平台不读取网页 DOM。
`run()` 收到 `signal`、`remaining()`、`onProgress()`、`onThread()` 和当前话题。
结果持久化和跨重启恢复仍遵循原有收据规则。

## 兼容边界

- npm 包名、插件名、命令、配置项、默认路由和桥接协议 v2 保持不变。
- 新入队任务保存 `provider`，防止排队期间切换供应商后执行到另一个后台；旧记录只读推断。
- `contexts.chat/work/local`、ChatGPT `webThreadId`、本地历史、QQ owner 和配对令牌沿用原格式。
- Gemini / DeepSeek 会话号保存在 `contexts.chat.providers.<provider>.threadId`；ChatGPT 的 `webThreadId` 原位保留。`providerContextOf()` 隔离设置，`/new` 清除各后台远端编号但继承选择与设置。
- 浏览器旧任务缺少 provider 时仍按 ChatGPT 恢复；明确的未知供应商失败，不回退到 ChatGPT。
- ZIP、控制台导出、CLI 安装共用 `lib/extension-files.cjs` 白名单，包含嵌套供应商脚本，不包含开发机器配置。
- 重构后的扩展需要重新导出并重载，不能只复制根目录的几个脚本。

新增供应商和平台的步骤见 [扩展开发](extending.md)。已有轮次识别、多图提取、收据、重发及异常恢复规则见 [运行机制](runtime.md)。
