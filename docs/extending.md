# 扩展开发

本文描述代码接入点。ChatGPT、Gemini 和 DeepSeek 共用服务端网页适配器工厂，各有独立浏览器工作流；Telegram 尚未接入。
先实现具体适配器及契约测试，再增加用户配置与命令；不要仅开放域名或移除 QQ 过滤。

## 新增网页供应商

1. 共用网页桥接的站点在 `src/core/web-providers.cjs` 登记稳定唯一的 ID、模式和能力，
   由 `src/adapters/providers/web.cjs` 的 `createWebProvider()` 创建适配器。
   使用其他协议或恢复策略时，在 `src/adapters/providers/` 实现独立供应商。
   `run(job, { chat, signal, remaining, onProgress, onThread })` 返回 `text/code/image` 有序片段。
   多次网络尝试共用 `remaining()`；取消时停止后续动作，不能盲目重发已经提交的请求。
2. 在 `browser-extension/providers/<id>/` 实现独立的页面函数和工作流。
   页面函数会被 `executeScript` 序列化，所有 DOM 辅助函数须置于函数内。
   `worker-state.js` 提供共用的状态保存与焦点恢复，不包含站点 DOM 或任务阶段。
   ChatGPT 的 Work、技能、消息 ID、历史稳定判定、图片画廊不能直接当成其他网站的约定。
3. 在 `browser-extension/providers.js` 注册工作流，在入口显式导入脚本，加入限定的 host permission。
   注册表只接受代码中安装的供应商；任务不能指定任意 URL 或脚本路径。
4. 实现或扩展对应传输协议。当前 `adapters/transports/web-bridge.cjs` 支持已登记的 ChatGPT/Gemini/DeepSeek，
   会话 ID 校验来自 `core/web-providers.cjs`。新增网站须登记校验规则与模式及 capability，不能套用另一网站的编号。
   新供应商须有明确的任务 ID、供应商 ID、回复归属和能力协商；若共用 HTTP 通道，先验证新版扩展能力，
   防止旧版扩展忽略供应商字段后把任务发到 ChatGPT。
5. 定义远端上下文及生命周期。`context.provider` 指明供应商，新任务冻结该 ID；`webThreadId` 保留给旧 ChatGPT 会话。
   新站点的远端编号、`/chat new` 清理、模式切换、失效恢复和多供应商历史隔离都需要配套调整 `Conversations` 并测试迁移。
   不能拿另一个网站的编号继续旧话题，也不能让新话题继承旧远端会话。
6. 共用网页适配器由 `src/index.cjs` 按登记信息创建；独立协议适配器需另行加入 `Providers`。
   共享传输通过注册表的 `onClose` 回调释放，适配器的 `close()` 只释放自己独占的资源。
   补充供应商选择配置/命令和真实网页登录指引。
   网页切换入口为 `/admin provider` 和 `defaultWebProvider`；同时更新选择校验、模式限制与能力声明。
7. 把新增脚本加入 `src/lib/extension-files.cjs` 和 `package.json.files`，运行安装包验证。

供应商的最小形状：

```js
{
  id: 'example', label: '示例网页', modes: ['chat'],
  capabilities: { images: true }, // 仅声明已实现并验证的能力
  async run(job, { chat, signal, remaining, onProgress, onThread }) { /* ... */ },
  async status(settings) { /* 返回面向用户的连接说明 */ },
  close() { /* 释放自己持有的服务 */ },
}
```

能力键为 `images / reasoning / nativeSkills / localSkills / presets`。缺省视为不支持。
`/draw` 展开后的模板是普通文字，不以网页是否支持图片生成为准入条件；网页的能力说明或拒绝生成也是正常回复。
具备接口不等于账号或具体模型必然可用，供应商仍需检查实际条件。
图片资产、完整结果收据和失败后的游标规则见 [运行机制](runtime.md)。

## 新增机器人平台

Koishi 负责实际平台连接和 Session。未来接入 Telegram 时通过 Koishi 适配器获取消息，
在 `src/adapters/platforms/` 添加本项目的授权与回传策略，不在队列里实现 Bot API。

1. 实现平台接口并加入入口的 `Platforms` 列表。`accepts(session)` 包含该平台独立的授权策略。
   当前 `allowedUsers` 和 `groupChat` 只装配给 QQ，不自动授权其他平台的同名用户。
2. `owner(session)` 返回持久化身份。QQ 沿用原有用户编号；新平台使用独立命名空间，有多机器人账户时还要区分账户。
   话题、任务、预设和模板的创建者校验都使用此身份。
