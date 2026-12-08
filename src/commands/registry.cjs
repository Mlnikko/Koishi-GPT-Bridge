'use strict';
const { modeOf, modeLabel, normalizeMode } = require('../core/modes.cjs');
const { submissionText } = require('../core/message.cjs');
const { textMessage, safeReason } = require('../lib/feedback.cjs');
const { CommandPermissions, COMMAND_ROLES } = require('../core/command-permissions.cjs');
const { COMMAND_CATALOG, HELP_SECTIONS, ROOT_ORDER, DAILY_COMMANDS } = require('./catalog.cjs');

const rootOf = item => item.path.split(' ')[0];
const rootOrder = item => item.buttonId ? ROOT_ORDER.indexOf('/preset') + 0.5 : ROOT_ORDER.indexOf(rootOf(item));
const dailyRoutes = (items, mode) => items.filter(item => DAILY_COMMANDS[mode].includes(rootOf(item)) || item.section === 'group');
const displayDefinition = item => {
  const definition = (item.helpDefinition || item.definition).replace(/:string|:text/g, '');
  return item.required ? definition.replace(/\[([^\]]+)\]/g, '$1') : definition;
};
const pathOrder = Object.values(COMMAND_CATALOG).flatMap(item => [item.path, ...(item.routes || []).map(route => route.path)]);
const escapePattern = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

