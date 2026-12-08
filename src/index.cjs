'use strict';
const path = require('node:path');
const { normalizeConfig } = require('./core/config.cjs');
const { Config } = require('./core/config-schema.cjs');
const { DATA_NAME, resolveDataDir } = require('./core/data-paths.cjs');
const { Conversations } = require('./core/conversations.cjs');
const { Preferences } = require('./core/preferences.cjs');
const { Presets } = require('./core/presets.cjs');
const { createDesktopPresets } = require('./core/desktop-presets.cjs');
const { Skills } = require('./core/skills.cjs');
const { WebBridge } = require('./adapters/transports/web-bridge.cjs');
const { createBot } = require('./app/bot.cjs');
const { StudioWorker } = require('./app/studio-worker.cjs');
const { BrowserLauncher } = require('./app/browser-launcher.cjs');
const { launchBrowser } = require('./lib/browser-launch.cjs');
const { Platforms } = require('./core/platforms.cjs');
const { Providers, providerOf, providerContextOf } = require('./core/providers.cjs');
const { modeOf } = require('./core/modes.cjs');
const { NaturalCommands } = require('./app/natural-commands.cjs');
const { createWebProvider } = require('./adapters/providers/web.cjs');
const { WEB_PROVIDERS } = require('./core/web-providers.cjs');
const { createLMStudioProvider } = require('./adapters/providers/lmstudio.cjs');
const { createQQPlatform } = require('./adapters/platforms/qq.cjs');
const { toSegments } = require('./adapters/koishi/message.cjs');
const { isRegisteredKoishiCommand } = require('./adapters/koishi/commands.cjs');
const { submissionText } = require('./core/message.cjs');
const { registerOnboarding } = require('./app/onboarding.cjs');
const { accessFilter } = require('./app/session-scope.cjs');
const { GroupMemory, groupKey } = require('./core/group-memory.cjs');
const { GroupFriend } = require('./app/group-friend.cjs');
const { publishGeneratedImages } = require('./app/generated-images.cjs');
const { createCommands } = require('./commands/index.cjs');
const { version } = require('../package.json');

