'use strict';

const conversation = session => `${session.platform}:${session.channelId}`;
const sharedGroup = (session, config) => config?.groupChatShared === true && session.isDirect === false;
function conversationOwner(session, userOwner, config) {
  // Shared scopes never reuse a member's personal history. Include the bot
  // account so two bots in the same group keep separate conversations.
  return sharedGroup(session, config)
    ? JSON.stringify(['group', session.platform, session.selfId || session.bot?.selfId || '', session.channelId])
    : userOwner;
}
function defaultChatName(session, config) {
  const names = sharedGroup(session, config)
    ? [session.event?.channel?.name, session.event?.guild?.name, '群聊会话']
    : [session.username, session.event?.user?.name, session.userId];
  const name = names
    .find(value => typeof value === 'string' && value.trim()) || '默认会话';
  return name.trim().slice(0, 40);
}
const accessFilter = platform => session => platform.accepts(session);
module.exports = { conversation, conversationOwner, defaultChatName, accessFilter };
