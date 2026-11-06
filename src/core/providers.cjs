'use strict';
const { MODES, modeOf, definitionOf, contextOf } = require('./modes.cjs');

// Provider IDs are distinct from product modes and legacy transport names.
// Old records without an ID retain their original ChatGPT / LM Studio route.
function providerOf(record) {
  return record?.provider ?? contextOf(record).provider ?? definitionOf(record).provider;
}

class Providers {
  constructor(adapters) {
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
      [job.imagePrompt, 'imageGeneration', '图片生成'],
      [job.reasoningEffort, 'reasoning', '推理程度选择'],
      [job.preset, 'presets', '预设'],
      [job.skill, modeOf(job) === 'local' ? 'localSkills' : 'nativeSkills', '技能'],
    ];
    for (const [needed, capability, label] of needs)
      if (needed && capabilities[capability] !== true) throw Error(adapter.label + ' 不支持' + label + '；本次未提交');
    return adapter;
  }
  close() { for (const adapter of this.adapters.values()) adapter.close?.(); }
}

module.exports = { Providers, providerOf };
