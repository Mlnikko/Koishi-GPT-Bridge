'use strict';
const MAX_IMAGE_JOB_CHARS = 8000;
const isImageJob = job => Boolean(job?.imageCaption);
const shouldPublishImageJob = job => !isImageJob(job) || job.publishToGallery === true;
const imageJobCaption = job => job?.imageCaption;

module.exports = { MAX_IMAGE_JOB_CHARS, isImageJob, shouldPublishImageJob, imageJobCaption };
