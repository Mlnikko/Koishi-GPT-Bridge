'use strict';
const { MODES, modeOf, definitionOf, contextOf } = require('./modes.cjs');
const {
  WEB_PROVIDERS,
  webProvider,
  normalizeReasoning,
  normalizeWebModel,
} = require('./web-providers.cjs');

// Provider IDs are distinct from product modes.
function providerOf(record) {
  return record?.provider ?? contextOf(record).provider ?? definitionOf(record).provider;
}

function providerLabel(record) {
  const id = providerOf(record);
  return Object.hasOwn(WEB_PROVIDERS, id) ? WEB_PROVIDERS[id].label : '未知后台';
}

function storageOf(id) {
  return Object.hasOwn(WEB_PROVIDERS, id)
    ? webProvider(id).storage
    : { flatContext: false, threadKey: 'threadId', exclusiveAcrossModes: false };
}

// Preserve flat-context providers' settings in place; namespaced providers own
// an isolated settings map so switching never forwards another site's thread ID.
function providerContextOf(record, mode = modeOf(record), id = providerOf({ ...record, mode })) {
  const context = contextOf(record, mode);
  return storageOf(id).flatContext ? context : context.providers?.[id] || {};
}

// Only ordinary conversation jobs have this preference. Do not change direct
// web.run calls, independent image jobs or snapshots already in the queue.
function providerSettingsOf(record) {
  const mode = modeOf(record), id = providerOf(record);
  const context = providerContextOf(record, mode, id);
  if (id === 'chatgpt' && mode === 'chat' && context.reasoningEffort == null) {
    return { ...context, reasoningEffort: 'instant' };
  }
  return context;
}

function mutableProviderContext(context, id) {
  if (storageOf(id).flatContext) return context;
  context.providers ||= {};
  return context.providers[id] ||= {};
}

function providerThreadOf(record, mode = modeOf(record), id = providerOf({ ...record, mode })) {
  const { threadKey } = storageOf(id);
  return providerContextOf(record, mode, id)[threadKey];
}

class Providers {
  constructor(adapters, { onClose = () => {} } = {}) {
    this.onClose = onClose;
    this.adapters = new Map();
    for (const adapter of adapters) {
      if (!/^[a-z][a-z0-9-]*$/.test(adapter.id) || this.adapters.has(adapter.id)
        || typeof adapter.label !== 'string' || !adapter.label.trim()
        || !Array.isArray(adapter.modes) || !adapter.modes.length || adapter.modes.some(mode => !Object.hasOwn(MODES, mode))
        || typeof adapter.run !== 'function' || typeof adapter.status !== 'function')
        throw Error('无效或重复的模型供应商适配器');
      this.adapters.set(adapter.id, adapter);
    }
  }
  forRecord(record) {
    const adapter = this.adapters.get(providerOf(record));
    if (!adapter) throw Error('模型供应商未安装：' + providerOf(record));
    if (!adapter.modes.includes(modeOf(record))) throw Error('模型供应商不支持当前模式');
    return adapter;
  }
  forTask(job) {
    const adapter = this.forRecord(job), capabilities = adapter.capabilities || {};
    const needs = [
      [(job.input || []).some(item => item.type === 'image'), 'images', '图片输入'],
      [job.reasoningEffort, 'reasoning', '推理程度选择'],
      [job.webModel, 'webModel', '网页模型选择'],
      [job.skill, 'nativeSkills', '技能'],
    ];
    for (const [needed, capability, label] of needs)
      if (needed && capabilities[capability] !== true) throw Error(adapter.label + ' 不支持' + label + '；本次未提交');
    if (job.reasoningEffort) normalizeReasoning(job.reasoningEffort, modeOf(job), adapter.id);
    if (job.webModel) {
      normalizeWebModel(job.webModel, adapter.id);
    }
    return adapter;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    try { for (const adapter of this.adapters.values()) adapter.close?.(); }
    finally { this.onClose(); }
  }
}

module.exports = { Providers, providerOf, providerLabel, providerContextOf, providerSettingsOf, mutableProviderContext, providerThreadOf };
