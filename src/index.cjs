'use strict';
const path = require('node:path');
const { normalizeConfig } = require('./core/config.cjs');
const { Config } = require('./core/config-schema.cjs');
const { DATA_NAME, resolveDataDir } = require('./core/data-paths.cjs');
const { Conversations } = require('./core/conversations.cjs');
const { Preferences } = require('./core/preferences.cjs');
const { Skills } = require('./core/skills.cjs');
const { WebBridge } = require('./adapters/transports/web-bridge.cjs');
const { createBot } = require('./app/bot.cjs');
const { BrowserLauncher } = require('./app/browser-launcher.cjs');
const { launchBrowser } = require('./lib/browser-launch.cjs');
const { Platforms } = require('./core/platforms.cjs');
const { Providers } = require('./core/providers.cjs');
const { modeLabel } = require('./core/modes.cjs');
const { createWebProvider } = require('./adapters/providers/web.cjs');
const { WEB_PROVIDERS, webProvider } = require('./core/web-providers.cjs');
const { createQQPlatform } = require('./adapters/platforms/qq.cjs');
const { toSegments } = require('./adapters/koishi/message.cjs');
const { registerKoishiCommands } = require('./adapters/koishi/register-commands.cjs');
const { submissionText } = require('./core/message.cjs');
const { registerOnboarding } = require('./app/onboarding.cjs');
const { accessFilter } = require('./app/session-scope.cjs');
const { publishGeneratedImages } = require('./app/generated-images.cjs');
const { createCommands } = require('./commands/index.cjs');
const { version } = require('../package.json');

