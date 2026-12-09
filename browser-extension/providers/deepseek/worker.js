// DeepSeek owns its page workflow; transport, queue and delivery stay shared.
const deepseekWorker = createWebWorker({
 provider: 'deepseek',
 label: 'DeepSeek',
 origin: 'https://chat.deepseek.com/',
 revision: 6,
 verifyStep: 'verify',
 attachTimeoutMs: 60000,
 checkUploadError: true,
 keepVisibleBeforeSend: true,
 checkFailure: true,
 restoreHiddenOwnership: true,
 validateTask(task) {
  if (task.provider !== 'deepseek' || task.mode !== 'chat' || task.skill || task.webModel
   || task.reasoningEffort && !['on', 'off'].includes(task.reasoningEffort)) {
   throw Error('DeepSeek 网页任务能力不匹配；本次未提交');
  }
  if (task.threadId && !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(task.threadId)) {
   throw Error('DeepSeek 会话编号无效；本次未提交');
  }
 },
 tabUrl: task => 'https://chat.deepseek.com/' + (task.threadId ? 'a/chat/s/' + task.threadId : ''),
 scriptFor: (op, payload) => ({
  func: op === 'settings' ? deepseekSettingsPageStep : deepseekPageStep,
  args: [op, payload],
 }),
 progressFields(current, info) {
  if (info.responseId) current.responseId = info.responseId;
  return {
   evidence: { responseId: current.responseId },
   keyParts: [current.responseId || ''],
  };
 },
});
