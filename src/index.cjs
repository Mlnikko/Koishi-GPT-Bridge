'use strict';
const path = require('node:path');
const { normalizeConfig } = require('./core/config.cjs');
const { Config } = require('./core/config-schema.cjs');
const { DATA_NAME, resolveDataDir } = require('./core/data-paths.cjs');
const { Conversations } = require('./core/conversations.cjs');
const { Preferences } = require('./core/preferences.cjs');
const { Presets } = require('./core/presets.cjs');
const { Skills } = require('./core/skills.cjs');
const { ImagePrompts } = require('./core/image-prompts.cjs');
const { WebBridge } = require('./adapters/transports/web-bridge.cjs');
const { LMStudioBridge } = require('./adapters/transports/lmstudio-bridge.cjs');
const { createBot } = require('./app/bot.cjs');
const { Platforms } = require('./core/platforms.cjs');
const { Providers } = require('./core/providers.cjs');
const { createGeminiProvider } = require('./adapters/providers/gemini.cjs');
const { createDeepSeekProvider } = require('./adapters/providers/deepseek.cjs');
const { createChatGPTProvider } = require('./adapters/providers/chatgpt.cjs');
const { createLMStudioProvider } = require('./adapters/providers/lmstudio.cjs');
const { createQQPlatform } = require('./adapters/platforms/qq.cjs');
const { toSegments } = require('./adapters/koishi/message.cjs');
const { registerOnboarding } = require('./app/onboarding.cjs');
const { accessFilter } = require('./app/session-scope.cjs');
const { GroupMemory } = require('./core/group-memory.cjs');
const { GroupFriend } = require('./app/group-friend.cjs');
const { createCommands } = require('./commands/index.cjs');
const { version } = require('../package.json');

