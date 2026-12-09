// Gemini owns its page workflow; transport, queue and delivery stay shared.
const geminiWorker = createWebWorker({
 provider: 'gemini',
 label: 'Gemini',
 origin: 'https://gemini.google.com/',
 revision: 10,
 verifyStep: 'verify-open',
 attachTimeoutMs: 45000,
 preAttachPhase: 'attach-menu',
 hasAttachMenu: true,
 validateTask(task) {
  if (task.provider !== 'gemini' || task.mode !== 'chat' || task.skill
   || task.reasoningEffort && !['low', 'medium', 'high'].includes(task.reasoningEffort)) {
   throw Error('Gemini 网页任务能力不匹配；本次未提交');
  }
  if (task.threadId && !/^[a-f0-9]{16}$/.test(task.threadId)) {
   throw Error('Gemini 会话编号无效；本次未提交');
  }
 },
 tabUrl: task => 'https://gemini.google.com/app' + (task.threadId ? '/' + task.threadId : ''),
 scriptFor: (op, payload) => (op === 'image'
  ? { world: 'MAIN', func: geminiOriginalImage, args: [payload] }
  : { func: op === 'settings' ? geminiSettingsPageStep : geminiPageStep, args: [op, payload] }),
 progressFields: (_current, info) => ({
  timing: { images: info.images },
  keyParts: [info.images || 0],
 }),
});
