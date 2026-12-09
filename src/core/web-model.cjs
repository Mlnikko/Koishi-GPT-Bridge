'use strict';
const { webProvider } = require('./web-providers.cjs');

function normalizeWebModel(value, provider = 'chatgpt') {
  const model = String(value || '').trim().replace(/\s+/g, ' ');
  if (['default', '默认', '跟随网页'].includes(model.toLowerCase())) return undefined;
  const policy = webProvider(provider).webModel;
  if (policy.kind === 'unsupported') throw Error(policy.unsupportedMessage);
  return policy.normalize(model);
}

module.exports = { normalizeWebModel };