exports.name = 'codex-image-local';
exports.Config = Config;
exports.inject = { optional: ['console', 'lmstudio'] };
exports.apply = (ctx, rawConfig) => {
  const baseDir = ctx.baseDir || process.cwd();
  const config = normalizeConfig(rawConfig, path.join(baseDir, 'data', DATA_NAME), baseDir);
  const storage = resolveDataDir({ dataDir: rawConfig.dataDir, baseDir });
  config.dataDir = storage.dataDir;
  const root = config.dataDir;
  const chats = new Conversations(path.join(root, 'conversations.json'), {
    defaultWebProvider: config.defaultWebProvider, defaultLocalPreset: config.lmStudioDefaultPreset,
  });
  const desktop = createDesktopPresets();
  const presets = new Presets(path.join(root, 'presets'), config.lmStudioPresetsDir, () => ctx.lmstudio && (ctx.lmstudio.desktopPresets || desktop));
  const skills = new Skills(config.skillsDir || path.join(root, 'skills'),
    config.skillsDir ? undefined : path.join(__dirname, '..', 'examples', 'skills'));
  const preferences = new Preferences(path.join(root, 'preferences.json'), config.notifyProgress);
  const web = new WebBridge({ root, port: config.webBridgePort, timeoutMs: config.replyTimeoutMs, pluginVersion: version });
  registerOnboarding(ctx, { web, version, baseDir });
  function getLocal() {
    if (!ctx.lmstudio) throw Error('本地模型需要安装并启用 koishi-plugin-lmstudio。');
    // Published koishi-plugin-lmstudio@0.1.1+ exposes chat() (persisting under <root>/history)
    // without desktopPresets, whereas legacy fixtures expose run() (under <root>/lmstudio).
    const chatOnly = typeof ctx.lmstudio.chat === 'function' && !ctx.lmstudio.desktopPresets;
    return ctx.lmstudio.createClient({ root: chatOnly ? path.join(root, 'lmstudio') : root,
      baseUrl: config.lmStudioBaseUrl, apiKey: config.lmStudioApiKey,
      model: config.lmStudioModel, maxTokens: config.lmStudioMaxTokens, historyTurns: config.lmStudioHistoryTurns,
      historyChars: config.lmStudioHistoryChars, historyImages: config.lmStudioHistoryImages,
      historyImageBytes: config.lmStudioHistoryImageBytes, maxImageBytes: config.maxInputBytes, timeoutMs: config.replyTimeoutMs });
  }
  const logger = Object.fromEntries(['info', 'warn'].map(level => [level, message => {
    try { ctx.logger('codex-image-local')[level](message); } catch {}
  }]));
  if (storage.legacy) logger.warn('沿用旧版数据目录：' + root + '。迁移前请停止实例并完整复制数据，再显式配置 dataDir。');
  const targets = [{ browserType: config.browserType, browserProfileDirectory: config.browserProfileDirectory,
    browserExecutablePath: config.browserExecutablePath }, ...config.browserFallbacks];
  if (config.autoLaunchBrowser && targets.length > 1) web.selectBrowser(config.browserType);
  const browser = new BrowserLauncher({ enabled: config.autoLaunchBrowser, targets,
    timeoutMs: config.browserLaunchTimeoutMs, health: () => web.health(), launch: target => launchBrowser(target),
    selectBrowser: type => { if (targets.length > 1) web.selectBrowser(type); } });
  if (config.autoLaunchBrowser) void web.ready.then(() => browser.ensureConnected({ fresh: false })).catch(err => {
    if (!browser.closed) logger.warn('自动启动浏览器：' + err.message);
  });
  const qq = createQQPlatform(config, logger);
  const platforms = new Platforms([qq]);
  const providers = new Providers([
    ...Object.keys(WEB_PROVIDERS).map(id => createWebProvider(id, { web, chats,
      ensureBrowser: options => browser.ensureConnected(options) })),
    createLMStudioProvider({ getLocal, version, desktopPresets: () => presets.desktop?.(), maxImageBytes: config.maxInputBytes }),
  ], { onClose: () => { browser.close(); web.close(); } });
  const groupMemory = new GroupMemory(path.join(root, 'group-memory'), config);
  const groupFriend = new GroupFriend(config, { memory: groupMemory, platforms, logger,
    async submit(session, request, text, provider) {
      if (provider !== 'lmstudio' && request.trigger === 'mention') {
        const reply = await natural.handle(session, provider, () => groupFriend.current(request));
        if (reply != null) return { accepted: false, error: reply };
      }
      return bot.forwardGroup(session, request, text, provider);
    }, cancel: key => bot.cancelGroup(key) });
  const bot = createBot(config, { chats, presets, skills, preferences, providers, platforms, logger, groupFriend,
    onGeneratedImages: (job, session) => publishGeneratedImages(ctx, job, session) });
  const commands = createCommands({ bot, chats, skills, presets, config, readCommand: toSegments,
    sendMenu: (session, menu) => platforms.forSession(session).sendHelpMenu?.(session, menu),
    isExternalCommand: (session, text) => isRegisteredKoishiCommand(ctx, session, text) });
  const natural = new NaturalCommands({ commands, qq, providers, config });
  async function forwardChat(session) {
    const chat = bot.currentChat(session);
    if (modeOf(chat) === 'chat') {
      const provider = chat ? providerOf(chat) : config.defaultWebProvider;
      const current = () => bot.currentChat(session) === chat && modeOf(chat) === 'chat'
        && (!chat || providerOf(chat) === provider) && authorized(session);
      const reply = await natural.handle(session, provider, current, providerContextOf(chat, 'chat', provider));
      if (reply != null) return reply;
    }
    return bot.forward(session);
  }
  ctx.set('chatgptBridge', { dataDir: root, registerImageCommand: spec => commands.registerImageCommand(spec),
    findImageJob: bot.findImageJob, submitImage: bot.submitImage,
    sendCommandImage: (session, bytes, mime) => qq.send(session, { type: 'image-reply-media', bytes, mime }, config.mediaSendTimeoutMs),
    currentJob: bot.currentJob, retry: bot.retry });
  ctx.on('interaction/button', session => {
    if (!(config.groupChat || (groupFriend.accepts(session) && groupMemory.get(groupKey(session)).enabled))) return;
    return qq.handleHelpButton(session,
      id => commands.helpForSection(session, bot.currentChat(session), id),
      buttonId => {
        const action = commands.visibleRoutes(session).find(item => item.buttonId === buttonId);
        if (action) return actor => commands.dispatch(actor, () => undefined, action.name);
      });
  });
  const authorized = accessFilter(platforms);
  const scope = ctx.intersect(session => authorized(session) || groupFriend.accepts(session));
  const messageText = session => (session.stripped?.content ?? submissionText(toSegments(session.elements))).trim();
  const externalCommand = (session, text = messageText(session)) =>
    !commands.owns(session, text) && isRegisteredKoishiCommand(ctx, session, text);
  const standaloneLocal = session => !ctx.lmstudio && /^\/lm(?:[.\s]|$)/i.test(messageText(session));
  scope.middleware((session, next) => {
    if (externalCommand(session)) return next();
    if (standaloneLocal(session)) {
      const info = qq.groupMessageInfo(session);
      if (info.isBot || (!session.isDirect && !info.mentioned)) return next();
      return '请安装并启用 koishi-plugin-lmstudio。';
    }
    const shortcut = qq.isBareGroupMention(session) ? '/help' : undefined;
    const dispatch = fallback => commands.dispatch(session, fallback, shortcut);
    return groupFriend.accepts(session)
      ? groupFriend.handle(session, dispatch, () => next(() => forwardChat(session)), next, shortcut)
      : dispatch(next);
  }, true);
  scope.middleware((session, next) =>
    externalCommand(session) || standaloneLocal(session) || groupFriend.accepts(session)
      ? next()
      : next(() => forwardChat(session)));
  if (config.retentionDays > 0) {
    bot.prune();
    ctx.setInterval(() => bot.prune(), 6 * 60 * 60 * 1000);
  }
  ctx.setInterval(() => bot.notifyProgress(), 10000);
  if (config.groupFriendGroups.length) ctx.setInterval(() => {
    try { groupMemory.prune(); } catch (err) { logger.warn('群记忆清理失败：' + err.message); }
  }, 60000);
  const studio = new StudioWorker(root, web, logger, { otherWork: () => bot.hasPendingWork() });
  if (studio.config) {
    ctx.setInterval(() => studio.tick(), 5000);
    void studio.tick();
  }
  ctx.on('dispose', () => { natural.close(); studio.close(); bot.close(); });
};
