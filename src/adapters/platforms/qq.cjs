'use strict';
const fs = require('node:fs');
const { h } = require('koishi');
const { replyAssetPath } = require('../../lib/reply-assets.cjs');
const { textMessage } = require('../../lib/feedback.cjs');
const { sessionSegments } = require('../koishi/message.cjs');
const { sendImageReplyPart } = require('./qq-captioned-image.cjs');

function interactionEventOf(session) {
  const raw = session?.qq || session?.event?._data;
  if (raw?.t === 'INTERACTION_CREATE' && raw.d?.type === 11 && (session?.type === 'interaction/button' || !session?.messageId)) {
    return raw.id || raw.d.id || undefined;
  }
  return undefined;
}

function createQQPlatform(config) {
  const users = new Set(config.allowedUsers);
  const canAccess = session => session.platform === 'qq' && (session.isDirect
    ? users.has('*') || users.has(session.userId)
    : session.isDirect === false && config.groupChat === true);
  return {
    id: 'qq', label: 'QQ', maxPassiveReplies: 5, read: sessionSegments,
    canAccess,
    accepts: session => canAccess(session) && (session.isDirect || session.stripped?.atSelf === true
      || (session.stripped?.appel === true && !!interactionEventOf(session))),
    // Keep legacy owner keys; adding another platform must namespace its owners.
    owner: session => session.userId,
    generationDeadline: session => session ? session.timestamp + 270000 : Infinity,
    expiredMessage: () => '消息等待过久，QQ 回复窗口即将到期；本次未提交网页，请重新发送。',
    isFresh: session => Date.now() - session.timestamp < 298000,
    assertFresh(session) {
      if (!this.isFresh(session)) throw Error('QQ 回复窗口已过期，请用「/task retry」取回回复');
    },
    render(item, job) {
      if (item.type !== 'image') return item.imageReply ? { type: 'image-reply-text', text: item.text } : textMessage(item.text);
      const mime = item.mime || 'image/png';
      const bytes = fs.readFileSync(replyAssetPath(job.dir, item.asset, mime));
      if (item.imageReply) return { type: 'image-reply-media', bytes, mime };
      return `<img src="data:${mime};base64,${bytes.toString('base64')}"/>`;
    },
    async sendImage(session, bytes, mime, timeoutMs) {
      return this.send(session, { type: 'image-reply-media', bytes, mime }, timeoutMs);
    },
    async send(session, content, timeoutMs) {
      if (content?.type === 'image-reply-media' || content?.type === 'image-reply-text') {
        return sendImageReplyPart(this, session, content, interactionEventOf(session), timeoutMs);
      }
      let timer;
      try {
        const eventId = interactionEventOf(session);
        if (eventId) {
          this.assertFresh(session);
          session.seq ||= 0;
          content = [h('passive', { eventId, seq: ++session.seq }), ...h.normalize(content)];
        }
        const ids = await Promise.race([
          Promise.resolve().then(() => session.send(content)),
          new Promise((_, reject) => { timer = setTimeout(() => reject(Error('QQ 发送确认超时，送达状态不确定')), timeoutMs); }),
        ]);
        if (!ids?.length) throw Error('QQ 未确认发送成功');
      } finally { clearTimeout(timer); }
    },
  };
}
module.exports = { createQQPlatform };
