'use strict';
const { modeOf } = require('../core/modes.cjs');
const { providerOf } = require('../core/providers.cjs');

// The platform window gates new submissions. Once started, collect the complete
// result within the configured timeout; delivery owns the remaining reply window.
function createRunner({ chats, providers, platforms, replyTimeoutMs, getSession, onProgress, groupFriend }) {
  return async (job, signal, onThread) => {
    if (job.groupFriend && !groupFriend?.current(job.groupFriend)) throw Error('群友设置或记忆已变化，任务未提交');
    const chat = job.groupFriend
      ? (job.mode === 'local' ? { mode: 'local', contexts: { local: { model: job.model } } } : undefined)
      : job.sessionId && chats.get(job.sessionId, job.owner, job.conversation);
    if (!job.groupFriend && job.sessionId && !chat) throw Error('会话已关闭或不存在');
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
        throw Object.assign(Error(platform ? platform.expiredMessage(mode) : '任务等待超时，本次未提交'), { code: 'reply_expired' });
      return ms;
    };
    remaining();
    return provider.run(job, { chat, signal, remaining, onThread, onProgress: phase => onProgress(job, phase) });
  };
}
module.exports = { createRunner };