exports.name = 'chatgpt-bridge';
exports.Config = Config;
exports.inject = { optional: ['console', 'qqButtonMenu'] };
exports.apply = (ctx, rawConfig) => {
  const baseDir = ctx.baseDir || process.cwd();
  const config = normalizeConfig(rawConfig, path.join(baseDir, 'data', DATA_NAME), baseDir);
  const storage = resolveDataDir({ dataDir: rawConfig.dataDir, baseDir });
  config.dataDir = storage.dataDir;
  const root = config.dataDir;
  const chats = new Conversations(path.join(root, 'conversations.json'), {
    defaultWebProvider: config.defaultWebProvider,
  });
  const skills = new Skills(config.skillsDir || path.join(root, 'skills'),
    config.skillsDir ? undefined : path.join(__dirname, '..', 'examples', 'skills'));
  const preferences = new Preferences(path.join(root, 'preferences.json'), config.notifyProgress);
  const web = new WebBridge({ root, port: config.webBridgePort, timeoutMs: config.replyTimeoutMs, pluginVersion: version });
  const logger = Object.fromEntries(['info', 'warn'].map(level => [level, message => {
    try { ctx.logger('chatgpt-bridge')[level](message); } catch {}
  }]));
  const targets = [{ browserType: config.browserType, browserProfileDirectory: config.browserProfileDirectory,
    browserExecutablePath: config.browserExecutablePath }, ...config.browserFallbacks];
  if (config.autoLaunchBrowser && targets.length > 1) web.selectBrowser(config.browserType);
  const browser = new BrowserLauncher({ enabled: config.autoLaunchBrowser, targets,
    timeoutMs: config.browserLaunchTimeoutMs, health: () => web.health(), launch: target => launchBrowser(target),
    selectBrowser: type => { if (targets.length > 1) web.selectBrowser(type); } });
  if (config.autoLaunchBrowser) void web.ready.then(() => browser.ensureConnected({ fresh: false })).catch(err => {
    if (!browser.closed) logger.warn('自动启动浏览器：' + err.message);
  });
  const qq = createQQPlatform(config);
  const platforms = new Platforms([qq]);
  const providers = new Providers(
    Object.keys(WEB_PROVIDERS).map(id => createWebProvider(id, { web, chats,
      ensureBrowser: options => browser.ensureConnected(options) })),
    { onClose: () => { browser.close(); web.close(); } },
  );
  const bot = createBot(config, { chats, skills, preferences, providers, platforms, logger,
    onGeneratedImages: (job, session) => publishGeneratedImages(ctx, job, session) });
  const commands = createCommands({ bot, chats, skills, config, readCommand: toSegments,
    sendMenu: session => ctx.qqButtonMenu?.send?.(session) });
  registerOnboarding(ctx, { web, version, baseDir, browserTargets: targets });

  ctx.inject?.(['qqButtonMenu'], scope => {
    const disposeProvider = scope.qqButtonMenu?.registerProvider?.({
      id: 'chatgpt-bridge',
      priority: 10,
      allSections: () => commands.allHelpSections(),
      sections: session => commands.helpMenu(session, bot.currentChat(session)).sections
        .map(({ id, label }) => ({ id, label, fallbackCommand: '/bridge.help ' + label })),
      handleSection: (session, id) => commands.helpForSection(session, bot.currentChat(session), id),
      status: session => ({
        subtitle: `${modeLabel(bot.currentChat(session))} · ${commands.permissions.label(session)}`,
        quickCommand: '/bridge.help all',
        quickLabel: '全部命令',
      }),
    });
    if (typeof disposeProvider === 'function') scope.on?.('dispose', disposeProvider);
  });

  const webService = Object.freeze({
    health: () => web.health(),
    hasPendingWork: () => bot.hasPendingWork(),
    async run(job, options = {}) {
      if (!job || typeof job !== 'object' || Array.isArray(job)) throw Error('网页任务参数无效');
      const site = webProvider(job.provider || 'chatgpt');
      const mode = job.mode || 'chat';
      if (!site.modes.includes(mode)) throw Error(`${site.label} 不支持模式：${mode}`);
      if (!Array.isArray(job.input) || !job.input.length) throw Error('网页任务缺少输入内容');
      const timeoutMs = Number.isSafeInteger(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs : config.replyTimeoutMs;
      const deadline = Date.now() + timeoutMs;
      if (options.ensureBrowser) {
        await browser.ensureConnected({ fresh: false, signal: options.signal, deadline });
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw Error('网页任务等待超时');
      return web.run({ ...job, provider: site.id, mode }, {
        ...options,
        timeoutMs: remaining,
      });
    },
  });
  const helpService = Object.freeze({
    sections: session => commands.helpMenu(session, bot.currentChat(session)).sections,
    describe: (session, topic) => commands.help(session, bot.currentChat(session), topic),
    status: session => ({ mode: modeLabel(bot.currentChat(session)), role: commands.permissions.label(session) }),
  });
  ctx.set('chatgptBridge', {
    dataDir: root,
    findImageJob: bot.findImageJob,
    submitImage: bot.submitImage,
    sendCommandImage: (session, bytes, mime) => qq.send(session, { type: 'image-reply-media', bytes, mime }, config.mediaSendTimeoutMs),
    currentJob: bot.currentJob,
    retry: bot.retry,
    web: webService,
    help: helpService,
  });

  const authorized = accessFilter(platforms);
  const scope = ctx.intersect(authorized);
  registerKoishiCommands(scope, commands);
  scope.middleware((session, next) => next(() => {
    const segments = toSegments(session.elements);
    if (!segments.some(segment => segment.type === 'image')) {
      const text = (session.stripped?.content ?? submissionText(segments)).trim();
      if (/^\/help(?=\s|$)/i.test(text)) return commands.execute(session, text);
      const unknown = /^(\/[a-z][a-z0-9._-]*)(?=\s|$)/i.exec(text);
      if (unknown) return `没有这个命令：${unknown[1]}。/bridge.help 查看常用命令。`;
    }
    return bot.forward(session);
  }));

  if (config.retentionDays > 0) {
    bot.prune();
    ctx.setInterval(() => bot.prune(), 6 * 60 * 60 * 1000);
  }
  ctx.setInterval(() => bot.notifyProgress(), 10000);
  ctx.on('dispose', () => {
    bot.close();
  });
};
