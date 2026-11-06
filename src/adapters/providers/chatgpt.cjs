'use strict';
const { contextOf, modeOf } = require('../../core/modes.cjs');

// ChatGPT's missing-thread recovery is a provider capability, not queue policy.
function createChatGPTProvider({ web, chats }) {
  return {
    id: 'chatgpt', label: 'ChatGPT 网页', modes: ['chat', 'work'],
    capabilities: { images: true, imageGeneration: true, nativeSkills: true, reasoning: true },
    async run(job, { chat, signal, remaining, onProgress, onThread }) {
      const mode = modeOf(job);
      for (let recovered = false; ; recovered = true) {
        const threadId = contextOf(chat, mode).webThreadId;
        try {
          return await web.run(job, { signal, timeoutMs: remaining(), onProgress, threadId,
            requestId: recovered ? job.id + '-recovery' : job.id,
            onThread: id => { if (chat) chats.bindWeb(chat, id, mode); onThread(id); } });
        } catch (err) {
          if (err.code !== 'thread_gone') throw err;
          if (contextOf(chat, mode).webThreadId) chats.unbindWeb(chat, mode);
          if (recovered || !threadId || err.beforeSubmission !== true || signal?.aborted) throw err;
          onThread(undefined);
          onProgress('原网页会话已失效，正在新建会话并自动重试本条消息（仅一次）');
        }
      }
    },
    async status() {
      try {
        await web.ready;
        const health = web.health();
        return '桥接 ' + health.pluginVersion + '；浏览器' + (health.online ? '已连接' : '未连接，请检查浏览器扩展');
      } catch { return '本机桥接未启动，请检查端口并重启实例'; }
    },
    close() { web.close(); },
  };
}
module.exports = { createChatGPTProvider };
