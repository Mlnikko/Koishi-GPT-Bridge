'use strict';
const { createHash } = require('node:crypto');

function qqRequestDigest(session) {
  const raw = session.qq || session.event?._data;
  const click = raw?.t === 'INTERACTION_CREATE';
  // QQ can redeliver a button press with a different envelope ID.
  const id = click ? raw.d?.id || raw.id : session.messageId;
  if (!id) return;
  const identity = [session.selfId || session.bot?.selfId || '', session.channelId, session.userId,
    click ? 'button' : 'message', id];
  return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

module.exports = { qqRequestDigest };
