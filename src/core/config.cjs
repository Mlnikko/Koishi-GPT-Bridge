'use strict';
const { normalizeWebProvider } = require('./web-providers.cjs');
const { presetSelectionName } = require('./presets.cjs');
const os = require('node:os');
const path = require('node:path');

// Validate the whole configuration before opening files, sockets or timers.
function normalizeConfig(config, defaultRoot, baseDir = process.cwd()) {
  if (!Array.isArray(config?.allowedUsers) || !config.allowedUsers.length
    || config.allowedUsers.some(user => typeof user !== 'string' || !user.trim())) {
    throw Error('必须配置 allowedUsers 为非空的用户编号数组');
  }
  const integer = (key, fallback, min = 1, max = Number.MAX_SAFE_INTEGER) => {
    const value = config[key] == null ? fallback : Number(config[key]);
    if (!Number.isSafeInteger(value) || value < min || value > max)
      throw Error(`${key} 必须是 ${min}–${max} 范围内的整数`);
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
  let lmStudioUrl;
  try { lmStudioUrl = new URL(config.lmStudioBaseUrl ?? 'http://127.0.0.1:1234/v1'); }
  catch { throw Error('lmStudioBaseUrl 必须是本机 LM Studio 的 HTTP 地址'); }
  if (lmStudioUrl.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(lmStudioUrl.hostname)
    || lmStudioUrl.username || lmStudioUrl.password || lmStudioUrl.search || lmStudioUrl.hash
    || lmStudioUrl.pathname.replace(/\/$/, '') !== '/v1')
    throw Error('lmStudioBaseUrl 必须使用本机回环地址和 /v1 路径，例如 http://127.0.0.1:1234/v1');
  for (const key of ['lmStudioModel', 'lmStudioApiKey', 'lmStudioDefaultPreset']) {
    if (config[key] != null && (typeof config[key] !== 'string' || /[\r\n]/.test(config[key])))
      throw Error(`${key} 必须是单行字符串`);
  }
  if (config.lmStudioPresetsDir != null && (typeof config.lmStudioPresetsDir !== 'string' || /[\x00\r\n]/.test(config.lmStudioPresetsDir)))
    throw Error('lmStudioPresetsDir 必须是单行路径');
  const presetsDir = config.lmStudioPresetsDir?.trim();
  const defaultPreset = config.lmStudioDefaultPreset?.trim();
  const maxInputImages = integer('maxInputImages', 2, 1, 10);
  const maxInputBytes = integer('maxInputBytes', 10 * 1024 * 1024);
  const sendTimeoutMs = integer('sendTimeoutMs', 20000, 1, 2147483647);
  const ids = key => {
    const value = config[key] ?? [];
    if (!Array.isArray(value) || value.some(id => typeof id !== 'string' || !id.trim() || id.trim() === '*'))
      throw Error(`${key} 必须是明确的编号数组，不支持 *`);
    return [...new Set(value.map(id => id.trim()))];
  };
  const groupFriendProvider = config.groupFriendProvider ?? config.defaultWebProvider ?? 'chatgpt';
  if (!['chatgpt', 'gemini', 'deepseek', 'lmstudio'].includes(groupFriendProvider)) throw Error('无效的群友模型供应商');
  const groupFriendProbability = Number(config.groupFriendProbability ?? 0.02);
  if (!Number.isFinite(groupFriendProbability) || groupFriendProbability < 0 || groupFriendProbability > 1)
    throw Error('groupFriendProbability 必须在 0–1 之间');
  return {
    ...config,
    allowedUsers: [...new Set(config.allowedUsers.map(user => user.trim()))],
    groupChatShared: config.groupChatShared ?? false,
    notifyProgress: config.notifyProgress ?? false,
    commandPermissions: config.commandPermissions ?? true,
    adminUsers: ids('adminUsers'),
    groupFriendGroups: ids('groupFriendGroups'),
    groupFriendAdmins: ids('groupFriendAdmins'),
    groupFriendProvider,
    groupFriendProbability,
    groupFriendCooldownMs: integer('groupFriendCooldownMs', 60000, 0, 2147483647),
    groupFriendHourlyLimit: integer('groupFriendHourlyLimit', 10, 0, 1000),
    groupFriendHistoryMessages: integer('groupFriendHistoryMessages', 100, 1, 1000),
    groupFriendHistoryHours: integer('groupFriendHistoryHours', 24, 1, 720),
    groupFriendContextChars: integer('groupFriendContextChars', 10000, 1000, 64000),
    dataDir: path.resolve(baseDir, config.dataDir || defaultRoot),
    skillsDir: config.skillsDir == null ? undefined : path.resolve(baseDir, config.skillsDir),
    defaultWebProvider: normalizeWebProvider(config.defaultWebProvider ?? 'chatgpt'),
    autoLaunchBrowser: config.autoLaunchBrowser ?? false,
    ...primaryBrowser,
    browserFallbacks,
    browserLaunchTimeoutMs: integer('browserLaunchTimeoutMs', 30000, 1000, 60000),
    webBridgePort: integer('webBridgePort', 5141, 0, 65535),
    lmStudioBaseUrl: lmStudioUrl.href.replace(/\/$/, ''),
    lmStudioModel: config.lmStudioModel?.trim() || '',
    lmStudioApiKey: config.lmStudioApiKey?.trim() || '',
    lmStudioDefaultPreset: defaultPreset ? presetSelectionName(defaultPreset) : undefined,
    lmStudioPresetsDir: presetsDir
      ? /^~[\\/]/.test(presetsDir) ? path.resolve(os.homedir(), presetsDir.slice(2)) : path.resolve(baseDir, presetsDir)
      : undefined,
    lmStudioMaxTokens: integer('lmStudioMaxTokens', 2048, 1, 32768),
    lmStudioHistoryTurns: integer('lmStudioHistoryTurns', 20, 1, 100),
    lmStudioHistoryChars: integer('lmStudioHistoryChars', 12000, 1500, 256000),
    lmStudioHistoryImages: integer('lmStudioHistoryImages', Math.max(4, maxInputImages), maxInputImages, 100),
    lmStudioHistoryImageBytes: integer('lmStudioHistoryImageBytes', Math.max(20 * 1024 * 1024, maxInputBytes * maxInputImages), maxInputBytes * maxInputImages),
    maxTextChars: integer('maxTextChars', 1500, 16),
    maxReplyChars: integer('maxReplyChars', 6000),
    maxInputImages,
    maxInputBytes,
    replyTimeoutMs: integer('replyTimeoutMs', 300000, 1, 2147483647),
    sendTimeoutMs,
    mediaSendTimeoutMs: integer('mediaSendTimeoutMs', Math.max(sendTimeoutMs, 60000), 1, 2147483647),
    retentionDays: integer('retentionDays', 0, 0),
  };
}

module.exports = { normalizeConfig };
