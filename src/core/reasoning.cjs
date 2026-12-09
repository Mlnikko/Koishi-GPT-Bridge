'use strict';
const {
  WEB_PROVIDERS,
  REASONING_LEVELS,
  REASONING_USAGE,
  WORK_REASONING_USAGE,
  formatReasoningLabel,
  webProvider,
} = require('./web-providers.cjs');

function reasoningUsage(mode, provider = 'chatgpt') {
  if (!Object.hasOwn(WEB_PROVIDERS, provider)) return REASONING_USAGE;
  return webProvider(provider).reasoning.usage(mode);
}

function normalizeReasoning(value, mode = 'chat', provider = 'chatgpt') {
  const text = String(value || '').trim().toLowerCase();
  if (!Object.hasOwn(WEB_PROVIDERS, provider)) throw Error('用法：' + reasoningUsage(mode, provider));
  return webProvider(provider).reasoning.normalize(text, mode);
}

function reasoningLabel(level, mode = 'chat', provider) {
  if (provider && Object.hasOwn(WEB_PROVIDERS, provider)) {
    return webProvider(provider).reasoning.label(level, mode);
  }
  return formatReasoningLabel(level, mode);
}

function reasoningHint(level, mode = 'chat', provider = 'chatgpt') {
  if (!Object.hasOwn(WEB_PROVIDERS, provider)) return '';
  return webProvider(provider).reasoning.hint(level, mode);
}

module.exports = {
  REASONING_LEVELS,
  REASONING_USAGE,
  WORK_REASONING_USAGE,
  reasoningUsage,
  normalizeReasoning,
  reasoningLabel,
  reasoningHint,
};
