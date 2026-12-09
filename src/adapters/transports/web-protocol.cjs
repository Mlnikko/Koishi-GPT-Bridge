'use strict';
const { webProvider, WEB_PROVIDERS } = require('../../core/web-providers.cjs');
const { MODES, modeOf } = require('../../core/modes.cjs');
const { normalizeReasoning } = require('../../core/reasoning.cjs');
const { normalizeWebModel } = require('../../core/web-model.cjs');
const { imagesOf, submissionText } = require('../../core/message.cjs');
const { failureInfo, safeReason } = require('../../lib/feedback.cjs');

const PROTOCOL_VERSION = 2;
const JSON_BODY_LIMIT = 2 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

const PHASES = {
  opening: label => `正在打开 ${label} 网页`,
  submitted: label => `${label} 已接收，正在生成回复`,
  reading: () => '正在读取回复内容',
};

const siteOf = job => webProvider(job?.provider || 'chatgpt');

function protocolError(code, message) {
  return Object.assign(new Error(message), { code });
}

// Every worker callback and asset upload must declare the job's exact provider,
// so one backend cannot supply another's progress, results, or binary assets.
function matchesProvider(job, declared) {
  return declared === siteOf(job).id;
}

function phaseMessage(phase, job) {
  return PHASES[phase]?.(siteOf(job).label);
}

function emptyCapabilities() {
  return {
    reasoning: false,
    nativeSkills: false,
    webModes: false,
    providers: new Set(),
    providerSettings: new Set(),
  };
}

function parseCapabilities(headerValue) {
  const list = String(headerValue || '').split(',').map(item => item.trim()).filter(Boolean);
  const caps = {
    reasoning: list.includes('reasoning'),
    nativeSkills: list.includes('native-skills'),
    webModes: list.includes('web-modes'),
    providers: new Set(),
    providerSettings: new Set(),
  };
  for (const site of Object.values(WEB_PROVIDERS)) {
    if (site.capability && list.includes(site.capability)) caps.providers.add(site.id);
    if (site.settingsCapability && list.includes(site.settingsCapability)) caps.providerSettings.add(site.id);
  }
  return caps;
}

function supportsProvider(capabilities, id) {
  const site = webProvider(id);
  return !site.capability || capabilities.providers.has(site.id);
}

function supportsSettings(capabilities, job) {
  const site = siteOf(job);
  if (!(job.reasoningEffort || job.webModel)) return true;
  return site.settingsCapability
    ? capabilities.providerSettings.has(site.id)
    : capabilities.reasoning === true;
}

// Older extensions ignore unknown task fields. Never let one submit a request
// with a provider, mode, skill, or setting that it cannot apply.
function assertExtensionCapabilities(capabilities, job) {
  const site = siteOf(job);
  if (!supportsProvider(capabilities, site.id)) {
    throw protocolError('browser_upgrade', site.label + ' 需要更新并重载浏览器扩展；本次未提交网页');
  }
  if (!supportsSettings(capabilities, job)) {
    throw protocolError('browser_upgrade', '切换网页模型或推理程度需要重新加载新版浏览器扩展；本次未提交网页');
  }
  if (job.skill && !capabilities.nativeSkills) {
    throw protocolError('browser_upgrade', '原生 @技能需要重新加载新版浏览器扩展；本次未提交网页');
  }
  if (modeOf(job) === 'work' && !capabilities.webModes) {
    throw protocolError('browser_upgrade', '工作模式需要重新加载新版浏览器扩展；本次未提交网页');
  }
}