exports.name = 'codex-image-local';
exports.Config = Config;
exports.inject = { optional: ['console'] };
exports.usage = `## Koishi AI Chat Bridge

把 ChatGPT、Gemini、DeepSeek 网页和本机 LM Studio 接入 QQ，在手机或电脑 QQ 中连续提问、看图、创作图片和调用技能。

### 功能与使用场景

- **网页后台**：/admin provider chatgpt、/admin provider gemini 或 /admin provider deepseek 切换聊天后台，各自保留历史；Gemini / DeepSeek 使用网页当前模式；生图、改图请求照常提交，结果由网页决定。
- **日常问答**：默认直接聊天，可翻译、润色、解释代码片段；用 /chat new 新建话题、/chat use 编号 切回旧话题。
- **看图与创作**：发送图片提问，或使用网页账号支持的生图、改图能力制作插画和海报；图片模板可复用提示词。
- **专项技能**：/mode 工作 使用 ChatGPT Work，/skill 名称 调用网页已安装的同名原生技能，适合固定规则的整理、写作和创作任务。
- **本地模型**：/mode 本地 使用 LM Studio，支持模型选择、角色预设和本机 SKILL.md 文字规则；视觉模型可看图，回复为文字。

三种模式分别保留上下文与设置。任务统一排队，可用 /task 查看、/task stop 停止、/task retry 取回已有结果。
发送 /help 查看常用入口，/help 会话、/help 任务、/help 资源 查看分类用法；管理设置用 /admin，个人过程通知用 /notify on 或 /notify off。旧命令继续兼容。

### 开始使用

先填写私聊用户白名单，确认 QQ 适配器已连接。普通群聊默认关闭，开启后群内任何成员 @ 机器人均可使用。
命令权限默认分级：在 adminUsers 填写开发/管理账号的 QQ openid。普通用户可日常聊天、管理个人话题和使用资源；后台/具体模型/推理设置、公共库维护和共享群会话管理需管理权限。commandPermissions 设为 false 恢复旧版开放模式。/help all 仅显示当前账号可用操作。
groupChatShared 控制群内会话共享：默认关闭，各成员独立；开启后同群共用当前话题、上下文和设置，/chat new、/chat、/task stop 对全群生效。切换时保留各自历史，私聊不受影响。
群友模式通过 groupFriendGroups 指定群单独启用，支持共享文本记忆与随机插话；需 QQ 开启全量消息。群内 @ 机器人发送 /groupfriend 查看状态，管理员可 clear 清空记忆。

**首次使用网页模式：**

1. 保存配置并启用本插件。点击本页上方提供的 **Koishi AI Chat Bridge 安装** 页面链接，也可从左侧菜单进入。
2. 在向导中选择 Chrome 或 Edge。在 Koishi Desktop 内点击 **在本机生成扩展文件夹**，复制向导给出的路径，无需下载和解压。也可在独立浏览器中打开控制台，点击 **下载 Chrome / Edge 扩展 ZIP** 并解压到固定文件夹。两种方式均自动使用当前实例的数据目录、端口和配对信息。
3. 在同机 Chrome 地址栏打开 \`chrome://extensions\`，开启开发者模式并点击 **加载未打包的扩展程序**；Edge 则打开 \`edge://extensions\`，开启 **开发人员模式** 并点击 **加载解压缩的扩展**。选择上一步生成或解压后包含 \`manifest.json\` 的文件夹。
4. 在安装扩展的同一浏览器用户配置中登录需要使用的 ChatGPT、Gemini 或 DeepSeek。回到向导，确认 **浏览器已连接**，然后在 QQ 私聊机器人发送 \`/help\`。

网页模式需要同机 Chrome / Edge 120+，两种浏览器使用同一份扩展。切换浏览器前先停用原浏览器中的此扩展，同一 Koishi 实例同时只启用一份扩展。
扩展文件夹及 ZIP 含本机配对信息，请仅用于自己的这台电脑。更新插件后，从向导再次生成扩展文件夹，或重新下载 ZIP 覆盖原解压目录，然后在所用浏览器的扩展管理页点击重新加载。
看不到安装向导时，请确认本插件和 Koishi 的 console 插件均已启用；无控制台部署的手动安装步骤见下方文档。

保持 Koishi 与所用浏览器运行；网页功能和额度以账号实际支持为准。本地模式须另行启动 LM Studio 服务并加载模型。
本机技能仅加载文本，不执行附带脚本或工具，也不自动访问本机项目文件。

新安装的数据保存在实例的 data/codex-image-local；旧版数据会继续使用原路径。
完整功能、安装与迁移说明：https://www.npmjs.com/package/koishi-plugin-chatgpt-bridge#安装`;
exports.apply = (ctx, rawConfig) => {
  const baseDir = ctx.baseDir || process.cwd();
  const config = normalizeConfig(rawConfig, path.join(baseDir, 'data', DATA_NAME), baseDir);
  const storage = resolveDataDir({ dataDir: rawConfig.dataDir, baseDir });
  config.dataDir = storage.dataDir;
  const root = config.dataDir;
  const chats = new Conversations(path.join(root, 'conversations.json'), { defaultWebProvider: config.defaultWebProvider });
  const presets = new Presets(path.join(root, 'presets'));
  const skills = new Skills(config.skillsDir || path.join(root, 'skills'),
    config.skillsDir ? undefined : path.join(__dirname, '..', 'examples', 'skills'));
  const imagePrompts = new ImagePrompts(path.join(root, 'prompts'), path.join(__dirname, '..', 'examples', 'prompts'));
  const preferences = new Preferences(path.join(root, 'preferences.json'), config.notifyProgress);
  const web = new WebBridge({ root, port: config.webBridgePort, timeoutMs: config.replyTimeoutMs, pluginVersion: version });
  registerOnboarding(ctx, { web, version, baseDir });
  const local = new LMStudioBridge({ root, baseUrl: config.lmStudioBaseUrl, apiKey: config.lmStudioApiKey,
    model: config.lmStudioModel, maxTokens: config.lmStudioMaxTokens, historyTurns: config.lmStudioHistoryTurns,
    historyChars: config.lmStudioHistoryChars, historyImages: config.lmStudioHistoryImages,
    historyImageBytes: config.lmStudioHistoryImageBytes, maxImageBytes: config.maxInputBytes, timeoutMs: config.replyTimeoutMs });
  const logger = Object.fromEntries(['info', 'warn'].map(level => [level, message => {
    try { ctx.logger('codex-image-local')[level](message); } catch {}
  }]));
  if (storage.legacy) logger.warn('沿用旧版数据目录：' + root + '。迁移前请停止实例并完整复制数据，再显式配置 dataDir。');
  const platforms = new Platforms([createQQPlatform(config)]);
  const providers = new Providers([createChatGPTProvider({ web, chats }), createGeminiProvider({ web, chats }), createDeepSeekProvider({ web, chats }), createLMStudioProvider({ local, version })]);
  const groupMemory = new GroupMemory(path.join(root, 'group-memory'), config);
  const groupFriend = new GroupFriend(config, { memory: groupMemory, platforms, logger,
    submit: (...args) => bot.forwardGroup(...args), cancel: key => bot.cancelGroup(key) });
  const bot = createBot(config, { chats, presets, skills, preferences, providers, platforms, logger, groupFriend });
  const commands = createCommands({ bot, chats, skills, presets, imagePrompts, config, readCommand: toSegments });
  const authorized = accessFilter(platforms);
  const scope = ctx.intersect(session => authorized(session) || groupFriend.accepts(session));
  scope.middleware((session, next) => groupFriend.accepts(session)
    ? groupFriend.handle(session, fallback => commands.dispatch(session, fallback), () => bot.forward(session), next)
    : commands.dispatch(session, next), true);
  scope.middleware((session, next) => groupFriend.accepts(session) ? next() : next(() => bot.forward(session)));
  if (config.retentionDays > 0) {
    bot.prune();
    ctx.setInterval(() => bot.prune(), 6 * 60 * 60 * 1000);
  }
  ctx.setInterval(() => bot.notifyProgress(), 10000);
  if (config.groupFriendGroups.length) ctx.setInterval(() => {
    try { groupMemory.prune(); } catch (err) { logger.warn('群记忆清理失败：' + err.message); }
  }, 60000);
  ctx.on('dispose', () => bot.close());
};
