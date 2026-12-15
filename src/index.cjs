'use strict';
const path = require('node:path');
const { Context } = require('koishi');
const { normalizeConfig } = require('./core/config.cjs');
const { Config } = require('./core/config-schema.cjs');
const { resolveDataDir } = require('./core/data-paths.cjs');
const { Conversations } = require('./core/conversations.cjs');
const { Skills } = require('./core/skills.cjs');
const { CommandPermissions } = require('./core/command-permissions.cjs');
const { WebBridge } = require('./adapters/transports/web-bridge.cjs');
const { createBot } = require('./app/bot.cjs');
const { createBridgeService } = require('./app/bridge-service.cjs');
const { BrowserLauncher } = require('./app/browser-launcher.cjs');
const { launchBrowser } = require('./lib/browser-launch.cjs');
const { Platforms } = require('./core/platforms.cjs');
const { Providers, providerLabel } = require('./core/providers.cjs');
const { createWebProvider } = require('./adapters/providers/web.cjs');
const { WEB_PROVIDERS } = require('./core/web-providers.cjs');
const { createQQPlatform } = require('./adapters/platforms/qq.cjs');
const { toSegments } = require('./adapters/koishi/message.cjs');
const { commandRouting, registerKoishiCommands } = require('./adapters/koishi/register-commands.cjs');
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
  const web = new WebBridge({ root, port: config.webBridgePort, timeoutMs: config.replyTimeoutMs, pluginVersion: version });
  // Once constructed, the bot owns the browser and HTTP server via Providers.
  // A failed setup must also release resources before ownership transfers.
  const runtime = { web };
  const dispose = () => {
    if (web.closed) return;
    if (runtime.bot) return runtime.bot.close();
    runtime.browser?.close();
    web.close();
  };
  try {
    ctx.on('dispose', dispose);
    register(ctx, { baseDir, config, chats, skills }, runtime);
    ctx.on('ready', async () => {
      try { await web.ready; }
      catch (err) {
        if (web.closed) return; // Disposed while the server was starting.
        dispose();
        throw err;
      }
    });
  } catch (err) {
    dispose();
    throw err;
  }
};

function register(ctx, { baseDir, config, chats, skills }, runtime) {
  const { web } = runtime;
  const logger = Object.fromEntries(['info', 'warn'].map(level => [level, message => {
    try { ctx.logger('chatgpt-bridge')[level](message); } catch {}
  }]));
  const targets = [{ browserType: config.browserType, browserProfileDirectory: config.browserProfileDirectory,
    browserExecutablePath: config.browserExecutablePath }, ...config.browserFallbacks];
  if (config.autoLaunchBrowser && targets.length > 1) web.selectBrowser(config.browserType);
  const browser = new BrowserLauncher({ enabled: config.autoLaunchBrowser, targets,
    timeoutMs: config.browserLaunchTimeoutMs, health: () => web.health(), launch: target => launchBrowser(target),
    selectBrowser: type => { if (targets.length > 1) web.selectBrowser(type); } });
  runtime.browser = browser;
  if (config.autoLaunchBrowser) void web.ready.then(() => browser.ensureConnected({ fresh: false })).catch(err => {
    if (!browser.closed) logger.warn('自动启动浏览器：' + err.message);
  });
  const platforms = new Platforms([createQQPlatform(config)]);
  const scope = ctx.intersect(accessFilter(platforms));
  const routing = commandRouting(scope);
  const permissions = new CommandPermissions(config, { platforms });
  const providers = new Providers(
    Object.keys(WEB_PROVIDERS).map(id => createWebProvider(id, { web, chats,
      ensureBrowser: options => browser.ensureConnected(options) })),
    { onClose: () => { browser.close(); web.close(); } },
  );
  const bot = createBot(config, { chats, skills, providers, platforms, permissions, logger,
    retryCommand: id => routing.help('/task retry ') + id,
    onGeneratedImages: (job, session) => publishGeneratedImages(ctx, job, session) });
  runtime.bot = bot;
  const commands = createCommands({ bot, chats, skills, config, permissions, routing, readCommand: toSegments,
    sendMenu: session => ctx.qqButtonMenu?.send?.(session) });
  registerOnboarding(ctx, { web, version, baseDir });

  ctx.inject?.(['qqButtonMenu'], scope => {
    const disposeProvider = scope.qqButtonMenu?.registerProvider?.({
      id: 'chatgpt-bridge',
      priority: 10,
      allSections: () => commands.allHelpSections(),
      sections: session => commands.helpMenu(session, bot.previewChat(session)).sections
        .map(({ id, label }) => ({ id, label, fallbackCommand: routing.help('/bridge.help ') + label })),
      handleSection: (session, id) => commands.helpForSection(session, bot.previewChat(session), id),
      status: session => ({
        subtitle: `${providerLabel(bot.previewChat(session))} · ${commands.permissions.label(session)}`,
        quickCommand: routing.help('/bridge.help all'),
        quickLabel: '全部命令',
      }),
    });
    if (typeof disposeProvider === 'function') scope.on?.('dispose', disposeProvider);
  });

  ctx.set('chatgptBridge', createBridgeService({
    config, bot, commands, platforms, providers, web, browser,
    ownerCtx: ctx, contextKey: Context.current,
  }));

  registerKoishiCommands(scope, commands, routing);
  scope.middleware((session, next) => next(() => commands.dispatch(session, () => bot.forward(session), { allowExecution: false })));

  if (config.retentionDays > 0) {
    bot.prune();
    ctx.setInterval(() => bot.prune(), 6 * 60 * 60 * 1000);
  }
  if (config.notifyProgress) ctx.setInterval(() => bot.notifyProgress(), 10000);
}
