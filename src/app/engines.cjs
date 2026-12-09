'use strict';
const { modeOf } = require('../core/modes.cjs');
const { providerOf } = require('../core/providers.cjs');
const { codedError } = require('../lib/feedback.cjs');

// The platform window gates new submissions. Once started, collect the complete
// result within the configured timeout; delivery owns the remaining reply window.
function createRunner({ chats, providers, platforms, replyTimeoutMs, getSession, onProgress }) {
  return async (job, signal, onThread) => {
    const chat = job.sessionId && chats.get(job.sessionId, job.owner, job.conversation);
    if (job.sessionId && !chat) throw Error('会话已关闭或不存在');
    const mode = modeOf(job);
    if (chat && modeOf(chat) !== mode) throw Error('会话模式已变化，任务未提交');
    if (chat && providerOf(chat) !== providerOf(job)) throw Error('会话供应商已变化，任务未提交');
    const provider = providers.forTask(job);
    const session = getSession(job.id);
    const platform = session && platforms.forSession(session);
    const deadline = Date.now() + replyTimeoutMs;
    const remaining = () => {
      const ms = deadline - Date.now();
      if (ms <= 0 || (platform && Date.now() >= platform.generationDeadline(session)))
        throw codedError('reply_expired', platform ? platform.expiredMessage(mode) : '任务等待超时，本次未提交');
      return ms;
    };
    remaining();
    return provider.run(job, { chat, signal, remaining, onThread, onProgress: phase => onProgress(job, phase) });
  };
}
module.exports = { createRunner };
