'use strict';
const path = require('node:path');
const { modeLabel } = require('../core/modes.cjs');
const { webProvider } = require('../core/web-providers.cjs');
const { replyAssetPath } = require('../lib/reply-assets.cjs');
const { isGeneratedImage } = require('../lib/reply.cjs');
const { codedError } = require('../lib/feedback.cjs');

function enrichWebSegments(dir, segments) {
  return (segments || []).map(segment => {
    if (segment?.type !== 'image' || !Number.isInteger(segment.asset)) return segment;
    const mime = segment.mime || 'image/png';
    return {
      ...segment,
      mime,
      file: path.resolve(replyAssetPath(dir, segment.asset, mime)),
      kind: isGeneratedImage(segment) ? 'generated' : 'webReference',
    };
  });
}

function createBridgeService({ config, bot, commands, platforms, providers, web, browser, ownerCtx, contextKey = 'ctx' }) {
  const sendImage = (session, bytes, mime) => {
    const platform = platforms.forSession(session);
    if (typeof platform.sendImage !== 'function') {
      throw Error(`${platform.label} 不支持直接发送图片`);
    }
    return platform.sendImage(session, bytes, mime, config.mediaSendTimeoutMs);
  };

  let directRuns = 0;
  const webService = Object.freeze({
    health: () => web.health(),
    hasPendingWork: () => directRuns > 0 || bot.hasPendingWork(),
    async run(job, options = {}) {
      if (!job || typeof job !== 'object' || Array.isArray(job)) throw Error('网页任务参数无效');
      if (typeof job.id !== 'string' || !job.id.trim()) throw Error('网页任务缺少有效编号');
      if (typeof job.dir !== 'string' || !job.dir.trim()) throw Error('网页任务缺少有效目录');
      const site = webProvider(job.provider || 'chatgpt');
      const mode = job.mode || 'chat';
      if (!site.modes.includes(mode)) throw Error(`${site.label} 不支持模式：${mode}`);
      if (!Array.isArray(job.input) || !job.input.length) throw Error('网页任务缺少输入内容');
      // Older JavaScript consumers passed the transport option directly.
      const threadId = job.threadId ?? options.threadId;
      if (job.threadId != null && options.threadId != null && job.threadId !== options.threadId) {
        throw codedError('thread_invalid', '网页会话编号冲突');
      }
      if (threadId != null && threadId !== '' && (typeof threadId !== 'string' || !site.validThread(threadId))) {
        throw codedError('thread_invalid', site.label + ' 会话编号无效');
      }
      const normalizedJob = { ...job, provider: site.id, mode };
      providers.forTask(normalizedJob);
      if (web.closed) throw codedError('interrupted', '网页连接器已关闭，任务未提交');
      const timeoutMs = Number.isSafeInteger(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs : config.replyTimeoutMs;
      if (timeoutMs > 2147483647) throw RangeError('网页任务超时超过定时器上限');
      const deadline = Date.now() + timeoutMs;
      const remaining = () => {
        const left = deadline - Date.now();
        if (left <= 0) throw codedError('reply_expired', '网页任务等待超时');
        return left;
      };
      directRuns++;
      try {
        if (options.ensureBrowser) {
          await browser.ensureConnected({
            fresh: false,
            signal: options.signal,
            timeoutMs: remaining(),
            onProgress: options.onProgress,
          });
        }
        const segments = await web.run(normalizedJob, {
          ...options,
          threadId,
          timeoutMs: remaining(),
          remaining,
        });
        return enrichWebSegments(normalizedJob.dir, segments);
      } finally {
        directRuns--;
      }
    },
  });

  const helpService = Object.freeze({
    sections: session => commands.helpMenu(session, bot.previewChat(session)).sections,
    describe: (session, topic) => commands.help(session, bot.previewChat(session), topic),
    status: session => ({ mode: modeLabel(bot.previewChat(session)), role: commands.permissions.label(session) }),
  });

  const imagesService = Object.freeze({
    keyFor(session, pluginId, eventId) {
      const parts = [pluginId, session.platform, session.selfId || session.bot?.selfId,
        session.channelId, session.userId, eventId];
      if (parts.some(value => typeof value !== 'string' || !value.trim())) {
        throw Error('生图去重需要插件、平台、机器人、频道、用户和事件编号');
      }
      return JSON.stringify(parts);
    },
    findJob: bot.findImageJob,
    submit: bot.submitImage,
    send: sendImage,
  });

  const tasksService = Object.freeze({
    current(session, id) {
      const job = bot.currentJob(session, id);
      return job && Object.freeze(structuredClone(job));
    },
    retry: bot.retry,
  });

  const service = {
    dataDir: config.dataDir,
    canAccess: session => platforms.canAccess(session) && (!ownerCtx?.filter || ownerCtx.filter(session)),
    findImageJob: imagesService.findJob,
    submitImage: imagesService.submit,
    sendCommandImage: imagesService.send,
    currentJob: tasksService.current,
    retry: tasksService.retry,
    web: webService,
    help: helpService,
    images: imagesService,
    tasks: tasksService,
  };
  if (ownerCtx) {
    // Koishi Console's ServiceProvider reads the own Context.current property
    // to associate a service with its providing plugin fork.
    Object.defineProperty(service, contextKey, { value: ownerCtx, enumerable: false });
  }
  return Object.freeze(service);
}

module.exports = { createBridgeService, enrichWebSegments };