function assertRunnableJob(job, threadId) {
  const site = siteOf(job);
  if (threadId && !site.validThread(threadId)) throw protocolError('thread_invalid', site.label + ' 会话编号无效');
  if (job?.mode !== undefined && !Object.hasOwn(MODES, job.mode)) {
    throw protocolError('mode_mismatch', site.label + ' 不支持当前模式');
  }
  const mode = modeOf(job);
  if (!site.modes.includes(mode)) throw protocolError('mode_mismatch', site.label + ' 不支持当前模式');
  if (mode === 'chat' && job.skill) throw protocolError('mode_mismatch', '聊天模式不调用技能');
  if (job.reasoningEffort) normalizeReasoning(job.reasoningEffort, mode, site.id);
  if (job.webModel) {
    if (site.capabilities.webModel !== true) throw protocolError('mode_mismatch', site.label + ' 不支持网页模型选择');
    normalizeWebModel(job.webModel, site.id);
  }
  return site;
}

function buildRequestPayload(pending) {
  if (!pending) return null;
  return {
    id: pending.requestId,
    provider: siteOf(pending.job).id,
    text: submissionText(pending.job.input),
    mode: modeOf(pending.job),
    threadId: pending.threadId || '',
    cancelled: !!pending.cancelled,
    deadlineAt: pending.deadlineAt,
    // A native @ mention loads the skill already installed in ChatGPT. Never
    // put the local instruction snapshot into the webpage's user message.
    ...(pending.job.skill ? { skill: { name: pending.job.skill.name } } : {}),
    ...(pending.job.reasoningEffort ? { reasoningEffort: pending.job.reasoningEffort } : {}),
    ...(pending.job.webModel ? { webModel: pending.job.webModel } : {}),
    // Only metadata crosses to the extension here; the bytes are served on demand
    // by GET /input so a poll never carries megabytes of image data.
    images: imagesOf(pending.job.input)
      .map((image, index) => ({ index, mime: image.mime || 'image/png', name: image.file, size: image.size || 0 })),
  };
}

// 网页侧报上来的原因。只做技术归类：模型的内容拒绝是正常回复，不是失败，
// 它走 /result 回传给用户，绝不会走到这里。
function webFailure(reply, provider = 'chatgpt') {
  const label = webProvider(provider).label;
  const text = String(reply || '');
  if (/登录|log in|sign in/i.test(text)) return protocolError('authentication', label + ' 网页需要登录，请在安装扩展的浏览器中登录后重试');
  if (/上限|限额|额度|rate.limit|usage.limit|too many requests/i.test(text)) return protocolError('rate_limit', label + ' 网页额度或速率受限：' + safeReason(text));
  if (/服务器繁忙|server.*busy|服务暂不可用|service unavailable/i.test(text)) return protocolError('unavailable', label + ' 网页暂时不可用：' + safeReason(text));
  // 调用方据此解绑失效编号；确认尚未提交的任务可以在新会话上恢复一次。
  if (/会话已不存在|会话无法打开|会话已被删除|conversation not found|thread not found/i.test(text)) {
    return protocolError('thread_gone', '原 ' + label + ' 网页会话已不存在或无法打开。');
  }
  if (/会话不匹配|会话与任务不一致/.test(text)) {
    return protocolError('thread_mismatch', label + ' 网页没有停在任务指定的会话上，本次未提交：' + safeReason(text));
  }
  if (/推理程度|强度档位|模型|深度思考|技能|模式/.test(text)) {
    return protocolError('browser_interaction', label + ' 网页操作未完成：' + safeReason(text));
  }
  if (/页面加载|标签页|任务页|浏览器窗口|输入框|发送按钮|无法填写|提交状态|页面脚本|人工验证|参考图片|图片上传|解析失败|无法附加|回复文件|文件预览/.test(text)) {
    return protocolError('browser_interaction', label + ' 网页操作未完成：' + safeReason(text));
  }
  const info = failureInfo({ technical: text });
  return protocolError(info.code, info.message.replace('ChatGPT', label));
}

module.exports = {
  PROTOCOL_VERSION,
  JSON_BODY_LIMIT,
  DEFAULT_TIMEOUT_MS,
  siteOf,
  protocolError,
  matchesProvider,
  phaseMessage,
  emptyCapabilities,
  parseCapabilities,
  supportsProvider,
  supportsSettings,
  assertExtensionCapabilities,
  assertRunnableJob,
  buildRequestPayload,
  webFailure,
};
