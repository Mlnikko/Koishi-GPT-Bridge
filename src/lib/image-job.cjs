'use strict';
const fs = require('node:fs');
const path = require('node:path');

const isImageJob = job => !!(job?.imageCaption || job?.dailyPear);
const isCoserJob = job => !!(job?.imageCaption && job.messageId?.startsWith('daily-coser:'));

// Jobs queued before the plugin split stored a card object, or just a flag
// pointing to the draw receipt. They remain replayable after gacha is unloaded.
function imageJobCaption(root, job) {
  if (isCoserJob(job)) {
    return job.imageCaption.replace(
      /^(?:Coser 盲盒|每日 Coser) · (.+)\n角色出处：(《.+》)(?:\nAI 生成的 Cosplay 图)?$/u,
      '$1 · $2',
    );
  }
  if (job.imageCaption) return job.imageCaption;
  if (!job.dailyPear) return;
  const [image, text] = job.deliveryPlan || [];
  const saved = image?.caption || (text?.imageReply ? text.text : undefined);
  if (saved) return saved;
  let card = job.dailyPear;
  if (card === true) {
    const match = /^daily-pear:(\d{4}-\d{2}-\d{2}):([a-f0-9]{64})$/.exec(job.messageId);
    if (match) {
      try {
        const record = JSON.parse(fs.readFileSync(path.join(root, 'daily-pear', match[1], match[2] + '.json'), 'utf8'));
        if (record.card?.day === match[1] && (!record.jobId || record.jobId === job.id)) card = record.card;
      } catch { /* An old card can still be delivered without its receipt. */ }
    }
  }
  return card.name && card.rarity && Number.isFinite(card.probability)
    ? `今日冻梨：【${card.rarity}】${card.name}（该稀有度概率 ${card.probability}%）。` : '今日冻梨';
}

module.exports = { isImageJob, isCoserJob, imageJobCaption };