class CommandRegistry {
  constructor({ readCommand, permissions = new CommandPermissions({}), groupFriendGroups = [], isExternalCommand = () => false }) {
    this.items = new Map(); this.routes = []; this.readCommand = readCommand; this.permissions = permissions;
    this.groupFriendGroups = new Set(groupFriendGroups);
    this.isExternalCommand = isExternalCommand;
  }
  owns(session, text) {
    return Boolean(this.routes.find(route => route.pattern.test(text) && (!route.accepts || route.accepts(session))));
  }
  command(definition, description) {
    const name = definition.split(' ')[0];
    if (!Object.hasOwn(COMMAND_ROLES, name)) throw Error('未声明命令权限：' + name);
    if (this.items.has(name)) throw Error('重复命令：' + name);
    return { action: handler => {
      const metadata = COMMAND_CATALOG[name], suffix = definition.slice(name.length);
      const item = { name, ...metadata, definition: metadata.path + suffix, description, handler };
      this.items.set(name, item);
      const routes = [item, ...(metadata.routes || []).map(route => ({ ...item, helpDefinition: undefined,
        ...route, definition: route.path + (route.noValue ? '' : suffix) }))];
      if (metadata.path !== name) routes.push({ ...item, path: name, hidden: true });
      for (const route of routes) {
        route.pattern = new RegExp('^' + route.path.split(' ').map(escapePattern).join('\\s+') + '(?:\\s+([\\s\\S]*))?$', 'i');
        this.routes.push(route);
      }
      // Match subcommands before their roots, without consuming any of the body.
      this.routes.sort((a, b) => b.path.length - a.path.length);
      return this;
    } };
  }
  registerImageCommand({ name, description, label, buttonId, accepts, argument, run, natural }) {
    if (!/^\/[a-z]+$/.test(name) || this.items.has(name) || this.routes.some(route => route.path === name))
      throw Error('无效或重复的生图命令：' + name);
    if (!buttonId || buttonId.startsWith('bridge_help_') || this.routes.some(route => route.buttonId === buttonId))
      throw Error('无效或重复的生图按钮：' + buttonId);
    if (natural !== undefined && (!natural || typeof natural.match !== 'function' || !natural.clarify
      || typeof natural.clarify !== 'string' || !natural.actions || !Object.keys(natural.actions).length
      || Object.entries(natural.actions).some(([id, action]) => !/^[a-z][a-z0-9-]*\.[a-z][a-z0-9-]*$/.test(id)
        || !action || typeof action.description !== 'string' || typeof action.validate !== 'function' || typeof action.run !== 'function')))
      throw Error('无效的自然语言操作声明：' + name);
    const definition = argument ? `${name} [${argument}:text]` : name;
    const item = { name, definition, path: name, section: 'resource', role: 'user', description,
      label, buttonId, accepts, natural, handler: ({ session }, value) => run(session, value),
      pattern: new RegExp('^' + name + '(?:\\s+([\\s\\S]*))?$', 'i') };
    this.items.set(name, item);
    this.routes.push(item);
    return () => {
      if (this.items.get(name) !== item) return;
      this.items.delete(name);
      this.routes = this.routes.filter(route => route !== item);
    };
  }
  visibleRoutes(session) {
    return this.routes.filter(item => !item.hidden
      && (!item.accepts || item.accepts(session))
      && (item.name !== '/groupfriend' || (session.platform === 'qq' && session.isDirect === false && this.groupFriendGroups.has(session.channelId)))
      && !this.permissions.denial(session, item.name, item.required ? 'ID' : undefined, item.role))
      .map(item => this.permissions.helpItem(session, item)).filter(Boolean)
      .sort((a, b) => rootOrder(a) - rootOrder(b)
        || pathOrder.indexOf(a.path) - pathOrder.indexOf(b.path));
  }
  summaries(items, daily = false) {
    const roots = [...new Set(items.map(rootOf))];
    return roots.map(root => {
      const item = items.find(item => item.path === root), children = items.filter(item => rootOf(item) === root && item.path !== root);
      if (!item) return '';
      const description = daily && item.section === 'resource' ? item.description.split('；')[0] : item.description;
      return displayDefinition(item) + '：' + description
        + (children.length ? '；' + children.map(child => child.summary).join('，') : '');
    }).filter(Boolean).join('\n');
  }
  helpMenu(session, chat) {
    const items = this.visibleRoutes(session);
    const sections = HELP_SECTIONS.filter(section => items.some(item => item.section === section.id));
    return { mode: modeLabel(chat), role: this.permissions.label(session), sections,
      actions: items.filter(item => item.buttonId) };
  }
  helpForSection(session, chat, id) {
    const section = HELP_SECTIONS.find(item => item.id === id);
    if (section) return this.help(session, chat, section.label);
  }
  help(session, chat, topic) {
    const key = topic?.trim().toLowerCase(), all = ['all', '全部'].includes(key);
    const section = HELP_SECTIONS.find(section => section.aliases.includes(key));
    let mode = modeOf(chat);
    if (key && !all && !section) {
      try { mode = normalizeMode(key); }
      catch { throw Error('用法：/help [会话|任务|资源|通知|管理|群友|all]'); }
    }
    const items = this.visibleRoutes(session);
    const header = '当前模式：' + modeLabel(chat) + '；命令权限：' + this.permissions.label(session) + '。\n';
    if (section) {
      const selected = items.filter(item => item.section === section.id && item.name !== '/admin');
      return textMessage(header + section.label + '命令：\n'
        + (selected.map(item => displayDefinition(item) + '：' + item.description).join('\n') || '此处没有当前账号可用的操作。')
        + (section.id === 'admin' && this.permissions.canManage(session)
          ? '\n公共预设维护：/preset create 或 edit 名称 后换行填写正文，/preset delete 名称 删除。' : ''));
    }
    if (all) return textMessage(header + HELP_SECTIONS.map(section => {
      const content = this.summaries(items.filter(item => item.section === section.id));
      return content ? section.label + '：\n' + content : '';
    }).filter(Boolean).join('\n') + '\n发送 /help 会话、/help 任务、/help 资源 查看详细用法。');
    const daily = dailyRoutes(items, mode);
    return textMessage(header + '直接发文字、图片或引用即可对话；群内命令需 @ 机器人。\n'
      + this.summaries(daily, true)
      + items.filter(item => item.buttonId).map(item => '\n' + item.name + '：' + item.description.split('；')[0]).join('')
      + '\n详细用法：/help 会话、/help 任务、/help 资源；/help all 查看全部。'
      + (this.permissions.canManage(session) ? '\n管理设置：/admin。' : ''));
  }
  async dispatch(session, next, shortcut) {
    const segments = this.readCommand(session.elements);
    if (segments.some(segment => segment.type === 'image')) return next();
    const text = shortcut ?? (session.stripped?.content ?? submissionText(segments)).trim();
    if (/^桥接(?:帮助|连接|日志|状态|取消|重发|新建会话|会话列表|切换会话|重命名会话|关闭会话|记录|重开会话)(?:\s|$)/.test(text))
      return '命令已精简，请发送 /help 查看。';
    const match = /^(\/[a-z]+)(?=\s|$)/i.exec(text);
    if (!match) return next();
    const command = this.routes.find(route => route.pattern.test(text) && (!route.accepts || route.accepts(session)));
    if (!command) {
      if (this.isExternalCommand(session, text)) return next();
      return '没有这个命令：' + match[1] + '。/help 查看常用命令。';
    }
    const value = command.pattern.exec(text)[1]?.trim();
    const denied = this.permissions.denial(session, command.name, value, command.role);
    if (denied) return denied;
    if ((command.required && !value) || (value && (command.noValue || !command.definition.includes('[')
      || (command.definition.includes(':string') && /\s/.test(value)))))
      return '用法：' + (command.usage || displayDefinition(command));
    try { return await command.handler({ session }, value); }
    catch (err) { return textMessage(safeReason(err.message)); }
  }
}
module.exports = { CommandRegistry };
