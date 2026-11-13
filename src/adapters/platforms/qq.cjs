'use strict';
const fs = require('node:fs');
const { replyAssetPath } = require('../../lib/reply-assets.cjs');
const { textMessage } = require('../../lib/feedback.cjs');
const { sessionSegments } = require('../koishi/message.cjs');

function groupMessageInfo(session) {
  const raw = session.event?._data?.d || session.qq?.d;
  const selfId = session.selfId || session.bot?.selfId;
  const elements = session.elements || [];
  return {
    mentioned: !!session.stripped?.appel || elements.some(e => e.type === 'at' && selfId && e.attrs?.id === selfId)
      || raw?.mentions?.some(user => user.is_you === true) === true,
    isBot: session.event?.user?.isBot === true || raw?.author?.bot === true || (!!selfId && session.userId === selfId),
    isAdmin: session.event?.member?.roles?.some(role => ['admin', 'owner'].includes(role.id)) === true,
  };
}

function createQQPlatform(config) {
  const users = new Set(config.allowedUsers);
  return {
    id: 'qq', label: 'QQ', read: sessionSegments, groupMessageInfo,
    accepts: session => session.platform === 'qq' && (session.isDirect
      ? users.has('*') || users.has(session.userId)
      : config.groupChat === true && !!session.stripped?.appel),
    // Keep legacy owner keys; adding another platform must namespace its owners.
    owner: session => session.userId,
    generationDeadline: session => session ? session.timestamp + 270000 : Infinity,
    expiredMessage: mode => '消息等待过久，QQ 回复窗口即将到期；本次未提交'
      + (mode === 'local' ? '本地模型' : '网页') + '，请重新发送。',
    isFresh: session => Date.now() - session.timestamp < 298000,
    assertFresh(session) {
      if (!this.isFresh(session)) throw Error('QQ 回复窗口已过期，请用「/task retry」取回回复');
    },
    render(item, job) {
      if (item.type !== 'image') return textMessage(item.text);
      const mime = item.mime || 'image/png';
      const bytes = fs.readFileSync(replyAssetPath(job.dir, item.asset, mime));
      return `<img src="data:${mime};base64,${bytes.toString('base64')}"/>`;
    },
    async send(session, content, timeoutMs) {
      let timer;
      try {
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
