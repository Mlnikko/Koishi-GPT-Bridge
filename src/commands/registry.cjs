'use strict';
const { modeOf, modeLabel, normalizeMode } = require('../core/modes.cjs');
const { submissionText } = require('../core/message.cjs');
const { textMessage, safeReason } = require('../lib/feedback.cjs');
const { CommandPermissions, COMMAND_ROLES } = require('../core/command-permissions.cjs');
const { COMMAND_CATALOG, HELP_SECTIONS, ROOT_ORDER, DAILY_COMMANDS } = require('../core/command-catalog.cjs');

const rootOf = item => item.path.split(' ')[0];
const rootOrder = item => ROOT_ORDER.indexOf(rootOf(item));
const dailyRoutes = (items, mode) => items.filter(item => DAILY_COMMANDS[mode].includes(rootOf(item)));
const displayDefinition = item => {
  const definition = (item.helpDefinition || item.definition).replace(/:string|:text/g, '');
  return item.required ? definition.replace(/\[([^\]]+)\]/g, '$1') : definition;
};
const pathOrder = Object.values(COMMAND_CATALOG).flatMap(item => [item.path, ...(item.routes || []).map(route => route.path)]);
const escapePattern = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

class CommandRegistry {
  constructor({ readCommand, permissions = new CommandPermissions({}) }) {
    this.items = new Map();
    this.routes = [];
    this.readCommand = readCommand;
    this.permissions = permissions;
  }
  owns(session, text) {
    return Boolean(this.routes.find(route => route.pattern.test(text) && (!route.accepts || route.accepts(session))));
  }
  command(definition, description) {
    const argStart = definition.indexOf('[');
    const name = (argStart < 0 ? definition : definition.slice(0, argStart)).trim();
    const suffix = argStart < 0 ? '' : ' ' + definition.slice(argStart).trim();
    if (!Object.hasOwn(COMMAND_ROLES, name)) throw Error('未声明命令权限：' + name);
    if (this.items.has(name)) throw Error('重复命令：' + name);
    return { action: handler => {
      const metadata = COMMAND_CATALOG[name];
      const item = { name, ...metadata, definition: metadata.path + suffix, description, handler };
      this.items.set(name, item);
      const routes = [item, ...(metadata.routes || []).map(route => ({ ...item, helpDefinition: undefined,
        ...route, definition: route.path + (route.noValue ? '' : suffix) }))];
      for (const route of routes) {
        route.pattern = new RegExp('^' + route.path.split(' ').map(escapePattern).join('\\s+') + '(?:\\s+([\\s\\S]*))?$', 'i');
        this.routes.push(route);
      }
      this.routes.sort((a, b) => b.path.length - a.path.length);
      return this;
    } };
  }
  visibleRoutes(session) {
    return this.routes.filter(item => !item.hidden
      && (!item.accepts || item.accepts(session))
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
  allHelpSections() {
    return HELP_SECTIONS.map(({ id, label }) => ({ id, label }));
  }
  helpMenu(session, chat) {
    const items = this.visibleRoutes(session);
    const sections = HELP_SECTIONS.filter(section => items.some(item => item.section === section.id));
    return { mode: modeLabel(chat), role: this.permissions.label(session), sections };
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
      catch { throw Error('用法：/bridge.help [会话|任务|资源|通知|管理|all]'); }
    }
    const items = this.visibleRoutes(session);
    const header = '当前模式：' + modeLabel(chat) + '；命令权限：' + this.permissions.label(session) + '。\n';
    if (section) {
      const selected = items.filter(item => item.section === section.id && item.name !== '/admin');
      return textMessage(header + section.label + '命令：\n'
        + (selected.map(item => displayDefinition(item) + '：' + item.description).join('\n') || '此处没有当前账号可用的操作。'));
    }
    if (all) return textMessage(header + HELP_SECTIONS.map(section => {
      const content = this.summaries(items.filter(item => item.section === section.id));
      return content ? section.label + '：\n' + content : '';
    }).filter(Boolean).join('\n') + '\n发送 /bridge.help 会话、/bridge.help 任务、/bridge.help 资源 查看详细用法。');
    const daily = dailyRoutes(items, mode);
    return textMessage(header + '直接发文字、图片或引用即可对话；群内命令需 @ 机器人。\n'
      + this.summaries(daily, true)
      + '\n详细用法：/bridge.help 会话、/bridge.help 任务、/bridge.help 资源；/bridge.help all 查看全部。'
      + (this.permissions.canManage(session) ? '\n管理设置：/admin。' : ''));
  }
  async execute(session, text) {
    const trimmed = String(text || '').trim();
    const match = /^(\/[a-z][a-z0-9._-]*)(?=\s|$)/i.exec(trimmed);
    if (!match) return;
    const command = this.routes.find(route => route.pattern.test(trimmed) && (!route.accepts || route.accepts(session)));
    if (!command) return '没有这个命令：' + match[1] + '。/bridge.help 查看常用命令。';
    const value = command.pattern.exec(trimmed)[1]?.trim();
    const denied = this.permissions.denial(session, command.name, value, command.role);
    if (denied) return denied;
    if ((command.required && !value) || (value && (command.noValue || !command.definition.includes('[')
      || (command.definition.includes(':string') && /\s/.test(value)))))
      return '用法：' + (command.usage || displayDefinition(command));
    try { return await command.handler({ session }, value); }
    catch (err) { return textMessage(safeReason(err.message)); }
  }
  async dispatch(session, next, shortcut) {
    const segments = this.readCommand(session.elements);
    if (segments.some(segment => segment.type === 'image')) return next();
    const text = shortcut ?? (session.stripped?.content ?? submissionText(segments)).trim();
    if (!/^\/[a-z][a-z0-9._-]*(?=\s|$)/i.test(text)) return next();
    return this.execute(session, text);
  }
}
module.exports = { CommandRegistry };
