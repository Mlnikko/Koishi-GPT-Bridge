'use strict';
function normalizeWebModel(value, provider) {
  const model = String(value || '').trim().replace(/\s+/g, ' ');
  if (['default', '默认', '跟随网页'].includes(model.toLowerCase())) return undefined;
  if (provider === 'deepseek') {
    const aliases = { chat: 'off', 'deepseek-chat': 'off', '普通': 'off', reasoner: 'on', 'deepseek-reasoner': 'on', '深度思考': 'on' };
    if (Object.hasOwn(aliases, model.toLowerCase())) return aliases[model.toLowerCase()];
    throw Error('DeepSeek 网页没有独立模型选择器；用 /admin webmodel chat 或 reasoner 选择普通／深度思考模式，或 default 跟随网页；不选择 API 模型版本');
  }
  if (provider !== 'gemini') throw Error('ChatGPT 使用 /admin reasoning 选择网页强度；本地模型使用 /admin model');
  if (!model || model.length > 100 || /[\x00-\x1f\x7f]/.test(model)) throw Error('用法：/admin webmodel 网页模型名称（最多 100 字），或 default');
  return model;
}
module.exports = { normalizeWebModel };
