// Only installed, audited site workflows are routable. Never derive a URL or
// script path from a task. Missing IDs belong to the legacy ChatGPT protocol.
const WEB_PROVIDERS = new Map([
  ['deepseek', { id: 'deepseek', step: deepseekWorker.step }],
  ['gemini', { id: 'gemini', step: geminiWorker.step }],
  ['chatgpt', { id: 'chatgpt', step: chatgptWorker.step }],
]);
function webProvider(task) {
  const id = task?.provider ?? 'chatgpt';
  const provider = WEB_PROVIDERS.get(id);
  if (!provider) throw Object.assign(Error('未安装网页供应商：' + id), { code: 'provider_unavailable' });
  return provider;
}
