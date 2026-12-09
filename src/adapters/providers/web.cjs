'use strict';
const { modeOf } = require('../../core/modes.cjs');
const { providerThreadOf } = require('../../core/providers.cjs');
const { webProvider } = require('../../core/web-providers.cjs');

// Websites share transport/recovery policy, while their DOM workflows and
// conversation namespaces remain independent. The caller owns the transport.
function createWebProvider(id, { web, chats, ensureBrowser }) {
  const site = webProvider(id);
  return {
    id, label: site.label + ' 网页', modes: site.modes, capabilities: site.capabilities,
    async run(job, { chat, signal, remaining, onProgress, onThread }) {
      const mode = modeOf(job);
      if (ensureBrowser) await ensureBrowser({ signal, timeoutMs: remaining(), onProgress });
      for (let recovered = false; ; recovered = true) {
        const threadId = providerThreadOf(chat, mode, id);
        try {
          return await web.run(job, { signal, timeoutMs: remaining(), remaining, onProgress, threadId,
            requestId: recovered ? job.id + '-recovery' : job.id,
            onThread: next => { if (chat) chats.bindProvider(chat, id, next, mode); onThread(next); } });
        } catch (err) {
          if (err.code !== 'thread_gone') throw err;
          if (chat) chats.unbindProvider(chat, id, mode);
          if (recovered || !threadId || err.beforeSubmission !== true || signal?.aborted) throw err;
          onThread(undefined);
          onProgress(site.recoveryNotice);
        }
      }
    },
    async status() {
      try {
        await web.ready;
        const health = web.health();
        return '桥接 ' + health.pluginVersion + site.statusSuffix + '；浏览器'
          + (health.online ? !site.capability || web.supportsProvider(id) ? '已连接' : '需更新并重载扩展以支持 ' + site.label
            : '未连接，请检查浏览器扩展');
      } catch { return '本机桥接未启动，请检查端口并重启实例'; }
    },
  };
}
module.exports = { createWebProvider };
