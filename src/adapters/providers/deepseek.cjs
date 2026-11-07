'use strict';
const { providerContextOf } = require('../../core/providers.cjs');

function createDeepSeekProvider({ web, chats }) {
  return {
    id: 'deepseek', label: 'DeepSeek 网页', modes: ['chat'],
    capabilities: { images: true },
    async run(job, { chat, signal, remaining, onProgress, onThread }) {
      for (let recovered = false; ; recovered = true) {
        const threadId = providerContextOf(chat, 'chat', 'deepseek').threadId;
        try {
          return await web.run(job, { signal, timeoutMs: remaining(), onProgress, threadId,
            requestId: recovered ? job.id + '-recovery' : job.id,
            onThread: id => { if (chat) chats.bindProvider(chat, 'deepseek', id); onThread(id); } });
        } catch (err) {
          if (err.code !== 'thread_gone') throw err;
          if (chat) chats.unbindProvider(chat, 'deepseek');
          if (recovered || !threadId || err.beforeSubmission !== true || signal?.aborted) throw err;
          onThread(undefined); onProgress('原 DeepSeek 会话已失效，正在新建会话并重试本条消息（仅一次）');
        }
      }
    },
    async status() {
      try {
        await web.ready;
        return '桥接 ' + web.pluginVersion + '；DeepSeek 网页；浏览器'
          + (web.health().online ? web.supportsProvider('deepseek') ? '已连接' : '需更新并重载扩展以支持 DeepSeek' : '未连接，请检查浏览器扩展');
      } catch { return '本机桥接未启动，请检查端口并重启实例'; }
    },
  };
}
module.exports = { createDeepSeekProvider };
