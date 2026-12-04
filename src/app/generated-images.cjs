'use strict';
const path = require('node:path');
const { providerOf } = require('../core/providers.cjs');
const { replyAssetPath } = require('../lib/reply-assets.cjs');
const { isGeneratedImage } = require('../lib/reply.cjs');

function publishGeneratedImages(ctx, job, session) {
  if (job.status !== 'ready') return;
  const files = [];
  for (const item of job.output || []) {
    if (!isGeneratedImage(item)) continue;
    try { files.push(path.resolve(replyAssetPath(job.dir, item.asset, item.mime || 'image/png'))); }
    catch { ctx.logger('codex-image-local').warn?.('任务 ' + job.id + ' 的结果图片路径无效。'); }
  }
  if (!files.length) return;
  try {
    ctx.emit(session, 'chatgpt-bridge/generated-images', {
      jobId: job.id, provider: providerOf(job), conversation: job.conversation,
      platform: session.platform, channelId: session.channelId, isDirect: session.isDirect, files,
    });
  } catch {
    ctx.logger('codex-image-local').warn?.('任务 ' + job.id + ' 的生成图片事件分发失败。');
  }
}

module.exports = { publishGeneratedImages };
