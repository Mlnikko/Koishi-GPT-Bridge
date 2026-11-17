'use strict';
const WEB_PROVIDERS = Object.freeze({
  chatgpt: Object.freeze({ id: 'chatgpt', label: 'ChatGPT', modes: ['chat', 'work'],
    capabilities: Object.freeze({ images: true, nativeSkills: true, reasoning: true }),
    validThread: id => /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id || '') }),
  gemini: Object.freeze({ id: 'gemini', label: 'Gemini', modes: ['chat'], capability: 'provider-gemini-v1',
    settingsCapability: 'provider-gemini-settings-v1',
    capabilities: Object.freeze({ images: true, reasoning: true, webModel: true }),
    validThread: id => /^[a-f0-9]{16}$/.test(id || '') }),
  deepseek: Object.freeze({ id: 'deepseek', label: 'DeepSeek', modes: ['chat'], capability: 'provider-deepseek-v1',
    settingsCapability: 'provider-deepseek-settings-v1',
    capabilities: Object.freeze({ images: true, reasoning: true }),
    validThread: id => /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id || '') }),
});
function webProvider(value = 'chatgpt') {
  const provider = WEB_PROVIDERS[value];
  if (!Object.hasOwn(WEB_PROVIDERS, value)) throw Error('未知的网页供应商');
  return provider;
}
function normalizeWebProvider(value) {
  const id = String(value || '').trim().toLowerCase();
  if (!Object.hasOwn(WEB_PROVIDERS, id)) throw Error('用法：' + Object.keys(WEB_PROVIDERS).map(id => '/admin provider ' + id).join(' 或 '));
  return id;
}
module.exports = { WEB_PROVIDERS, webProvider, normalizeWebProvider };
