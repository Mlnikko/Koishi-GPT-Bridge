'use strict';

// Routes and help share this catalog. The keys remain stable action IDs so
// canonical commands and compatibility aliases always use the same policy.
const COMMAND_CATALOG = Object.freeze({
  '/help': { path: '/help', section: 'chat' },
  '/chat': { path: '/chat', section: 'chat', helpDefinition: '/chat', routes: [
    { path: '/chat use', required: true, description: '切换到指定话题', summary: 'use 编号切换' },
    { path: '/chat list', noValue: true, hidden: true, usage: '/chat' },
  ] },
  '/new': { path: '/chat new', section: 'chat', summary: 'new 新建' },
  '/rename': { path: '/chat rename', section: 'chat', summary: 'rename 改名' },
  '/close': { path: '/chat close', section: 'chat', summary: 'close 关闭' },
  '/mode': { path: '/mode', section: 'chat' },
  '/status': { path: '/task', section: 'task', routes: [{ path: '/task status', hidden: true }] },
  '/stop': { path: '/task stop', section: 'task', summary: 'stop 停止' },
  '/retry': { path: '/task retry', section: 'task', summary: 'retry 取回回复' },
  '/skill': { path: '/skill', section: 'resource' },
  '/preset': { path: '/preset', section: 'resource' },
  '/prompt': { path: '/prompt', section: 'resource' },
  '/draw': { path: '/draw', section: 'resource' },
  '/logs': { path: '/notify', section: 'preference' },
  '/admin': { path: '/admin', section: 'admin' },
  '/provider': { path: '/admin provider', section: 'admin', summary: 'provider 后台' },
  '/model': { path: '/admin model', section: 'admin', summary: 'model 模型' },
  '/webmodel': { path: '/admin webmodel', section: 'admin', summary: 'webmodel 网页模型' },
  '/reasoning': { path: '/admin reasoning', section: 'admin', summary: 'reasoning 推理' },
  '/backend': { path: '/backend', section: 'admin', hidden: true },
  '/groupfriend': { path: '/groupfriend', section: 'group' },
});

const HELP_SECTIONS = Object.freeze([
  { id: 'chat', label: '会话', aliases: ['会话', 'chat', 'session'] },
  { id: 'task', label: '任务', aliases: ['任务', 'task'] },
  { id: 'resource', label: '资源', aliases: ['资源', 'resource'] },
  { id: 'preference', label: '通知', aliases: ['通知', 'notify'] },
  { id: 'admin', label: '管理', aliases: ['管理', 'admin'] },
  { id: 'group', label: '群友', aliases: ['群友', 'group'] },
]);
const ROOT_ORDER = ['/help', '/chat', '/mode', '/task', '/skill', '/preset', '/prompt', '/draw', '/notify', '/admin', '/groupfriend'];
const DAILY_COMMANDS = Object.freeze({
  chat: ['/help', '/chat', '/mode', '/task', '/prompt', '/draw'],
  work: ['/help', '/chat', '/mode', '/task', '/skill', '/prompt', '/draw'],
  local: ['/help', '/chat', '/mode', '/task', '/skill', '/preset'],
});

module.exports = { COMMAND_CATALOG, HELP_SECTIONS, ROOT_ORDER, DAILY_COMMANDS };
