# 扩展开发

从仓库根目录运行命令。先查[模块依赖](architecture.md)或[运行机制](runtime.md)。开发独立插件可直接看[主桥接口](#复用-ctxchatgptbridge-服务)。

## 按改动找代码和测试

下表列出优先检查的文件，测试路径可直接传给 `node --test`。

| 改动 | 实现入口 | 回归测试 |
| --- | --- | --- |
| 启动、重载、资源释放 | `src/index.cjs`、`src/core/queue.cjs` | `test/app/startup.test.cjs`、`test/app/reload.test.cjs` |
| 配置与过程通知 | `src/core/config-schema.cjs`、`src/core/config.cjs`、`src/app/bot.cjs` | `test/core/config.test.cjs`、`test/publishing.test.cjs` |
| 命令、角色、别名与帮助 | `src/core/command-catalog.cjs`、`src/core/command-permissions.cjs`、`src/commands/` | `test/commands/registry.test.cjs`、`test/core/command-permissions.test.cjs` |
| Koishi 前缀、同名指令、按钮菜单 | `src/adapters/koishi/register-commands.cjs`、`src/index.cjs` | `test/app/koishi-routing.test.cjs`、`test/app/external-commands.test.cjs`、`test/index.test.cjs` |
| 话题、技能与旧数据迁移 | `src/core/conversations.cjs`、`src/core/skills.cjs` | `test/core/conversations.test.cjs`、`test/core/skills.test.cjs`、`test/app/bot.test.cjs` |
| 消息、图片下载与引用 | `src/adapters/koishi/message.cjs`、`src/lib/image.cjs` | `test/adapters/message.test.cjs`、`test/lib/image.test.cjs` |
| 队列、取消与重启 | `src/core/queue.cjs`、`src/core/job-store.cjs` | `test/core/queue.test.cjs`、`test/core/job-store.test.cjs` |
| 拆分回复与重发 | `src/lib/reply.cjs`、`src/app/delivery.cjs` | `test/lib/reply.test.cjs`、`test/app/delivery.test.cjs` |
| 插件接口与事件 | `src/app/bridge-service.cjs`、`src/app/generated-images.cjs`、`index.d.ts` | `test/app/bridge-service.test.cjs`、`test/feature-plugins-koishi.test.cjs` |
| 网站、能力与协议 | [新增网页供应商](#新增网页供应商)、`src/adapters/transports/` | `test/provider-contract.test.cjs`、`test/adapters/web-bridge.test.cjs` |
| 扩展安装与控制台 | `src/app/onboarding.cjs`、`client/index.js`、`src/lib/extension-files.cjs` | `test/app/onboarding.test.cjs`、`test/app/onboarding-client.test.cjs` |
| 资料空间下载与回收站 | `browser-extension/library/`、`browser-extension/popup.js` | `test/browser-library.test.cjs`、`test/browser-library-downloads.test.cjs`、`test/browser-library-popup.test.cjs` |
| 真实验收脚本 | `scripts/validation-bridge.cjs`、`scripts/validate-*-live.cjs` | `test/validation-bridge.test.cjs` |

## 复用 `ctx.chatgptBridge` 服务

同进程插件可声明 `exports.inject = { optional: ['chatgptBridge'] }`。服务调用跳过主桥消息中间件。先用 `canAccess` 检查 Koishi 过滤器、私聊名单或群聊开关，再由调用方核对角色和触发条件。按钮回调无需重新 @。

| 调用 | 用途 |
| --- | --- |
| `images.keyFor`、`images.findJob`、`images.submit` | 生成去重键、查找或提交独立生图任务。主桥负责排队与图文投递。 |
| `images.send(session, bytes, mime)` | 通过平台适配器直接发送一张图片。 |
| `tasks.current(session, id?)`、`tasks.retry(session, id?)` | 查询任务快照或重发结果。省略编号时优先查当前话题。 |
| `web.health()`、`web.hasPendingWork()`、`web.run(job, options)` | 读取连接状态、检查直连及队列任务、直接调用网页。 |
| `help.sections`、`help.describe`、`help.status` | 按会话与角色生成帮助内容。 |

`tasks.current` 和旧别名 `currentJob` 返回顶层冻结的独立快照。旧任务可能保留 `work`。拆分后的 `sessionId` 对应[迁移后的话题](runtime.md#状态落盘)，历史记录可缺少 `topicVersion`，独立生图不绑定话题。完整类型与兼容别名见 `index.d.ts`，改接口时同步更新 `test/fixtures/bridge-consumer.ts` 和行为测试。

### 生图与事件

在调用方已授权的命令中，用稳定的消息或交互编号去重。去重键在整个数据目录内共享，`keyFor` 同时纳入插件、平台、机器人、频道和用户。

```js
const bridge = ctx.chatgptBridge
if (!bridge?.canAccess(session) || !session.messageId) return
const key = bridge.images.keyFor(session, 'my-image-plugin', session.messageId)
return bridge.images.submit(session, { key, prompt, caption, provider: 'chatgpt' })
```

`images.submit` 支持 ChatGPT 和 Gemini。普通对话取回生成图时触发 `chatgpt-bridge/generated-images`，`files` 只含生成图的绝对路径。独立生图需传 `publishToGallery: true` 才触发。事件发生在 QQ 投递之前。

### 直连网页

- 调用方分配唯一的 `job.id` 和独立的 `job.dir`，准备输入文件，取走结果后清理。图片片段含绝对路径 `file` 以及 `kind`（`generated` 或 `webReference`）。
- 续聊传 `job.threadId`，新会话省略。用 `options.onThread` 按站点与调用者保存编号。无效或冲突的编号返回 `thread_invalid`。
- `options.timeoutMs` 覆盖可选的浏览器启动（`ensureBrowser`）、排队与执行。排队超时返回 `reply_expired`，取消用 `options.signal`。
- ChatGPT 的 `mode` 可省略或填 `'chat'`。原生技能用 `skill: { name: 'summarize-text' }`，网页账号需已安装。强度用 `reasoningEffort: 'medium'` 等名称，省略则跟随网页。新任务不接受 `work` 和数字档位。

## 新增网页供应商

1. 在 `src/core/web-providers.cjs` 登记 ID、`modes: ['chat']`、`capability`、`storage`、`validThread` 和设置策略。按实声明 `images`、`reasoning`、`webModel`、`nativeSkills`、`imageGeneration`、`collectWebImages`。模型或推理选项另需 `settingsCapability`。入口、`/admin provider` 与 `defaultWebProvider` 读取同一注册表。
2. 在 `browser-extension/providers/<id>/` 实现 `page.js`、`worker.js` 和可选的 `settings.js`。页面函数须能独立序列化，DOM 辅助函数放在函数内。复用 `worker-state.js` 和 `provider-settings.js` 处理提交、恢复焦点与选项确认。
3. 在 `background.js` 导入脚本，在 `providers.js` 登记工作流及能力。核对 `bridge-client.js` 生成的 `x-bridge-capabilities`、`popup.js` 的站点来源和 `manifest.json` 的 `host_permissions`。
4. 同步 `index.d.ts`、`src/lib/extension-files.cjs`、`package.json` 的 `files` 和 `scripts/verify-package.cjs` 的导出检查。运行 `npm run check:package`。

参考 `test/gemini-page.test.cjs`、`test/gemini-worker.test.cjs` 和 `test/core/gemini-context.test.cjs`，覆盖本轮回复识别、附件、取消、切换站点、重开话题与[一次失效恢复](runtime.md#固定期限与一次失效恢复)。

## 新增机器人平台

按 `src/core/platforms.cjs` 的契约在 `src/adapters/platforms/` 实现适配器，加入 `src/index.cjs` 的 `Platforms`。先用 `test/app/adapter-routing.test.cjs` 验证替代平台，再接入真实 Koishi 适配器。

- `accepts` 判断消息触发条件。按钮等需要单独判断访问资格时实现 `canAccess`。`owner` 返回持久化身份，供 `adminUsers` 匹配。保留旧 QQ 键，新平台按平台和必要的机器人账号隔离同号用户。
- `read` 输出有序图文。`generationDeadline` 返回绝对毫秒时间戳，无期限用 `Infinity`。`isFresh`、`assertFresh` 和 `expiredMessage` 定义回复窗口与过期提示。
- `render` 转换消息，`send` 等待平台确认。测试媒体限制、部分失败和重发。另查可选插件的按钮、去重与资源归属。

## 必须保持的行为

- 用真实 Koishi App 测试不同前缀、注册顺序、同名命令和普通聊天。核对私聊、群 @、共享群和管理权限，保持[命令](commands.md)、[角色](command-permissions.md)与帮助一致。
- 改配置时检查省略、显式配置和旧数据重载，同步 [koishi.example.yml](../koishi.example.yml)。改存储键前先验证旧任务和会话能恢复。
- 入队固定站点与选项。提交状态未知时不自动重发。分开保存生成收据与逐段回执，测试取消、超时和热重载后的迟到回调。

## 验证入口

新检出先执行 `npm ci --ignore-scripts`。修复缺陷先用表中的测试复现，再执行全量检查。

```sh
node --test test/commands/registry.test.cjs test/core/command-permissions.test.cjs
npm run check
npm test
git diff --check
```

CLI、扩展、控制台或发行清单变更时运行 `npm run check:package`，在隔离 Koishi 实例验收实际安装包、配对扩展和 TypeScript 示例。工作区子插件变更另跑 `npm run pack:plugins`。详见[发布流程](publishing.md)。

### 网页适配巡检

只看源码能力可运行 `node .agents/skills/bridge-web-audit/scripts/baseline.cjs`，可追加站点 ID。网页改版时可在 Codex 调用 `$bridge-web-audit`，例如「只读核对 ChatGPT 模型菜单与即时设置」。默认不提交消息或修改网页偏好，脱敏记录保存在本机 `data/web-audits/`。

### 性能与真实链路

`npm run benchmark:queue` 测索引、去重和历史正文懒加载。`npm run benchmark:conversations` 比较话题索引和扫描结果。

**下列网页验收会使用登录账号并可能消耗额度。** 先确认站点、账号、操作范围与空闲端口。QQ 端使用模拟回执，真实送达需另验。不要提交配对配置、会话 URL 或未脱敏记录。

| 命令 | 范围与准备 |
| --- | --- |
| `npm run validate:portrait` | ChatGPT 原生技能、生图和同话题改图。加 `-- --resume 验收目录` 可对符合条件的失败改图再试一次。 |
| `npm run validate:thread-recovery` | ChatGPT 文字及图文话题的失效恢复与续聊。只验图文加 `-- --image-only`。 |
| `npm run validate:gemini`、`npm run validate:deepseek` | 先分别加 `-- --prepare` 导出隔离扩展，再按 [Gemini](gemini.md) 或 [DeepSeek](deepseek.md) 说明运行。 |

两个 ChatGPT 脚本默认使用端口 `5141`，可用 `WEB_BRIDGE_PORT` 指定空闲端口。脚本从仓库的 `data/` 读取配对令牌，扩展须与验收端口及令牌匹配。验收产物默认在 `data/acceptance/`。
