'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const { writeJson } = require('../lib/state.cjs');
const { providerOf, mutableProviderContext, providerThreadOf } = require('./providers.cjs');
const { skillName } = require('./skills.cjs');
const { MODES, normalizeMode, modeOf } = require('./modes.cjs');
const {
  WEB_PROVIDERS,
  webProvider,
  normalizeWebProvider,
  providersSupportingWebModelCommand,
  normalizeReasoning,
  normalizeWebModel,
} = require('./web-providers.cjs');

const DEFAULT_NAME = '默认会话';
const FORMAT_VERSION = 2;

function validateConversation(source, { clone = true } = {}) {
  if (!source || typeof source !== 'object' || Array.isArray(source)
    || !source.contexts || typeof source.contexts !== 'object' || Array.isArray(source.contexts))
    throw Error('会话上下文格式无效');
  if (source.mode !== undefined && !Object.hasOwn(MODES, source.mode)) {
    throw Error(`conversations.json 中存在未知的会话模式「${String(source.mode)}」（0.8.0 起仅支持 chat / work，请移除旧版 local 条目或重建该文件）`);
  }
  const s = clone ? structuredClone(source) : source;
  s.mode = modeOf(source);
  for (const mode of Object.keys(MODES)) {
    if (s.contexts[mode] != null && (typeof s.contexts[mode] !== 'object' || Array.isArray(s.contexts[mode])))
      throw Error('会话上下文格式无效');
    s.contexts[mode] ||= {};
  }
  return s;
}
function inheritedSettings(source) {
  const contexts = {};
  const flatThreadKeys = Object.values(WEB_PROVIDERS)
    .filter(site => site.storage.flatContext)
    .map(site => site.storage.threadKey);
  for (const mode of Object.keys(MODES)) {
    const context = structuredClone(source?.contexts?.[mode] || {});
    for (const key of flatThreadKeys) delete context[key];
    for (const [id, settings] of Object.entries(context.providers || {})) {
      const threadKey = Object.hasOwn(WEB_PROVIDERS, id) ? WEB_PROVIDERS[id].storage.threadKey : 'threadId';
      delete settings[threadKey];
    }
    contexts[mode] = context;
  }
  return { mode: source ? modeOf(source) : 'chat', contexts };
}

