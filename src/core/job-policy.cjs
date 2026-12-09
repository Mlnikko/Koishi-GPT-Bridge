'use strict';
const { isGeneratedImage } = require('../lib/reply.cjs');
const { codedError } = require('../lib/feedback.cjs');

const MAX_CAPTIONED_IMAGE_CHARS = 8000;
const isCaptionedImageJob = job => Boolean(job?.imageCaption);
const captionedImageCaption = job => job?.imageCaption;
const shouldPublishJobImages = job => !isCaptionedImageJob(job) || job.publishToGallery === true;

// Default queue policy preserving captioned-image jobs while keeping JobQueue
// itself free of feature-specific rules.
const DEFAULT_JOB_POLICY = Object.freeze({
  maxInputChars(request, defaultMaxChars) {
    return request?.imageCaption ? MAX_CAPTIONED_IMAGE_CHARS : defaultMaxChars;
  },
  lookupKey(job) {
    return isCaptionedImageJob(job) ? job.messageId : undefined;
  },
  extraFields(request) {
    return {
      ...(request?.imageCaption ? { imageCaption: request.imageCaption } : {}),
      ...(request?.publishToGallery ? { publishToGallery: true } : {}),
    };
  },
  transformOutput(job, segments) {
    if (!isCaptionedImageJob(job)) return segments;
    const image = segments.find(isGeneratedImage);
    if (!image) throw codedError('no_image', '本次生图没有返回图片');
    return [image];
  },
  onRecoverSendingFailure(job) {
    if (isCaptionedImageJob(job)) job.deliveryErrorCode = 'delivery_uncertain';
  },
});

module.exports = {
  MAX_CAPTIONED_IMAGE_CHARS,
  isCaptionedImageJob,
  captionedImageCaption,
  shouldPublishJobImages,
  DEFAULT_JOB_POLICY,
};
