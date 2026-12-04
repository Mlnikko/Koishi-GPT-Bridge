'use strict';
const MAX_IMAGE_JOB_CHARS = 8000;
const isImageJob = job => !!job?.imageCaption;
const isCoserJob = job => !!(job?.imageCaption && job.messageId?.startsWith('daily-coser:'));

function imageJobCaption(job) {
  if (!isCoserJob(job)) return job.imageCaption;
  return job.imageCaption.replace(
    /^(?:Coser 盲盒|每日 Coser) · (.+)\n角色出处：(《.+》)(?:\nAI 生成的 Cosplay 图)?$/u,
    '$1 · $2',
  );
}

module.exports = { MAX_IMAGE_JOB_CHARS, isImageJob, isCoserJob, imageJobCaption };
