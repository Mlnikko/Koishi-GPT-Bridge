'use strict';

// Every registered command must declare a baseline role. Mixed commands and
// changes to a shared group conversation are checked again using their arguments.
const COMMAND_ROLES = Object.freeze({
  '/help': 'user',
  '/chat': 'user',
  '/chat new': 'user',
  '/chat rename': 'user',
  '/chat close': 'user',
  '/mode': 'user',
  '/skill': 'user',
  '/task': 'user',
  '/task stop': 'user',
  '/task retry': 'user',
  '/notify': 'user',
  '/admin': 'admin',
  '/admin provider': 'admin',
  '/admin webmodel': 'admin',
  '/admin reasoning': 'admin',
});
const GROUP_MUTATIONS = new Set(['/chat new', '/chat rename', '/chat close', '/task stop']);

class CommandPermissions {
  constructor(config = {}) {
    this.enabled = config.commandPermissions !== false;
    this.admins = new Set(config.adminUsers || []);
    this.sharedGroups = config.groupChatShared === true;
  }
  isAdmin(session) { return session.platform === 'qq' && this.admins.has(session.userId); }
  canManage(session) { return !this.enabled || this.isAdmin(session); }
  canEditLibrary(session) { return this.enabled && this.isAdmin(session); }
  shared(session) { return this.sharedGroups && session.isDirect === false; }
  label(session) { return !this.enabled ? '开放模式' : this.isAdmin(session) ? '开发 / 管理账号' : '普通用户'; }
  denial(session, name, value, role = COMMAND_ROLES[name]) {
    if (this.canManage(session)) return;
    const deny = '此操作需要开发 / 管理权限，请联系管理员。';
    if (role !== 'user') return deny;
    if (!this.shared(session)) return;
    const line = (value || '').split(/\r?\n/)[0];
    const action = name === '/skill' ? /^(list|show|off)(?:[ \t]+.*)?$/.exec(line)?.[1] : undefined;
    const changesSkillSelection = name === '/skill' && value && !['list', 'show'].includes(action);
    if (GROUP_MUTATIONS.has(name) || (['/chat', '/mode'].includes(name) && value) || changesSkillSelection)
      return '当前为群内共享会话，此操作会影响全群，需要开发 / 管理权限。';
  }
  helpItem(session, item) {
    if (this.denial(session, item.name, undefined, item.role)) return;
    if (this.canManage(session)) return item;
    const descriptions = {
      '/task': '当前会话任务进度；带编号查询任务',
    };
    if (this.shared(session)) Object.assign(descriptions, {
      '/chat': '查看本群共享话题列表',
      '/mode': '查看当前模式；切换由管理账号操作',
      '/skill': '查看共享会话技能；list/show 查看技能库',
    });
    const readonlyDefinitions = {
      '/chat': '/chat', '/mode': '/mode', '/skill': '/skill [list|show 名称]',
    };
    const definition = (this.shared(session) && readonlyDefinitions[item.name]) || item.definition;
    return { ...item, definition, description: descriptions[item.name] || item.description };
  }
}

module.exports = { CommandPermissions, COMMAND_ROLES };