class Conversations {
  constructor(file, { defaultWebProvider = 'chatgpt' } = {}) {
    this.defaultWebProvider = normalizeWebProvider(defaultWebProvider);
    this.file = file;
    const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
    const data = original === undefined ? { version: FORMAT_VERSION, items: [], current: {} } : JSON.parse(original);
    if (!data || typeof data !== 'object') throw Error('会话数据格式无效');
    if (data.version !== FORMAT_VERSION) {
      throw Error(data.version > FORMAT_VERSION ? '会话数据来自更新版本，未修改原文件' : '会话数据版本不受支持，请检查数据文件');
    }
    if (!Array.isArray(data.items) || !data.current || typeof data.current !== 'object' || Array.isArray(data.current)) throw Error('会话数据格式无效');
    this.data = { ...data, version: FORMAT_VERSION, items: data.items.map(item => validateConversation(item, { clone: false })) };
    this.index();
  }
  key(owner, chat) { return JSON.stringify([owner, chat]); }
  index() {
    this.openByScope = new Map();
    this.usedIds = new Set();
    for (const item of this.data.items) {
      if (item.id) this.usedIds.add(item.id);
      if (item.closed) continue;
      const key = this.key(item.owner, item.chat);
      if (!this.openByScope.has(key)) this.openByScope.set(key, new Map());
      this.openByScope.get(key).set(item.id, item);
    }
  }
  updateIndex(item) {
    const key = this.key(item.owner, item.chat);
    let scope = this.openByScope.get(key);
    if (item.closed) {
      if (!scope) return;
      scope.delete(item.id);
      if (!scope.size) this.openByScope.delete(key);
      return;
    }
    if (!scope) {
      scope = new Map();
      this.openByScope.set(key, scope);
    }
    scope.set(item.id, item);
  }
  save(data = this.data) {
    writeJson(this.file, data);
  }
  commit(item, mutate) {
    const next = { ...this.data, items: this.data.items.slice(), current: { ...this.data.current } };
    const draft = structuredClone(item);
    mutate(draft, next.current);
    const prior = this.data.items.indexOf(item);
    const index = prior < 0 ? next.items.length : prior;
    next.items[index] = draft;
    this.save(next);
    for (const key of Object.keys(item)) if (!(key in draft)) delete item[key];
    next.items[index] = Object.assign(item, draft);
    this.data = next;
    if (item.id) this.usedIds.add(item.id);
    this.updateIndex(item);
    return item;
  }
  list(owner, chat) { return Array.from(this.openByScope.get(this.key(owner, chat))?.values() || []); }
  get(id, owner, chat) { return this.openByScope.get(this.key(owner, chat))?.get(id); }
  requireOpen(id, owner, chat) {
    const item = this.get(id, owner, chat);
    if (!item) throw Error('未找到你的会话');
    return item;
  }
  current(owner, chat) { return this.get(this.data.current[this.key(owner, chat)], owner, chat); }
  preview(owner, chat) { return this.current(owner, chat) || { contexts: { chat: { provider: this.defaultWebProvider } } }; }
  name(name) {
    name = name?.trim() || DEFAULT_NAME;
    if (name.length > 40) throw Error('会话名称最多 40 字');
    return name;
  }
  ensure(owner, chat, name) {
    return this.current(owner, chat) || this.create(owner, chat, name);
  }
  create(owner, chat, name, options = {}) {
    if (this.list(owner, chat).length >= 20) throw Error('最多保留 20 个打开的会话，请先用「/chat close 编号」关闭不需要的会话');
    const settings = options.from ? inheritedSettings(options.from) : {
      mode: options.mode ? normalizeMode(options.mode) : modeOf(options), contexts: {},
    };
    const contexts = settings.contexts;
    for (const mode of Object.keys(MODES)) contexts[mode] ||= {};
    if (!options.from && this.defaultWebProvider !== 'chatgpt') contexts.chat.provider = this.defaultWebProvider;
    if (options.skill !== undefined) contexts.work.skill = skillName(options.skill);
    let id;
    do { id = crypto.randomUUID().slice(0, 8); } while (this.usedIds.has(id));
    const s = { id, owner, chat, name: this.name(name),
      createdAt: Date.now(), mode: settings.mode, contexts };
    return this.commit(s, (_item, current) => { current[this.key(owner, chat)] = id; });
  }
  select(id, owner, chat) {
    return this.commit(this.requireOpen(id, owner, chat), (_item, current) => { current[this.key(owner, chat)] = id; });
  }
  rename(id, owner, chat, name) {
    const item = this.requireOpen(id, owner, chat);
    if (!name?.trim()) throw Error('请输入新名称');
    name = this.name(name);
    return this.commit(item, draft => { draft.name = name; });
  }
  setMode(s, mode) {
    mode = normalizeMode(mode);
    const open = this.get(s.id, s.owner, s.chat);
    if (!open) throw Error('会话已关闭或不存在');
    return this.commit(open, item => { item.mode = mode; });
  }
  updateContext(id, owner, chat, mode, update) {
    return this.commit(this.requireOpen(id, owner, chat), item => update(item.contexts[mode], item));
  }
  setReasoning(id, owner, chat, value, { normalized = false } = {}) {
    const s = this.get(id, owner, chat); if (!s) throw Error('未找到你的会话');
    const provider = providerOf(s), mode = modeOf(s);
    const level = normalized ? (value ?? 'default') : normalizeReasoning(value, mode, provider);
    return this.updateContext(id, owner, chat, mode, context => {
      const target = mutableProviderContext(context, provider);
      if (level === 'default') delete target.reasoningEffort;
      else target.reasoningEffort = level;
    });
  }
  setWebModel(id, owner, chat, value, { normalized = false } = {}) {
    const s = this.get(id, owner, chat); if (!s) throw Error('未找到你的会话');
    const provider = providerOf(s), site = webProvider(provider);
    if (site.webModel.kind === 'unsupported' || modeOf(s) !== 'chat') {
      const labels = providersSupportingWebModelCommand().map(item => item.label).join(' 和 ');
      throw Error(`网页模型选择适用于 ${labels} 聊天模式`);
    }
    const model = normalized ? value : normalizeWebModel(value, provider);
    if (site.webModel.kind === 'reasoning-alias') return this.setReasoning(id, owner, chat, model || 'default', { normalized: true });
    return this.updateContext(id, owner, chat, 'chat', context => {
      const settings = mutableProviderContext(context, provider);
      if (model === undefined) delete settings.webModel; else settings.webModel = model;
    });
  }
  setSkill(id, owner, chat, value) {
    const s = this.get(id, owner, chat); if (!s) throw Error('未找到你的会话');
    if (value !== undefined) value = skillName(value);
    return this.updateContext(id, owner, chat, 'work', (context, item) => {
      if (value === undefined) delete context.skill;
      else { context.skill = value; item.mode = 'work'; }
    });
  }
  close(id, owner, chat) {
    const key = this.key(owner, chat);
    return this.commit(this.requireOpen(id, owner, chat), (item, current) => {
      item.closed = true;
      if (current[key] === id) delete current[key];
    });
  }
  setProvider(s, value) {
    const id = normalizeWebProvider(value);
    return this.updateContext(s.id, s.owner, s.chat, 'chat', (context, item) => {
      context.provider = id; item.mode = 'chat';
    });
  }
  bindProvider(s, id, threadId, mode = modeOf(s)) {
    const definition = webProvider(id);
    if (!definition.modes.includes(mode) || !definition.validThread(threadId)) throw Error('无效的 ' + definition.label + ' 会话编号');
    const { threadKey, exclusiveAcrossModes } = definition.storage;
    if (exclusiveAcrossModes) {
      for (const otherMode of definition.modes) {
        if (otherMode !== mode && providerThreadOf(s, otherMode, id) === threadId) {
          throw Error('聊天与工作不能绑定同一个网页会话');
        }
      }
    }
    const current = providerThreadOf(s, mode, id);
    if (current && current !== threadId) throw Error(definition.label + ' 会话编号发生变化');
    if (current === threadId) return s;
    return this.updateContext(s.id, s.owner, s.chat, mode, context => {
      mutableProviderContext(context, id)[threadKey] = threadId;
    });
  }
  unbindProvider(s, id, mode = modeOf(s)) {
    const definition = webProvider(id);
    const { threadKey } = definition.storage;
    if (!providerThreadOf(s, mode, id)) return s;
    return this.updateContext(s.id, s.owner, s.chat, mode, context => {
      delete mutableProviderContext(context, id)[threadKey];
    });
  }
}
module.exports = { Conversations, DEFAULT_NAME, FORMAT_VERSION, validateConversation, inheritedSettings };
