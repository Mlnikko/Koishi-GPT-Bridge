'use strict';
const { COMMAND_ROLES, GROUP_MUTATIONS } = require('./command-catalog.cjs');
const { DEFAULT_PLATFORM_ID } = require('./platforms.cjs');

class CommandPermissions {
  constructor(config = {}, { platforms } = {}) {
    this.enabled = config.commandPermissions !== false;
    this.admins = new Set(config.adminUsers || []);
    this.sharedGroups = config.groupChatShared === true;
    this.platforms = platforms;
  }
  isAdmin(session) {
    if (this.platforms) {
      const account = this.platforms.owner(session);
      return Boolean(account && this.admins.has(account));
    }
    return session?.platform === DEFAULT_PLATFORM_ID && this.admins.has(session.userId);
  }
  canManage(session) { return !this.enabled || this.isAdmin(session); }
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
    const helpDefinition = (this.shared(session) && readonlyDefinitions[item.name]) || item.helpDefinition;
    return { ...item, helpDefinition, description: descriptions[item.name] || item.description };
  }
}

module.exports = { CommandPermissions, COMMAND_ROLES };
