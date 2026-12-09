'use strict';

// Single source of truth for Bridge's command catalog, roles, shared-group
// mutation guards, help layout, and native Koishi command registrations.
const ROOT_COMMANDS = Object.freeze([
  Object.freeze({ name: 'bridge.help', definition: 'bridge.help [topic:text]', aliases: Object.freeze(['/bridge.help', '/bhelp']), description: '查看 Koishi AI Chat Bridge 帮助', canonical: '/help' }),
  Object.freeze({ name: 'chat', definition: 'chat [rest:text]', aliases: Object.freeze(['/chat']), description: '查看、新建、切换、重命名或关闭网页话题', canonical: '/chat' }),
  Object.freeze({ name: 'mode', definition: 'mode [rest:text]', aliases: Object.freeze(['/mode']), description: '切换聊天或工作模式', canonical: '/mode' }),
  Object.freeze({ name: 'task', definition: 'task [rest:text]', aliases: Object.freeze(['/task']), description: '查询、停止或重发网页任务', canonical: '/task' }),
  Object.freeze({ name: 'skill', definition: 'skill [rest:text]', aliases: Object.freeze(['/skill']), description: '管理工作模式原生 @技能', canonical: '/skill' }),
  Object.freeze({ name: 'notify', definition: 'notify [rest:text]', aliases: Object.freeze(['/notify']), description: '开关过程通知（on / off）', canonical: '/notify' }),
  Object.freeze({ name: 'admin', definition: 'admin [rest:text]', aliases: Object.freeze(['/admin']), description: '管理网页后台、网页模型与推理程度', canonical: '/admin' }),
]);

// Space-free dot aliases for high-frequency subcommands (compatible with QQ
// Bot Dashboard menu/command validation which disallows spaces).
const SUBCOMMAND_SHORTCUTS = Object.freeze([
  Object.freeze({ name: 'chat.new', definition: 'chat.new [name:text]', aliases: Object.freeze(['/chat.new']), description: '开启新的网页话题', canonical: '/chat new' }),
  Object.freeze({ name: 'task.retry', definition: 'task.retry [id:string]', aliases: Object.freeze(['/task.retry']), description: '重发已取回的回复或图片', canonical: '/task retry' }),
  Object.freeze({ name: 'task.stop', definition: 'task.stop [id:string]', aliases: Object.freeze(['/task.stop']), description: '停止当前或指定任务', canonical: '/task stop' }),
]);

const KOISHI_COMMANDS = Object.freeze([...ROOT_COMMANDS, ...SUBCOMMAND_SHORTCUTS]);

const COMMAND_CATALOG = Object.freeze({
  '/help': Object.freeze({ path: '/help', section: 'chat', role: 'user', helpDefinition: '/bridge.help [分类]' }),
  '/chat': Object.freeze({
    path: '/chat', section: 'chat', role: 'user', helpDefinition: '/chat',
    routes: Object.freeze([
      Object.freeze({ path: '/chat use', required: true, description: '切换到指定话题', summary: 'use 编号切换' }),
    ]),
  }),
  '/chat new': Object.freeze({
    path: '/chat new', section: 'chat', role: 'user', groupMutation: true, summary: 'new 新建',
    routes: Object.freeze([Object.freeze({ path: '/chat.new', hidden: true })]),
  }),
  '/chat rename': Object.freeze({ path: '/chat rename', section: 'chat', role: 'user', groupMutation: true, summary: 'rename 改名' }),
  '/chat close': Object.freeze({ path: '/chat close', section: 'chat', role: 'user', groupMutation: true, summary: 'close 关闭' }),
  '/mode': Object.freeze({ path: '/mode', section: 'chat', role: 'user' }),
  '/task': Object.freeze({ path: '/task', section: 'task', role: 'user' }),
  '/task stop': Object.freeze({
    path: '/task stop', section: 'task', role: 'user', groupMutation: true, summary: 'stop 停止',
    routes: Object.freeze([Object.freeze({ path: '/task.stop', hidden: true })]),
  }),
  '/task retry': Object.freeze({
    path: '/task retry', section: 'task', role: 'user', summary: 'retry 取回回复',
    routes: Object.freeze([Object.freeze({ path: '/task.retry', hidden: true })]),
  }),
  '/skill': Object.freeze({ path: '/skill', section: 'resource', role: 'user' }),
  '/notify': Object.freeze({ path: '/notify', section: 'preference', role: 'user' }),
  '/admin': Object.freeze({ path: '/admin', section: 'admin', role: 'admin' }),
  '/admin provider': Object.freeze({ path: '/admin provider', section: 'admin', role: 'admin', summary: 'provider 后台' }),
  '/admin webmodel': Object.freeze({ path: '/admin webmodel', section: 'admin', role: 'admin', summary: 'webmodel 网页模型' }),
  '/admin reasoning': Object.freeze({ path: '/admin reasoning', section: 'admin', role: 'admin', summary: 'reasoning 推理' }),
});

const COMMAND_ROLES = Object.freeze(Object.fromEntries(
  Object.entries(COMMAND_CATALOG).map(([name, item]) => [name, item.role]),
));

const GROUP_MUTATIONS = new Set(
  Object.entries(COMMAND_CATALOG).filter(([, item]) => item.groupMutation === true).map(([name]) => name),
);

const HELP_SECTIONS = Object.freeze([
  Object.freeze({ id: 'chat', label: '会话', aliases: Object.freeze(['会话', 'chat', 'session']) }),
  Object.freeze({ id: 'task', label: '任务', aliases: Object.freeze(['任务', 'task']) }),
  Object.freeze({ id: 'resource', label: '资源', aliases: Object.freeze(['资源', 'resource']) }),
  Object.freeze({ id: 'preference', label: '通知', aliases: Object.freeze(['通知', 'notify']) }),
  Object.freeze({ id: 'admin', label: '管理', aliases: Object.freeze(['管理', 'admin']) }),
]);

const ROOT_ORDER = Object.freeze(ROOT_COMMANDS.map(spec => spec.canonical));

const DAILY_COMMANDS = Object.freeze({
  chat: Object.freeze(['/help', '/chat', '/mode', '/task']),
  work: Object.freeze(['/help', '/chat', '/mode', '/task', '/skill']),
});

module.exports = {
  ROOT_COMMANDS,
  SUBCOMMAND_SHORTCUTS,
  KOISHI_COMMANDS,
  COMMAND_CATALOG,
  COMMAND_ROLES,
  GROUP_MUTATIONS,
  HELP_SECTIONS,
  ROOT_ORDER,
  DAILY_COMMANDS,
};