3. `read(session)` 输出有序 `{ type: 'text', text }` / `{ type: 'image', source }`。
   可复用 `adapters/koishi/message.cjs`，但需确认引用、图片文件地址和附件下载权限。
4. `generationDeadline(session)` 返回绝对截止毫秒数；没有平台级限制时返回 `Infinity`。
   `isFresh` / `assertFresh` 控制通知与结果发送，不能沿用 QQ 的 270/298 秒常量。
5. `render(item, job, session)` 把已拆分的回复片段转为平台载荷；`send(session, content, timeoutMs)` 只在确认成功时完成 Promise，失败抛错。
   适配器落实超时预算，不能自动重复不确定的发送。应用层负责顺序、游标和显式重发。
   平台有更小消息长度或更严格媒体限制时，同步配置拆分策略并测试。
6. `expiredMessage(mode)` 和 `label` 用于用户反馈。更新配置 Schema 与说明，完成真实账号验收后再启用。

共享命令目前以 Koishi 元素和 Koishi 文本转义为边界，不是独立于 Koishi 的通用机器人 SDK。
入站平台之间不能共享裸用户身份；同一平台多账户的聊天键也需在正式支持时纳入隔离测试。

## 必须保持的行为

- 未适配的模式、输入类型、设置、供应商或平台直接拒绝，不静默降级为纯文字或另一个后台；普通文字请求的内容是否能完成由网页决定。
- 同一请求不重复提交；重启和网络重试不能绕过已提交证据。
- 回复只能来自本轮用户消息；多图按原顺序完整回传，不包含历史图片、头像或输入参考图。
- 同一聊天按回复顺序发送；模型生成完成和机器人确认送达分别持久化。
- 新平台身份不能读取、修改或重发旧 QQ 用户的数据。
- 扩展安装包包含所有嵌套脚本，配置只使用目标实例的配对信息。

## 验证入口

```sh
npm run check
npm test
npm run check:package
```

`test/app/adapter-routing.test.cjs` 使用不同于 QQ 的虚构平台和供应商，穿过真实队列、身份、持久化和重发，
证明接口可替换；这不替代目标网站或平台的真实验收。
`test/browser-worker.test.cjs` 从扩展真实入口加载，覆盖任务恢复、多图及供应商拒绝。
依赖规则由 `test/architecture.test.cjs` 强制执行。


Gemini 可作为第二个网页后台的实现示例：

- `src/adapters/providers/web.cjs` 绑定远端会话，处理明确未提交的会话失效恢复。
- `src/core/web-providers.cjs` 登记站点名称、模式、能力与会话 ID 校验；`providerContextOf()` 读取独立设置。
- `browser-extension/providers/gemini/` 实现站点 DOM 和持久化流程。共享入口及 HTTP 客户端不包含 Gemini DOM。
- `test/gemini-page.test.cjs` 使用实际网页结构 fixture 检查解析与本轮归属；worker、上下文和传输测试覆盖不重复提交、附件失败与能力协商。
- `scripts/validate-gemini-live.cjs` 使用实际扩展与网页验收，QQ 发送端用桩记录，不能当作真实 QQ 验收证明。

### 性能与真实链路

- `npm run benchmark:queue`：任务索引、去重和历史正文懒加载。
- `npm run benchmark:conversations`：会话查询索引与原扫描结果一致性；内存查询收益不代表模型或 QQ 提速。
- `npm run validate:lmstudio`：真实本地模型、续聊及重启保存；`-- --vision` 验图片历史，`-- --presets` 验预设与权限。
- `npm run validate:portrait`：ChatGPT 原生技能、提示词、生图和同会话改图；`-- --resume 验收目录` 可对符合条件的失败改图额外重试一次。
- `npm run validate:thread-recovery`：用不存在的 ChatGPT 会话编号验证聊天/工作失效恢复与后续续聊，不删除已有网页会话。
- Gemini、DeepSeek 使用各自 `validate:gemini`、`validate:deepseek`，先 `-- --prepare` 导出隔离扩展，详见 [Gemini](gemini.md)、[DeepSeek](deepseek.md)。

这些脚本会请求真实模型或网页，QQ 发送端均使用模拟回执。LM Studio 测试使用临时数据；网页测试记录在打印的验收目录。
本地模型可用 `LM_STUDIO_BASE_URL`、`LM_STUDIO_MODEL`、`LM_STUDIO_API_KEY` 指定；ChatGPT 验收默认端口 5141，可用 `WEB_BRIDGE_PORT` 覆盖，需与扩展一致，并先释放被实例占用的端口。
不要将真实浏览器脚本混入普通单元测试，也不要将其报告写成真实 QQ 验收通过。
