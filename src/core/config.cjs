'use strict';
const path = require('node:path');
const { WEB_PROVIDERS } = require('./web-providers.cjs');

const CONFIG_LIMITS = Object.freeze({
  browserLaunchTimeoutMs: Object.freeze({ default: 30000, min: 1000, max: 60000 }),
  webBridgePort: Object.freeze({ default: 5141, min: 0, max: 65535 }),
  maxTextChars: Object.freeze({ default: 1500, min: 16, max: Number.MAX_SAFE_INTEGER }),
  maxReplyChars: Object.freeze({ default: 6000, min: 1, max: Number.MAX_SAFE_INTEGER }),
  maxInputImages: Object.freeze({ default: 2, min: 1, max: 10 }),
  maxInputBytes: Object.freeze({ default: 10 * 1024 * 1024, min: 1, max: Number.MAX_SAFE_INTEGER }),
  replyTimeoutMs: Object.freeze({ default: 300000, min: 1, max: 2147483647 }),
  sendTimeoutMs: Object.freeze({ default: 20000, min: 1, max: 2147483647 }),
  mediaSendTimeoutMs: Object.freeze({ min: 1, max: 2147483647 }),
  retentionDays: Object.freeze({ default: 0, min: 0, max: Number.MAX_SAFE_INTEGER }),
});

// Validate the whole configuration before opening files, sockets or timers.
function normalizeConfig(config, defaultRoot, baseDir = process.cwd()) {
  if (!Array.isArray(config?.allowedUsers) || !config.allowedUsers.length
    || config.allowedUsers.some(user => typeof user !== 'string' || !user.trim())) {
    throw Error('必须配置 allowedUsers 为非空的用户编号数组');
  }
  const integer = (key, fallbackOverride) => {
    const spec = CONFIG_LIMITS[key];
    const fallback = fallbackOverride ?? spec.default;
    const value = config[key] == null ? fallback : Number(config[key]);
    if (!Number.isSafeInteger(value) || value < spec.min || value > spec.max)
      throw Error(`${key} 必须是 ${spec.min}–${spec.max} 范围内的整数`);
    return value;
  };
  for (const key of ['groupChat', 'groupChatShared', 'commandPermissions', 'notifyProgress', 'autoLaunchBrowser']) {
    if (config[key] != null && typeof config[key] !== 'boolean') throw Error(`${key} 必须是布尔值`);
  }
  if (config.dataDir != null && (typeof config.dataDir !== 'string' || !config.dataDir.trim() || /\x00/.test(config.dataDir)))
    throw Error('dataDir 必须是非空路径');
  if (config.skillsDir != null && (typeof config.skillsDir !== 'string' || !config.skillsDir.trim() || /\x00/.test(config.skillsDir)))
    throw Error('skillsDir 必须是非空路径');
  const browserTarget = (value, label, defaultType = 'chrome') => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(label + ' 必须是浏览器配置对象');
    const browserType = value.browserType ?? defaultType;
    if (!['chrome', 'edge'].includes(browserType)) throw Error(label + ' browserType 必须是 chrome 或 edge');
    const profile = value.browserProfileDirectory ?? '';
    if (typeof profile !== 'string' || /[\x00-\x1f\\/:]/.test(profile)
      || ['.', '..'].includes(profile.trim()) || profile.trim().startsWith('-'))
      throw Error(label + ' browserProfileDirectory 须为用户配置目录名，例如 Default 或 Profile 1');
    const executable = value.browserExecutablePath ?? '';
    if (typeof executable !== 'string' || /[\x00-\x1f]/.test(executable)
      || (executable.trim() && !path.isAbsolute(executable.trim())))
      throw Error(label + ' browserExecutablePath 须为浏览器可执行文件的绝对路径');
    return { browserType, browserProfileDirectory: profile.trim(), browserExecutablePath: executable.trim() };
  };
  const primaryBrowser = browserTarget(config, '首选浏览器');
  const fallbacks = config.browserFallbacks ?? [];
  if (!Array.isArray(fallbacks) || fallbacks.length > 1) throw Error('browserFallbacks 最多配置一个后备浏览器（Chrome / Edge）');
  const browserFallbacks = fallbacks.map(value => browserTarget(value, '后备浏览器', null));
  if (browserFallbacks.some(target => target.browserType === primaryBrowser.browserType))
    throw Error('后备浏览器不能与首选浏览器重复');
  const maxInputImages = integer('maxInputImages');
  const maxInputBytes = integer('maxInputBytes');
  const sendTimeoutMs = integer('sendTimeoutMs');
  const ids = key => {
    const value = config[key] ?? [];
    if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !id.trim() || id.trim() === '*'))
      throw Error(`${key} 必须是明确的编号数组，不支持 *`);
    return [...new Set(value.map(id => id.trim()))];
  };
  const rawDefaultWebProvider = config.defaultWebProvider ?? 'chatgpt';
  const defaultWebProvider = typeof rawDefaultWebProvider === 'string'
    ? rawDefaultWebProvider.trim().toLowerCase() : '';
  if (!Object.hasOwn(WEB_PROVIDERS, defaultWebProvider)) {
    throw Error(`defaultWebProvider 必须是 ${Object.keys(WEB_PROVIDERS).join('、')}`);
  }
  return {
    allowedUsers: [...new Set(config.allowedUsers.map(user => user.trim()))],
    groupChat: config.groupChat ?? false,
    groupChatShared: config.groupChatShared ?? false,
    notifyProgress: config.notifyProgress ?? false,
    commandPermissions: config.commandPermissions ?? true,
    adminUsers: ids('adminUsers'),
    dataDir: path.resolve(baseDir, config.dataDir || defaultRoot),
    skillsDir: config.skillsDir == null ? undefined : path.resolve(baseDir, config.skillsDir),
    defaultWebProvider,
    autoLaunchBrowser: config.autoLaunchBrowser ?? false,
    ...primaryBrowser,
    browserFallbacks,
    browserLaunchTimeoutMs: integer('browserLaunchTimeoutMs'),
    webBridgePort: integer('webBridgePort'),
    maxTextChars: integer('maxTextChars'),
    maxReplyChars: integer('maxReplyChars'),
    maxInputImages,
    maxInputBytes,
    replyTimeoutMs: integer('replyTimeoutMs'),
    sendTimeoutMs,
    mediaSendTimeoutMs: integer('mediaSendTimeoutMs', Math.max(sendTimeoutMs, 60000)),
    retentionDays: integer('retentionDays'),
  };
}

module.exports = { normalizeConfig, CONFIG_LIMITS };
