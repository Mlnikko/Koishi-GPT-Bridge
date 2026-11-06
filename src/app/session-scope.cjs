'use strict';

const conversation = session => `${session.platform}:${session.channelId}`;
function defaultChatName(session) {
  const name = [session.username, session.event?.user?.name, session.userId]
    .find(value => typeof value === 'string' && value.trim()) || '默认会话';
  return name.trim().slice(0, 40);
}
const accessFilter = platform => session => platform.accepts(session);
module.exports = { conversation, defaultChatName, accessFilter };
