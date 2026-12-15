// Only installed, audited site workflows are routable. Never derive a URL or
// script path from a task. Missing IDs belong to the legacy ChatGPT protocol.
const WEB_PROVIDERS = new Map([
  ['chatgpt', {
    id: 'chatgpt',
    step: chatgptWorker.step,
    holdsForeground: chatgptWorker.holdsForeground,
    capabilities: ['provider-chatgpt-unified-v1', 'reasoning', 'chatgpt-model-picker-v1', 'native-skills'],
  }],
  ['gemini', {
    id: 'gemini',
    step: geminiWorker.step,
    capabilities: ['provider-gemini-v1', 'provider-gemini-settings-v1'],
  }],
  ['deepseek', {
    id: 'deepseek',
    step: deepseekWorker.step,
    capabilities: ['provider-deepseek-v1', 'provider-deepseek-settings-v1'],
  }],
]);

function webProvider(task) {
  const id = task?.provider ?? 'chatgpt';
  const provider = WEB_PROVIDERS.get(id);
  if (!provider) throw Object.assign(Error('未安装网页供应商：' + id), { code: 'provider_unavailable' });
  return provider;
}

function bridgeCapabilities() {
  const set = new Set(['parallel-providers-v1']);
  for (const provider of WEB_PROVIDERS.values()) {
    for (const cap of provider.capabilities || []) set.add(cap);
  }
  return [...set].join(',');
}
