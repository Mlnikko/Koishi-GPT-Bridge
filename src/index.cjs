'use strict';
const path = require('node:path');
const { Context } = require('koishi');
const { normalizeConfig } = require('./core/config.cjs');
const { Config } = require('./core/config-schema.cjs');
const { resolveDataDir } = require('./core/data-paths.cjs');
const { Conversations } = require('./core/conversations.cjs');
const { Preferences } = require('./core/preferences.cjs');
const { Skills } = require('./core/skills.cjs');
const { CommandPermissions } = require('./core/command-permissions.cjs');
const { WebBridge } = require('./adapters/transports/web-bridge.cjs');
const { createBot } = require('./app/bot.cjs');
const { createBridgeService } = require('./app/bridge-service.cjs');
const { BrowserLauncher } = require('./app/browser-launcher.cjs');
const { launchBrowser } = require('./lib/browser-launch.cjs');
const { Platforms } = require('./core/platforms.cjs');
const { Providers } = require('./core/providers.cjs');
const { modeLabel } = require('./core/modes.cjs');
const { createWebProvider } = require('./adapters/providers/web.cjs');
const { WEB_PROVIDERS } = require('./core/web-providers.cjs');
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
  const storage = resolveDataDir({ dataDir: rawConfig.dataDir, baseDir });
  const config = normalizeConfig(rawConfig, storage.dataDir, baseDir);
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
  const platforms = new Platforms([createQQPlatform(config)]);
  const permissions = new CommandPermissions(config, { platforms });
  const providers = new Providers(
    Object.keys(WEB_PROVIDERS).map(id => createWebProvider(id, { web, chats,
      ensureBrowser: options => browser.ensureConnected(options) })),
    { onClose: () => { browser.close(); web.close(); } },
  );
  const bot = createBot(config, { chats, skills, preferences, providers, platforms, permissions, logger,
    onGeneratedImages: (job, session) => publishGeneratedImages(ctx, job, session) });
  const commands = createCommands({ bot, chats, skills, config, permissions, readCommand: toSegments,
    sendMenu: session => ctx.qqButtonMenu?.send?.(session) });
  registerOnboarding(ctx, { web, version, baseDir });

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

  ctx.set('chatgptBridge', createBridgeService({
    config, bot, commands, platforms, providers, web, browser,
    ownerCtx: ctx, contextKey: Context.current,
  }));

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
