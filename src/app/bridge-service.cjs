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

  const webService = Object.freeze({
    health: () => web.health(),
    hasPendingWork: () => bot.hasPendingWork(),
    async run(job, options = {}) {
      if (!job || typeof job !== 'object' || Array.isArray(job)) throw Error('网页任务参数无效');
      if (typeof job.id !== 'string' || !job.id.trim()) throw Error('网页任务缺少有效编号');
      if (typeof job.dir !== 'string' || !job.dir.trim()) throw Error('网页任务缺少有效目录');
      const site = webProvider(job.provider || 'chatgpt');
      const mode = job.mode || 'chat';
      if (!site.modes.includes(mode)) throw Error(`${site.label} 不支持模式：${mode}`);
      if (!Array.isArray(job.input) || !job.input.length) throw Error('网页任务缺少输入内容');
      const normalizedJob = { ...job, provider: site.id, mode };
      providers.forTask(normalizedJob);
      if (web.closed) throw codedError('interrupted', '网页连接器已关闭，任务未提交');
      const timeoutMs = Number.isSafeInteger(options.timeoutMs) && options.timeoutMs > 0
        ? options.timeoutMs : config.replyTimeoutMs;
      const deadline = Date.now() + timeoutMs;
      const remaining = () => {
        const left = deadline - Date.now();
        if (left <= 0) throw codedError('reply_expired', '网页任务等待超时');
        return left;
      };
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
        timeoutMs: remaining(),
        remaining,
      });
      return enrichWebSegments(job.dir, segments);
    },
  });

  const helpService = Object.freeze({
    sections: session => commands.helpMenu(session, bot.currentChat(session)).sections,
    describe: (session, topic) => commands.help(session, bot.currentChat(session), topic),
    status: session => ({ mode: modeLabel(bot.currentChat(session)), role: commands.permissions.label(session) }),
  });

  const imagesService = Object.freeze({
    findJob: bot.findImageJob,
    submit: bot.submitImage,
    send: sendImage,
  });

  const tasksService = Object.freeze({
    current: bot.currentJob,
    retry: bot.retry,
  });

  const service = {
    dataDir: config.dataDir,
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
