# 扩展开发

从仓库根目录运行本文中的命令。模块依赖和装配关系见[项目架构](architecture.md)，任务收据、发送游标和旧数据格式见[运行机制](runtime.md)。

## 注册自然语言操作

聊天模式（含群友模式 `@` 提及且后台非 `lmstudio` 时）下，图片插件可以在 `registerImageCommand` 的注册项中提供可选的 `natural`。其中 `match(text, session)` 对无关消息返回空值，对明确请求返回操作对象，需要网页识别时返回 `true`。`actions` 按操作名声明 `description`、`validate(decision)` 和 `run(session, decision, text, check)`。插件在每次发图前调用 `check()`，确保异步查询完成后仍能向原会话发送；调用 `ctx.chatgptBridge.sendCommandImage(session, bytes, mime)` 发图时会返回 QQ 消息 ID 回执，便于插件后续关联引用。无法识别时显示插件的 `clarify` 提示。

Bridge 只把本条用户文字和可用操作说明发送到独立的网页识别请求。它检查命令权限、参数和插件注册状态，普通聊天回复始终走原有消息流程。回归测试位于 `test/app/natural-commands.test.cjs`。

## 按改动找代码和测试

| 准备调整 | 从这里开始 | 优先运行的回归测试 |
| --- | --- | --- |
| 加命令、别名或帮助分类 | `src/commands/catalog.cjs` 定义路由与帮助。处理函数在 `src/commands/` 按功能分组，由 `index.cjs` 注册；角色与参数权限在 `src/core/command-permissions.cjs`。 | `test/commands/registry.test.cjs`、`test/core/command-permissions.test.cjs`、`test/index.test.cjs` |
| 改配置默认值或通知 | `src/core/config-schema.cjs` 定义 Koishi 表单，`src/core/config.cjs` 规范化运行时值。个人通知覆盖值由 `src/core/preferences.cjs` 保存，发送时机在 `src/app/bot.cjs`。 | `test/core/config.test.cjs`、`test/publishing.test.cjs`、`test/index.test.cjs` |
| 改 QQ 消息按钮菜单或控制台配置页 | 独立项目 `Koishi-QQ-Button-Menu` 的 `lib/` 负责命令发现、按钮排布与回调，`client/index.js` 提供配置页。主桥在 `src/index.cjs` 通过 `ctx.qqButtonMenu` 注册帮助分类。 | 菜单插件的 `test/qq-button-menu.test.cjs`、`test/client.test.cjs`，主桥的 `test/index.test.cjs` |
| 改任务恢复、结果拆分或重发 | `src/core/queue.cjs` 与 `src/core/job-store.cjs` 负责任务恢复，`src/lib/reply.cjs` 拆分结果，`src/app/delivery.cjs` 记录各段发送进度。 | `test/core/queue.test.cjs`、`test/core/job-store.test.cjs`、`test/lib/reply.test.cjs`、`test/app/delivery.test.cjs` |
| 改群画廊上传 | `src/app/generated-images.cjs` 发布结果事件。`packages/group-gallery/index.cjs` 订阅并管理生命周期，`packages/group-gallery/gallery-upload.cjs` 筛选群、持久化待传图片并重试。 | `packages/group-gallery/test/gallery-upload.test.cjs`、`test/app/generated-images.test.cjs` |
| 改 Studio 生图 | `src/app/studio-worker.cjs` 领取并回传工作台任务。涉及共享浏览器排队时，见[网页执行期限](runtime.md#网页执行期限)。 | `test/app/studio-worker.test.cjs`、`test/adapters/web-bridge.test.cjs` |
| 改自然语言操作或图片文件解析 | `src/app/natural-commands.cjs` 与 `src/adapters/koishi/message.cjs` 分别负责意图路由与消息附件提取。 | `test/app/natural-commands.test.cjs`、`test/adapters/message.test.cjs`、`test/index.test.cjs` |

改命令参数时，把普通用户、管理员和共享群会话放在同一组例子里，核对实际执行权限与 `/help` 显示一致。已有别名走同一处理函数。同步更新[命令速查](commands.md)和[权限表](command-permissions.md)。

改默认值时，同时验证省略配置、显式配置、重启后读取旧设置三种情况。以通知为例，`/notify` 返回当前用户在当前聊天中的有效值，已有的个人选择优先于实例默认值。用户可编辑的配置示例见 [koishi.example.yml](../koishi.example.yml)。

调整 QQ 消息按钮菜单时，核对 QQ 5 行 × 5 按钮上限、群回调重投去重和目标插件卸载后的按钮隐藏行为。主桥在带 `imageReply` 标记的任务完成和启动恢复时取第一张结果图，通过 `/task retry` 可取回已保存的图片与出处。

## 新增网页供应商

ChatGPT、Gemini 和 DeepSeek 复用服务端网页适配器，各自维护站点 DOM 与浏览器工作流。接入第四个站点时，按以下顺序核对。

1. **登记能力。** 在 `src/core/web-providers.cjs` 声明 `id`、模式、能力及 `validThread`。`src/index.cjs` 会为登记的站点调用 `src/adapters/providers/web.cjs` 中的 `createWebProvider()`。可选服务适配可参考 `src/adapters/providers/lmstudio.cjs`。`run(job, { chat, signal, remaining, onProgress, onThread })` 返回有序 `text`、`code`、`image` 片段。供应商共用的桥接由入口装配和关闭。自定义供应商提供 `id`、`label`、`modes`、`capabilities`、`run()` 和 `status()`，可用 `close()` 释放独占资源。
2. **接入浏览器与协议。** 在 `browser-extension/providers/<id>/` 实现 `page.js` 和 `worker.js`。Chrome 会序列化页面函数，DOM 辅助函数应放在该函数内。复用 `browser-extension/worker-state.js` 保存状态和恢复焦点。在 `browser-extension/background.js` 导入脚本、`browser-extension/providers.js` 登记工作流，并在 `browser-extension/manifest.json` 的 `host_permissions` 添加站点域名。在 `browser-extension/bridge-client.js` 的 `x-bridge-capabilities` 请求头声明新站点能力，并验证 `src/adapters/transports/web-bridge.cjs` 在旧扩展缺少该能力时拒绝派发。
3. **验证远端会话和设置。** `src/core/conversations.cjs` 按供应商绑定会话，ChatGPT 保留原有 `webThreadId`，其他网页使用独立的 `contexts.chat.providers.<id>`。测试续聊、切换网站再切回、`/chat new` 清除绑定，以及已确认尚未提交时的一次失效恢复。若支持网页模型或推理强度设置，对照 `src/commands/modes.cjs` 及 `src/core/web-model.cjs`、`src/core/reasoning.cjs` 验证取值。
4. **接入配置和打包。** `/admin provider` 和 `defaultWebProvider` 是网页切换入口；若群友模式也支持新站点，更新 `src/core/config-schema.cjs` 和 `src/core/config.cjs` 的 `groupFriendProvider` 取值。把新增脚本分别加入配对 ZIP 清单 `src/lib/extension-files.cjs` 和 `package.json` 的 `files`。在 `scripts/verify-package.cjs` 增加导出扩展的站点断言，运行 `npm run check:package`，确认装进 Koishi 的产物能加载新脚本和站点权限。

可参考 Gemini 的 `test/fixtures/gemini-text.json` 和 `test/gemini-page.test.cjs` 验证本轮回复归属，以 `test/gemini-worker.test.cjs` 验证附件、取消和恢复，再用 `test/core/gemini-context.test.cjs` 验证会话隔离。`capabilities` 中可声明 `images`、`reasoning`、`webModel`、`nativeSkills`、`localSkills`、`presets`，省略的能力视为不支持。

## 新增机器人平台

`src/core/platforms.cjs` 定义平台契约。`test/app/adapter-routing.test.cjs` 用替代平台和模型跑通了队列、持久化、发送与重发，可作为第一个用例。实际平台仍需接入 Koishi 适配器。

1. 在 `src/adapters/platforms/` 实现适配器，加入 `src/index.cjs` 的 `Platforms`。`accepts(session)` 负责平台白名单和群内触发条件。管理账号判断当前绑定 QQ；在 `src/core/command-permissions.cjs` 定义新平台的管理员身份，并检查帮助中的可见操作。
2. `owner(session)` 提供持久化用户身份。保留已有 QQ 的用户键，为新平台标明平台及必要的机器人账号。`src/app/session-scope.cjs` 决定会话范围。用相同用户号、群号在两个平台上验证话题、任务重发和个人资源的隔离。
3. `read(session)` 输出有序文字和图片来源，可复用 `src/adapters/koishi/message.cjs`。`generationDeadline(session)` 返回绝对截止毫秒数，无平台期限时返回 `Infinity`。`isFresh`、`assertFresh`、`expiredMessage` 与 `label` 一起定义何时还能提交或发送，以及用户看到的提示。
4. `render(item, job, session)` 创建平台消息，`send(session, content, timeoutMs)` 在确认成功后返回。测文本长度、媒体限制、超时和部分发送后重发；应用层会在每次确认后推进游标。
5. 检查平台专属入口。当前空白 @ 和帮助按钮回调从 `src/index.cjs` 进入 QQ。群画廊限定 QQ 群，QQ 趣味抽图按消息或交互编号及其归属去重。扩展第二个平台时，在相应可选插件中定义支持范围，并测试同号用户的命令可见性、消息去重和卡片归属。

## 必须保持的行为

- 入队时冻结供应商和设置。未支持的请求在提交前返回原因。
- 恢复前核对任务 ID、会话和提交证据。网页已提交时只继续收集本轮结果。
- 多图按本轮回复顺序返回，排除历史轮次、头像和输入附件。
- 按聊天顺序投递。分别保存生成收据和已确认的发送游标，供重启和手动重发使用。
- 平台身份隔离覆盖会话、资源和可重发的任务。扩展配对信息属于目标实例。

## 本地模型集成测试

`test/fixtures/koishi-plugin-lmstudio-0.1.0.tgz` 是独立仓库 Actions 生成的安装包，仅作为开发依赖进入集成测试。升级测试使用的插件版本时，从该仓库取得新的构建产物并更新锁文件。[构建记录](https://github.com/Mlnikko/Koishi-LMStudio/actions/runs/47801215734)

## 验证入口

在源码仓库运行。开发单个模块时可先定向执行表中的测试，例如 `node --test test/commands/registry.test.cjs test/core/command-permissions.test.cjs`。

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run check:package
```

`npm run check` 校验语法、版本、入口和扩展脚本导入。`npm test` 包含分层依赖、行为和跨模块集成。`npm run check:package` 实际打包并在隔离的 Koishi 实例安装，验证控制台与配对扩展。标准验证使用本地回环服务，真实账号的收发另行验收。

### 性能与真实链路

- `npm run benchmark:queue` 验证任务索引、去重和历史正文懒加载；`npm run benchmark:conversations` 比对会话索引和原扫描的结果与耗时。
- `npm run validate:lmstudio` 验证真实本地模型、续聊及重启保存（开发依赖已包含测试用 `koishi-plugin-lmstudio`，通过 Koishi 上下文装配运行）。`-- --vision` 测图片历史，`-- --presets` 测预设与权限。可用 `LM_STUDIO_BASE_URL`、`LM_STUDIO_MODEL`、`LM_STUDIO_API_KEY` 指定服务。
- `npm run validate:portrait` 验证 ChatGPT 原生技能、生图和同会话改图；`-- --resume 验收目录` 对符合条件的失败改图额外重试一次。`npm run validate:thread-recovery` 用不存在的会话编号验证聊天或工作模式下的恢复。默认端口 `5141`，用 `WEB_BRIDGE_PORT` 可指定空闲端口，配对扩展须指向同一端口。
- `npm run validate:gemini` 和 `npm run validate:deepseek` 使用对应网站；各自先加 `-- --prepare` 导出隔离扩展，再按站点说明执行。网页验收覆盖实际浏览器与模型，QQ 发送端使用模拟回执。见 [Gemini](gemini.md) 和 [DeepSeek](deepseek.md)。
