# 扩展开发

从仓库根目录运行本文中的命令。模块依赖和装配关系见[项目架构](architecture.md)，任务收据、发送游标和旧数据格式见[运行机制](runtime.md)。

## 复用 `ctx.chatgptBridge` 服务

外部 Koishi 插件可通过 `exports.inject = { optional: ['chatgptBridge'] }` 声明可选依赖，按需复用主桥能力（完整类型声明见 `index.d.ts`）：

- **提交生图并自动图文回传**：`images.findJob(key)` / `findImageJob(key)` 与 `images.submit(session, { key, prompt, caption, provider })` / `submitImage(...)`（支持声明了 `imageGeneration` 能力的网页供应商）。
- **直发单张命令图片**：`images.send(session, bytes, mime)` / `sendCommandImage(...)`，通过 `Platforms` 抽象路由到当前平台适配器发送。
- **直接调度网页任务**：`ctx.chatgptBridge.web.health()`、`hasPendingWork()`、`run(job, options)`（供外部插件直接共用 `WebBridge` 与浏览器自动启动；返回的图片片段自动携带绝对路径 `file` 与 `kind: 'generated' | 'webReference'`）。
- **查询任务与帮助元数据**：`tasks.current(session, id)` / `currentJob(...)`、`tasks.retry(session, id)` / `retry(...)` 与 `ctx.chatgptBridge.help`（`sections` / `describe` / `status`）。

## 按改动找代码和测试

| 准备调整 | 从这里开始 | 优先运行的回归测试 |
| --- | --- | --- |
| 加命令、别名或帮助分类 | `src/core/command-catalog.cjs` 为命令路由、权限角色、帮助分类与 Koishi 根命令的单一真相；处理函数在 `src/commands/` 按功能分组，权限校验在 `src/core/command-permissions.cjs`，Koishi 注册在 `src/adapters/koishi/register-commands.cjs`。 | `test/commands/registry.test.cjs`、`test/core/command-permissions.test.cjs`、`test/app/external-commands.test.cjs`、`test/index.test.cjs` |
| 改配置默认值或通知 | `src/core/config-schema.cjs` 定义 Koishi 表单，`src/core/config.cjs` 规范化运行时值。过程通知由 `notifyProgress` 控制，发送时机在 `src/app/bot.cjs`。 | `test/core/config.test.cjs`、`test/publishing.test.cjs`、`test/index.test.cjs` |
| 改 QQ 消息按钮菜单或控制台配置页 | 独立插件 `koishi-plugin-qq-button-menu`（仓库 `Koishi-QQ-Button-Menu`）的 `lib/` 负责命令发现、按钮排布与回调，`client/index.js` 提供配置页。主桥在 `src/index.cjs` 通过 `ctx.qqButtonMenu` 注册帮助分类。 | 菜单插件的 `test/qq-button-menu.test.cjs`、`test/client.test.cjs`，主桥的 `test/index.test.cjs` |
| 改任务恢复、结果拆分或重发 | `src/core/queue.cjs` 与 `src/core/job-store.cjs` 负责任务恢复，`src/lib/reply.cjs` 拆分结果，`src/app/delivery.cjs` 记录各段发送进度。 | `test/core/queue.test.cjs`、`test/core/job-store.test.cjs`、`test/lib/reply.test.cjs`、`test/app/delivery.test.cjs` |
| 改消息元素或图片文件解析 | `src/adapters/koishi/message.cjs` 负责文本、图片、QQ 群图片文件及引用解析，`src/lib/image.cjs` 负责 SSRF 校验与下载。 | `test/adapters/message.test.cjs`、`test/lib/image.test.cjs`、`test/index.test.cjs` |

改命令参数时，把普通用户、管理员和共享群会话放在同一组例子里，核对实际执行权限与 `/bridge.help` 显示一致。同步更新[命令速查](commands.md)和[权限表](command-permissions.md)。

改默认值时，同时验证省略配置、显式配置、重启后读取旧设置三种情况。用户可编辑的配置示例见 [koishi.example.yml](../koishi.example.yml)。

调整 QQ 消息按钮菜单时，核对 QQ 5 行 × 5 按钮上限、群回调重投去重和目标插件卸载后的按钮隐藏行为。主桥在带 `imageReply` 标记的任务完成和启动恢复时取第一张结果图，通过 `/task retry` 可取回已保存的图片与出处。

## 网页适配巡检

网页改版、站点错误集中出现或准备发布时，可以在源码仓库用 Codex 调用 `$bridge-web-audit`，巡检全部站点或指定功能。

```text
$bridge-web-audit 只读巡检全部站点，列出需要修复的问题、值得接入的新功能和待验证项。
$bridge-web-audit 只看 ChatGPT 聊天的模型菜单和即时设置，与上次同条件记录对比。
```

流程在 `.agents/skills/bridge-web-audit/SKILL.md`。先对照上次与本次网页，再核对当前源码如何定位控件、确认设置和取回结果。首次巡检也能判断现有适配是否匹配。默认不提交消息或更改网页设置，脱敏记录按站点保存在本机 `data/web-audits/`，未覆盖的环节另列补验方法。

