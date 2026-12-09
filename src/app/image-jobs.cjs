'use strict';
const {
  isCaptionedImageJob,
  captionedImageCaption,
  shouldPublishJobImages,
} = require('../core/job-policy.cjs');
const { normalizeWebProvider, webProvider, providersWithCapability } = require('../core/web-providers.cjs');
const { textMessage } = require('../lib/feedback.cjs');

function captionedDeliveryPolicy(caption) {
  return {
    onBusy: () => undefined,
    plan(job, messages) {
      if (messages[0]?.imageReply) return messages;
      if (messages.length !== 1 || messages[0].type !== 'image') throw Error('图片不可用');
      const { asset, mime } = messages[0];
      job.deliveryCursor = 0;
      return [
        { type: 'image', asset, ...(mime ? { mime } : {}), imageReply: true },
        { type: 'text', text: caption, imageReply: true },
      ];
    },
    onFailure(job, err) {
      if (err.code === 'delivery_uncertain') {
        job.deliveryErrorCode = err.code;
        return undefined;
      }
      delete job.deliveryErrorCode;
      if (job.deliveryCursor) {
        return textMessage(`图片已送达，说明发送失败：${job.deliveryError}\n可发送 /task retry ${job.id} 补发说明。`);
      }
      return textMessage(`${caption}\n图片发送失败：${job.deliveryError}\n可发送 /task retry ${job.id} 取回图片。`);
    },
  };
}

function deliveryPolicyFor(job) {
  const caption = captionedImageCaption(job);
  return caption ? captionedDeliveryPolicy(caption) : undefined;
}

function createImageJobs({ queue, providers, sessions, userOwner, conversation }) {
  const findImageJob = key => queue.findByLookupKey(key);

  function submitImage(session, { key, prompt, caption, publishToGallery = false, provider = 'chatgpt' }) {
    if (typeof key !== 'string' || !key || typeof caption !== 'string' || !caption.trim()
      || typeof prompt !== 'string' || !prompt.trim()) {
      throw Error('生图任务需要唯一编号、提示词和图片说明');
    }
    const targetProvider = normalizeWebProvider(provider);
    if (webProvider(targetProvider).capabilities.imageGeneration !== true) {
      const supported = providersWithCapability('imageGeneration').map(site => site.id).join(' 或 ');
      throw Error(`生图任务目前仅支持 ${supported} 网页后台`);
    }
    const known = findImageJob(key);
    if (known) return known;
    const input = [{ type: 'text', text: prompt }];
    const task = { mode: 'chat', provider: targetProvider, input };
    providers.forTask(task);
    const { job, duplicate } = queue.enqueue({
      owner: userOwner(session),
      conversation: conversation(session),
      messageId: key,
      mode: task.mode,
      provider: task.provider,
      segments: input,
      imageCaption: caption,
      publishToGallery: Boolean(publishToGallery),
    });
    if (!duplicate) {
      sessions.set(job.id, session);
      setImmediate(() => queue.pump());
    }
    return job.id;
  }

  return {
    findImageJob,
    submitImage,
    isImageJob: isCaptionedImageJob,
    shouldPublish: shouldPublishJobImages,
    deliveryPolicy: deliveryPolicyFor,
    failureHeading: job => (isCaptionedImageJob(job)
      ? `${captionedImageCaption(job)}\n图片生成失败（任务 ${job.id}）`
      : `任务 ${job.id} 失败`),
  };
}

module.exports = {
  captionedDeliveryPolicy,
  deliveryPolicyFor,
  createImageJobs,
  captionedImageCaption,
};
