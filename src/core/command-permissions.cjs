'use strict';

// Every registered command must declare a baseline role. Mixed commands and
// changes to a shared group conversation are checked again using their arguments.
const COMMAND_ROLES = Object.freeze({
  '/help': 'user', '/new': 'user', '/chat': 'user', '/rename': 'user', '/close': 'user',
  '/mode': 'user', '/skill': 'user', '/preset': 'user', '/prompt': 'user', '/draw': 'user',
  '/status': 'user', '/stop': 'user', '/retry': 'user', '/logs': 'user', '/groupfriend': 'user',
  '/admin': 'admin', '/provider': 'admin', '/model': 'admin', '/webmodel': 'admin', '/backend': 'admin', '/reasoning': 'admin',
});
const GROUP_MUTATIONS = new Set(['/new', '/rename', '/close', '/stop']);

class CommandPermissions {
  constructor(config = {}) {
    this.enabled = config.commandPermissions !== false;
    this.admins = new Set(config.adminUsers || []);
    this.groupAdmins = new Set(config.groupFriendAdmins || []);
    this.sharedGroups = config.groupChatShared === true;
  }
  isAdmin(session) { return session.platform === 'qq' && this.admins.has(session.userId); }
  canManage(session) { return !this.enabled || this.isAdmin(session); }
  canEditLibrary(session) { return this.enabled && this.isAdmin(session); }
  canManageGroup(session, info) {
    return this.isAdmin(session) || info.isAdmin || this.groupAdmins.has(session.userId);
  }
  shared(session) { return this.sharedGroups && session.isDirect === false; }
  label(session) { return !this.enabled ? '开放模式' : this.isAdmin(session) ? '开发 / 管理账号' : '普通用户'; }
  denial(session, name, value, role = COMMAND_ROLES[name]) {
    if (this.canManage(session)) return;
    const deny = '此操作需要开发 / 管理权限，请联系管理员。';
    if (role !== 'user') return deny;
    if (name === '/mode' && value?.trim().split(/\s+/).length > 1) return deny;
    // Match each handler's grammar, including /skill's case-sensitive actions.
    const line = (value || '').split(/\r?\n/)[0];
    const action = name === '/skill'
      ? /^(list|show|off)(?:[ \t]+.*)?$/.exec(line)?.[1]
      : /^(list|show|preview|create|edit|delete|off)(?:[ \t]+.*)?$/i.exec(line)?.[1].toLowerCase();
    if (['/preset', '/prompt'].includes(name) && ['create', 'edit', 'delete'].includes(action)) return deny;
    if (!this.shared(session)) return;
    const changesLibrarySelection = ['/skill', '/preset', '/prompt'].includes(name) && value
      && !['list', 'show', ...(name === '/prompt' ? ['preview'] : [])].includes(action);
    if (GROUP_MUTATIONS.has(name) || (['/chat', '/mode'].includes(name) && value) || changesLibrarySelection)
      return '当前为群内共享会话，此操作会影响全群，需要开发 / 管理权限。';
  }
  helpItem(session, item) {
    if (this.denial(session, item.name, undefined, item.role)) return;
    if (this.canManage(session)) return item;
    const descriptions = {
      '/status': '当前会话任务进度；带编号查询任务',
      '/preset': '公共预设；list/show 查看，名称选择，off 关闭',
      '/prompt': '图片模板；list/show/preview 查看，名称选择，off 关闭',
      '/groupfriend': '查看本群群友状态；设置由群管理员管理',
    };
    if (this.shared(session)) Object.assign(descriptions, {
      '/chat': '查看本群共享话题列表', '/mode': '查看当前模式；切换由管理账号操作',
      '/skill': '查看共享会话技能；list/show 查看技能库',
      '/preset': '查看共享会话预设；list/show 查看预设库',
      '/prompt': '查看共享模板；list/show/preview 查看或预览',
    });
    const readonlyDefinitions = {
      '/chat': '/chat', '/mode': '/mode', '/skill': '/skill [list|show 名称]',
      '/preset': '/preset [list|show 名称]', '/prompt': '/prompt [list|show|preview 参数]',
    };
    const definition = (this.shared(session) && readonlyDefinitions[item.name])
      || (item.name === '/groupfriend' ? '/groupfriend [status]' : item.definition);
    return { ...item, definition, description: descriptions[item.name] || item.description };
  }
}

module.exports = { CommandPermissions, COMMAND_ROLES };