只需查看源码声明的能力时，运行 `node .agents/skills/bridge-web-audit/scripts/baseline.cjs`，可追加站点 ID。该命令不访问网页。真实链路验收见[验证入口](#验证入口)。

## 新增网页供应商

ChatGPT、Gemini 和 DeepSeek 复用服务端网页适配器，各自维护站点 DOM 与浏览器工作流。接入第四个站点时，按以下顺序核对。

1. **登记能力与策略。** 在 `src/core/web-providers.cjs` 声明 `id`、模式、能力（`images` / `reasoning` / `webModel` / `nativeSkills` / `imageGeneration` / `collectWebImages`）、上下文存储策略、推理与网页模型策略及 `validThread`。`src/index.cjs` 会自动通过 `createWebProvider()` 装配，无需在 `queue.cjs`、`conversations.cjs` 或 `commands/modes.cjs` 中加供应商特判。
2. **接入浏览器与协议。** 在 `browser-extension/providers/<id>/` 实现 `page.js`、`worker.js`（以及可选的 `settings.js`，复用 `browser-extension/provider-settings.js` 通用驱动器）。Chrome 会序列化页面函数，DOM 辅助函数应放在该函数内。复用 `browser-extension/worker-state.js` 保存状态和恢复焦点。在 `browser-extension/background.js` 导入脚本、`browser-extension/providers.js` 登记工作流及其 `capabilities`（`bridge-client.js` 会自动聚合生成 `x-bridge-capabilities` 请求头），并在 `browser-extension/manifest.json` 的 `host_permissions` 添加站点域名。
3. **验证远端会话和设置。** `src/core/conversations.cjs` 根据 `web-providers.cjs` 的 `storage` 策略按供应商隔离会话。测试续聊、切换网站再切回、`/chat new` 清除绑定，以及已确认尚未提交时的一次失效恢复。
4. **接入配置和打包。** `/admin provider` 和 `defaultWebProvider` 自动读取 `WEB_PROVIDERS`。把新增脚本分别加入配对 ZIP 清单 `src/lib/extension-files.cjs` 和 `package.json` 的 `files`。在 `scripts/verify-package.cjs` 增加导出扩展的站点断言，运行 `npm run check:package`，确认装进 Koishi 的产物能加载新脚本和站点权限。

可参考 Gemini 的 `test/fixtures/gemini-text.json` 和 `test/gemini-page.test.cjs` 验证本轮回复归属，以 `test/gemini-worker.test.cjs` 验证附件、取消和恢复，再用 `test/core/gemini-context.test.cjs` 验证会话隔离。`capabilities` 中可声明 `images`、`reasoning`、`webModel`、`nativeSkills`，省略的能力视为不支持。

## 新增机器人平台

`src/core/platforms.cjs` 定义平台契约。`test/app/adapter-routing.test.cjs` 用替代平台和模型跑通了队列、持久化、发送与重发，可作为第一个用例。实际平台仍需接入 Koishi 适配器。

1. 在 `src/adapters/platforms/` 实现适配器，加入 `src/index.cjs` 的 `Platforms`。`accepts(session)` 负责平台白名单和群内触发条件。管理账号权限通过注入的 `Platforms.owner(session)` 识别，在 `adminUsers` 中配置对应平台返回的 owner 标识即可，无需改动 `src/core/command-permissions.cjs`。
2. `owner(session)` 提供持久化用户身份。保留已有 QQ 的用户键，为新平台标明平台及必要的机器人账号。`src/app/session-scope.cjs` 决定会话范围。用相同用户号、群号在两个平台上验证话题、任务重发和个人资源的隔离。
3. `read(session)` 输出有序文字和图片来源，可复用 `src/adapters/koishi/message.cjs`。`generationDeadline(session)` 返回绝对截止毫秒数，无平台期限时返回 `Infinity`。`isFresh`、`assertFresh`、`expiredMessage` 与 `label` 一起定义何时还能提交或发送，以及用户看到的提示。
4. `render(item, job, session)` 创建平台消息，`send(session, content, timeoutMs)` 在确认成功后返回。测文本长度、媒体限制、超时和部分发送后重发；应用层会在每次确认后推进游标。
5. 检查平台专属入口。按钮菜单与空白 @ 由独立的 `koishi-plugin-qq-button-menu` 负责，外部生图插件按提交的查重键（如消息或交互编号及其归属）去重。扩展第二个平台时，在相应可选插件中定义支持范围，并测试同号用户的命令可见性、消息去重和卡片归属。

## 必须保持的行为

- 入队时冻结供应商和设置。未支持的请求在提交前返回原因。
- 恢复前核对任务 ID、会话和提交证据。网页已提交时只继续收集本轮结果。
- 多图按本轮回复顺序返回，排除历史轮次、头像和输入附件。
- 按聊天顺序投递。分别保存生成收据和已确认的发送游标，供重启和手动重发使用。
- 平台身份隔离覆盖会话、技能和可重发的任务。扩展配对信息属于目标实例。

## 验证入口

在源码仓库运行。开发单个模块时可先定向执行表中的测试，例如 `node --test test/commands/registry.test.cjs test/core/command-permissions.test.cjs`。

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run check:package
```

`npm run check` 校验语法、版本、入口和扩展脚本导入。`npm test` 包含分层依赖、行为和跨模块集成。`npm run check:package` 实际打包主桥并在隔离的 Koishi 实例安装，验证控制台与配对扩展。标准验证使用本地回环服务，真实账号的收发另行验收。

### 性能与真实链路

- `npm run benchmark:queue` 验证任务索引、去重和历史正文懒加载；`npm run benchmark:conversations` 比对会话索引和原扫描的结果与耗时。
- `npm run validate:portrait` 验证 ChatGPT 原生技能、生图和同会话改图；`-- --resume 验收目录` 对符合条件的失败改图额外重试一次。`npm run validate:thread-recovery` 用不存在的会话编号验证聊天或工作模式下的恢复。默认端口 `5141`，用 `WEB_BRIDGE_PORT` 可指定空闲端口，配对扩展须指向同一端口。
- `npm run validate:gemini` 和 `npm run validate:deepseek` 使用对应网站；各自先加 `-- --prepare` 导出隔离扩展，再按站点说明执行。网页验收覆盖实际浏览器与模型，QQ 发送端使用模拟回执。见 [Gemini](gemini.md) 和 [DeepSeek](deepseek.md)。
