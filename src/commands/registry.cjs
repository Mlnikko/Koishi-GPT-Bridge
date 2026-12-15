'use strict';
const { modeLabel } = require('../core/modes.cjs');
const { providerLabel } = require('../core/providers.cjs');
const { submissionText } = require('../core/message.cjs');
const { textMessage, safeReason } = require('../lib/feedback.cjs');
const { CommandPermissions, COMMAND_ROLES } = require('../core/command-permissions.cjs');
const { COMMAND_CATALOG, HELP_SECTIONS, ROOT_ORDER, DAILY_COMMANDS } = require('../core/command-catalog.cjs');

const commandToken = /^(\/[\p{L}\p{N}_][\p{L}\p{N}._-]*)(?=\s|$)/u;

function explicitCommand(raw, prefix) {
  const text = raw.trim();
  const normalized = prefix && text.startsWith(prefix) ? '/' + text.slice(prefix.length).trimStart() : text;
  return commandToken.test(normalized) ? normalized : undefined;
}

const rootOf = item => item.path.split(' ')[0];
const rootOrder = item => ROOT_ORDER.indexOf(rootOf(item));
const dailyRoutes = items => items.filter(item => DAILY_COMMANDS.includes(rootOf(item)));
const displayDefinition = item => {
  const definition = (item.helpDefinition || item.definition).replace(/:string|:text/g, '');
  return item.required ? definition.replace(/\[([^\]]+)\]/g, '$1') : definition;
};
const pathOrder = Object.values(COMMAND_CATALOG).flatMap(item => [item.path, ...(item.routes || []).map(route => route.path)]);
const escapePattern = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

class CommandRegistry {
  constructor({ readCommand, permissions = new CommandPermissions({}), routing }) {
    this.items = new Map();
    this.routes = [];
    this.readCommand = readCommand;
    this.permissions = permissions;
    this.routing = routing;
  }
  command(definition, description) {
    const argStart = definition.indexOf('[');
    const name = (argStart < 0 ? definition : definition.slice(0, argStart)).trim();
    const suffix = argStart < 0 ? '' : ' ' + definition.slice(argStart).trim();
    const argKind = !suffix ? 'none' : suffix.includes(':string') ? 'string' : 'text';
    if (!Object.hasOwn(COMMAND_ROLES, name)) throw Error('未声明命令权限：' + name);
    if (this.items.has(name)) throw Error('重复命令：' + name);
    return { action: handler => {
      const metadata = COMMAND_CATALOG[name];
      const item = { name, ...metadata, definition: metadata.path + suffix, argKind, description, handler };
      this.items.set(name, item);
      const routes = [item, ...(metadata.routes || []).map(route => ({ ...item, helpDefinition: undefined,
        ...route, definition: route.path + (route.noValue ? '' : suffix), argKind: route.noValue ? 'none' : argKind }))];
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
      const description = daily && item.name === '/skill' ? item.description.split('；')[0] : item.description;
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
    const text = this.helpText(session, chat, topic);
    return this.routing ? this.routing.help(text) : text;
  }
  helpText(session, chat, topic) {
    const key = topic?.trim().toLowerCase(), all = ['all', '全部'].includes(key);
    const section = HELP_SECTIONS.find(section => section.aliases.includes(key));
    if (key && !all && !section) throw Error('用法：/bridge.help [会话|任务|管理|all]');
    const items = this.visibleRoutes(session);
    const header = '当前后台：' + providerLabel(chat) + '。命令权限：' + this.permissions.label(session) + '。\n';
    if (section) {
      const selected = items.filter(item => item.section === section.id && item.name !== '/admin');
      return textMessage(header + section.label + '命令：\n'
        + (selected.map(item => displayDefinition(item) + '：' + item.description).join('\n') || '此处没有当前账号可用的操作。'));
    }
    if (all) return textMessage(header + HELP_SECTIONS.map(section => {
      const content = this.summaries(items.filter(item => item.section === section.id));
      return content ? section.label + '：\n' + content : '';
    }).filter(Boolean).join('\n') + '\n发送 /bridge.help 会话、/bridge.help 任务 查看详细用法。');
    const daily = dailyRoutes(items);
    return textMessage(header + '直接发文字、图片或引用即可对话；群内命令需 @ 机器人。\n'
      + this.summaries(daily, true)
      + '\n详细用法：/bridge.help 会话、/bridge.help 任务；/bridge.help all 查看全部。'
      + (this.permissions.canManage(session) ? '\n管理设置：/admin。' : ''));
  }
  unknownCommand(token) {
    return '没有这个命令：' + token + '。/' + (this.routing?.namespace || 'bridge') + '.help 查看常用命令。';
  }
  async execute(session, text) {
    const trimmed = String(text || '').trim();
    const match = commandToken.exec(trimmed);
    if (!match) return;
    const command = this.routes.find(route => route.pattern.test(trimmed) && (!route.accepts || route.accepts(session)));
    if (!command) return this.unknownCommand(match[1]);
    const value = command.pattern.exec(trimmed)[1]?.trim();
    const denied = this.permissions.denial(session, command.name, value, command.role);
    if (denied) return denied;
    if ((command.required && !value) || (value && (command.noValue || command.argKind === 'none'
      || (command.argKind === 'string' && /\s/.test(value)))))
      return '用法：' + (command.usage || displayDefinition(command));
    try { return await command.handler({ session }, value); }
    catch (err) { return textMessage(safeReason(err.message)); }
  }
  async dispatch(session, next, { fallback = '', allowExecution = true } = {}) {
    const segments = this.readCommand(session.elements);
    const prefix = session.stripped?.prefix;
    const plain = submissionText(segments);
    const raw = session.stripped?.content ?? plain;
    const command = explicitCommand(raw || fallback, prefix);
    if (segments.some(segment => segment.type === 'image')) {
      // Image elements can precede the caption or directly follow the command
      // without whitespace. Never execute or forward an ambiguous command.
      if (command || explicitCommand(plain, prefix)
        || this.routing?.prefixes(session).some(value => value && explicitCommand(plain, value))) {
        return '指令与图片请分开发送。本次未提交网页。';
      }
      return next();
    }
    if (!command) return next();
    const resolved = this.routing ? this.routing.normalize(command) : command;
    if (!resolved) return;
    if (allowExecution) return this.execute(session, resolved);
    // The catch-all middleware must never run a command Koishi did not authorize.
    if (this.routes.some(route => route.pattern.test(resolved))) {
      return '指令未执行，请检查 Koishi 指令前缀和权限。本次未提交网页。';
    }
    return this.unknownCommand(commandToken.exec(resolved)[1]);
  }
}
module.exports = { CommandRegistry };
