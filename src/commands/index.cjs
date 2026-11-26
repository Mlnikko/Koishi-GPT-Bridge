'use strict';
const { CommandRegistry } = require('./registry.cjs');
const { registerSessions } = require('./sessions.cjs');
const { registerModes } = require('./modes.cjs');
const { registerSkills } = require('./skills.cjs');
const { registerPresets } = require('./presets.cjs');
const { registerTemplates } = require('./templates.cjs');
const { conversation, defaultChatName } = require('../app/session-scope.cjs');
const { textMessage } = require('../lib/feedback.cjs');
const { CommandPermissions } = require('../core/command-permissions.cjs');

function createCommands({ bot, chats, skills, presets, imagePrompts, config, readCommand, sendMenu }) {
  const permissions = new CommandPermissions(config);
  const registry = new CommandRegistry({ readCommand, permissions, groupFriendGroups: config.groupFriendGroups });
  const command = (definition, description) => registry.command(definition, description);
  const manage = fn => ({ session }, value) => textMessage(fn(bot.owner(session), conversation(session), value,
    defaultChatName(session, config), bot.userOwner(session), session));
  const context = { defaultWebProvider: config.defaultWebProvider, command, manage, bot, chats, skills, presets, imagePrompts, maxTextChars: config.maxTextChars,
    busy: bot.busy, currentJob: bot.currentJob, duplicateMessage: bot.duplicateMessage,
    notifications: bot.notifications, status: bot.status, forward: bot.forward, permissions };
  command('/help [分类:string]', '常用帮助；分类或 all 查看详情').action(async ({ session }, topic) => {
    const chat = bot.currentChat(session);
    if (!topic && await sendMenu?.(session, registry.helpMenu(session, chat))) return;
    return registry.help(session, chat, topic);
  });
  command('/admin', '后台、模型与推理设置').action(({ session }) => registry.help(session, bot.currentChat(session), 'admin'));
  registerSessions(context);
  registerModes(context);
  registerSkills(context);
  registerPresets(context);
  registerTemplates(context);
  command('/status [任务编号:string]', '连接与任务状态').action(({ session }, id) => permissions.canManage(session)
    ? bot.connectionStatus(session, id) : bot.taskStatus(session, id));
  command('/stop [任务编号:string]', '停止当前或指定任务').action(({ session }, id) => bot.stop(session, id));
  command('/retry [任务编号:string]', '重发已取回的回复，不重新生成').action(({ session }, id) => bot.retry(session, id));
  command('/logs [on|off:string]', '过程通知 on/off').action(({ session }, mode) => bot.logs(session, mode));
  command('/groupfriend [操作:text]', '群友状态；管理员可 on/off/clear/provider 后台').action(() => '请在配置了 groupFriendGroups 的群里 @ 机器人使用 /groupfriend。');
  return registry;
}
module.exports = { createCommands };
