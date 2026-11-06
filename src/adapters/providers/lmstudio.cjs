'use strict';
const { contextOf } = require('../../core/modes.cjs');
const { safeReason } = require('../../lib/feedback.cjs');

function createLMStudioProvider({ local, version }) {
  return {
    id: 'lmstudio', label: 'LM Studio', modes: ['local'],
    capabilities: { images: true, localSkills: true, presets: true },
    run(job, { chat, signal, remaining, onProgress }) {
      if (contextOf(chat).model !== job.model) throw Error('本地会话配置已变化，任务未提交');
      return local.run(job, { signal, timeoutMs: remaining(), onProgress });
    },
    resolveModel: model => local.resolveModel(model),
    models: () => local.models(),
    async status(settings) {
      try {
        await local.resolveModel(settings.model);
        return '桥接 ' + version + '；LM Studio 已连接；当前模型：' + settings.model
          + '\n当前本地预设：' + (settings.preset || '未启用');
      } catch (err) { return '桥接 ' + version + '；LM Studio：' + safeReason(err.message); }
    },
  };
}
module.exports = { createLMStudioProvider };
