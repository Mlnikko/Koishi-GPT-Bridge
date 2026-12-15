# 站点检查表

以下是查代码的起点。每次用工作区核对，避免将旧的选择器或产品说明当成网页现状。路径相对仓库根目录。

## 共同检查点

| 页面状态 | 观察重点 | 对照与通过条件 |
| --- | --- | --- |
| 空白页、已有会话 | 登录或限制提示、地址格式、历史加载、是否有多个编辑器 | `browser-extension/providers/<id>/worker.js` 打开的地址、`page.js` 识别的会话与 `src/core/web-providers.cjs` 的 `validThread` 一致。未就绪时不得串到其他会话 |
| 工具、模式、模型菜单 | 新增、消失、合并或移入子菜单的选项，锁定、选中、默认、相同名称、语言变化 | `src/commands/modes.cjs`、`src/core/conversations.cjs`、`browser-extension/providers.js` 与站点设置逻辑。核对参数归一化、能力协商、应用与发送前读回 |
| 编辑、上传、发送 | 主输入区与历史编辑区、已有草稿、附件进度和失败状态、纯图输入、发送按钮出现条件 | 仅处理自己的输入，附件数量与就绪状态可确认。空白页未显示发送按钮只能说明当前状态 |
| 提交、续聊、取消或恢复 | 本轮用户与助手边界、相同问题、虚拟滚动、忙碌/停止、拒绝与故障提示 | 仅停止或读取本轮。提交状态不明禁止重发。区分会话失效与会话不匹配。Gemini 与 DeepSeek 共用 `browser-extension/worker-state.js` 的 `createWebWorker` |
| 回复完成、媒体加载 | 完成信号与流式中间态、代码/表格/引用、文件卡、生成图、图文顺序 | 排除历史内容、思考过程、控件、头像与输入附件。区分网页生成、扩展提取、桥接保存与 QQ 投递，必要时查 `src/app/delivery.cjs` |
| 新功能 | 工具栏、更多菜单、侧栏和结果操作出现的入口，以及旧功能改名、移位、权限变化 | 映射到现有命令和返回类型，说明是否需要协议、权限、帮助或测试改动。不能只搜当前代码认识的控件 |

下文站点文件均位于 `browser-extension/providers/<id>/`。涉及问题时运行对应的离线测试，具体场景可用 `node --test --test-name-pattern=...` 缩小范围。

## ChatGPT · chatgpt · https://chatgpt.com/

- 新会话与 `/c/<UUID>` 续聊分别看。核对页头产品按钮的可访问名称和可见性，以及展开技能和模型菜单后的变化。`page.js` 的 `productOfPage` 必须能唯一确认 ChatGPT。用离线样本验证 Codex 和未知页面不会填写、上传或提交。检查 `exclusion`、`scopeOf`、`isSend`、`isStop` 能否从多个可编辑区唯一定位主输入和对应按钮。
- 聊天核对 `page.js` 的 `reasoning` 操作与 `worker.js` 的 `applyReasoning`。检查触发按钮与菜单的关联、推理滑块的描述与档位、即时和跟随网页的区别、Pro 不可用时的处理以及关闭菜单后的确认。
- 网页出现合并的模型菜单时，核对 `data-merged-picker`、简洁/高级视图、`menuitemradio` 与 `aria-checked`。先看基线中的 `chatWebModel`。若为 `unsupported`，把指定模型列为新能力候选。若为 `model`，验证全名匹配、锁定、重名及默认模型与即时的联动。
- 核对原生技能的 `skills` 和 `exact-matches` 分区、候选名称与说明，以及 `selectedSkill` 读回的名称和 ID。只看到入口无法验证插入。离线检查同一话题用 `/skill 名称`、`/skill off` 前后是否保持原会话，上传和发送前是否拦截缺失、变化或多出的标记。旧工作数字档位须由管理员重新选择。
- 查 `replyRoots`、`serializeReply`、`pendingMedia`、`pendingGallery`，关注分块回复、图片集和文件预览晚于首段文字出现。

```sh
node --test test/chatgpt-product-switch.test.cjs test/chatgpt-model-picker.test.cjs test/page-reasoning.test.cjs test/page-skills.test.cjs test/browser-worker.test.cjs test/core/reasoning.test.cjs test/core/conversations.test.cjs test/index.test.cjs
```

## Gemini · gemini · https://gemini.google.com/app

- 核对 `/app/<16 位十六进制>`、`rich-textarea` 下唯一可编辑的 textbox、上传菜单、文件类型、`uploader-file-preview` 与进度条是否属于当前输入区。
- 查 `settings.js` 的 `bard-mode-menu-button`、模型标识/名称匹配、锁定项、独立思考等级子菜单与勾选读回。新模型与新推理等级要分别判断，后者还受 `worker.js` 参数校验限制。
- 核对 `conversation-container` 内的 `user-query`、`model-response`、`message-content` 和“答得好 / Good response”完成标记。区分生成图预览与 `geminiOriginalImage` 取得的完整文件。样本见 `test/fixtures/gemini-text.json`。

```sh
node --test test/provider-settings.test.cjs test/gemini-page.test.cjs test/gemini-worker.test.cjs test/core/gemini-context.test.cjs
```

## DeepSeek · deepseek · https://chat.deepseek.com/

- 核对 `/a/chat/s/<UUID>`、唯一 textarea、附件遮罩、发送/停止按钮的类、标签和 SVG 后备识别条件。图标改变时查文字路径是否仍可用。
- 查 `settings.js` 的深度思考 `aria-pressed`，与搜索开关分开。目前 `webmodel chat/reasoner` 映射思考开关。若出现独立模型菜单，先验证原开关语义和可读回性，分别评估既有命令和新增能力。
- 查 `data-virtual-list-item-key`、用户行消失后的 `responseId` 绑定、朗读按钮、`ds-think-content` 与最终正文分离。样本见 `test/fixtures/deepseek/completed.json`。

```sh
node --test test/provider-settings.test.cjs test/deepseek-page.test.cjs test/deepseek-worker.test.cjs test/core/deepseek-context.test.cjs
```

## 证据与补验

- 对有授权的故障记录，按 `docs/operations.md` 区分 `failure.json`、`dom-probe.json`、`result-probe.json`、`timing.json`。只提取所需标记和计数。原始 `inspect` 和 `probe` 可能含正文或会话信息。浏览器心跳只能说明连接状态。
- 可疑结构用 `test/helpers/dom.cjs` 和对应页面测试在临时副本中只改一个条件，比较改前、改后与保护分支。例如模拟完成按钮改名，检查旧样本能读、变体是否一直等待、生成中是否仍拦截不完整回复。明确标为模拟。经用户要求修复时再把复现用例加入仓库。
- 用户授权真实提交后，按 `docs/extending.md`、`docs/gemini.md`、`docs/deepseek.md` 选最小验收。Gemini / DeepSeek 先用对应 `npm run validate:gemini -- --prepare` 或 `npm run validate:deepseek -- --prepare` 准备隔离扩展。两者的 `--settings-only` 也会真实提交。ChatGPT 的 `validate:thread-recovery` 和 `validate:portrait` 分别覆盖失效恢复和技能生改图，先确认配对实例、端口与测试范围，勿干扰生产。仅在有真实 QQ 收发证据时写“QQ 已验收”。
