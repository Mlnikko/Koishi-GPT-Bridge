'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const { writeJson } = require('../lib/state.cjs');
const { providerOf, mutableProviderContext, providerThreadOf } = require('./providers.cjs');
const { skillName } = require('./skills.cjs');
const { normalizeMode, modeOf } = require('./modes.cjs');
const {
  WEB_PROVIDERS,
  webProvider,
  normalizeWebProvider,
  providersSupportingWebModelCommand,
  normalizeReasoning,
  normalizeWebModel,
} = require('./web-providers.cjs');

const DEFAULT_NAME = '默认会话';
const FORMAT_VERSION = 3;

function validateConversation(source, { clone = true, version = FORMAT_VERSION } = {}) {
  if (!source || typeof source !== 'object' || Array.isArray(source)
    || !source.contexts || typeof source.contexts !== 'object' || Array.isArray(source.contexts))
    throw Error('会话上下文格式无效');
  const mode = source.mode === undefined ? (version === 2 && source.skill ? 'work' : 'chat') : source.mode;
  if (mode !== 'chat' && !(version === 2 && mode === 'work'))
    throw Error(`conversations.json 中存在未知的会话模式「${String(mode)}」，请检查数据文件`);
  if (version === FORMAT_VERSION && Object.hasOwn(source.contexts, 'work')) throw Error('会话上下文格式无效');
  const s = clone ? structuredClone(source) : source;
  s.mode = mode;
  for (const key of version === 2 ? ['chat', 'work'] : ['chat']) {
    if (s.contexts[key] != null && (typeof s.contexts[key] !== 'object' || Array.isArray(s.contexts[key])))
      throw Error('会话上下文格式无效');
    s.contexts[key] ??= {};
  }
  return s;
}

// v2 stored two independent histories under one topic. Keep the selected
// history on its original ID and expose a populated sibling as another topic.
// Do not write on startup. Stable sibling IDs survive a reload before the next
// successful save, including collisions with other owners' and closed IDs.
function splitLegacyTopics(items) {
  const used = new Set(items.map(item => item.id));
  return items.flatMap(item => {
    const { chat, work, ...extra } = item.contexts;
    const activeWork = item.mode === 'work';
    const sibling = activeWork ? chat : work;
    const hasSibling = Object.keys(sibling).length > 0;
    // Work followed the webpage when unset. An absent ChatGPT setting now
    // means Instant. Keep explicit values (including unmapped tiers) intact.
    work.reasoningEffort ??= 'default';
    const active = { ...item, mode: 'chat', contexts: { ...extra, chat: activeWork ? work : chat } };
    if (!hasSibling) return [active];
    let id, attempt = 0;
    do {
      const key = JSON.stringify([item.owner, item.chat, item.id, item.mode, attempt++]);
      id = crypto.createHash('sha256').update(key).digest('hex').slice(0, 8);
    } while (used.has(id));
    used.add(id);
    const suffix = activeWork ? '（旧聊天）' : '（旧工作）';
    const name = (item.name || DEFAULT_NAME).slice(0, 40 - suffix.length).replace(/[\uD800-\uDBFF]$/, '') + suffix;
    const legacyTopic = { id: item.id, mode: activeWork ? 'chat' : 'work' };
    return [active, { ...item, id, name, legacyTopic, mode: 'chat', contexts: { chat: sibling } }];
  });
}

function inheritedSettings(source) {
  const chat = structuredClone(source?.contexts?.chat || {});
  for (const site of Object.values(WEB_PROVIDERS)) {
    if (site.storage.flatContext) delete chat[site.storage.threadKey];
  }
  for (const [id, settings] of Object.entries(chat.providers || {})) {
    const threadKey = Object.hasOwn(WEB_PROVIDERS, id) ? WEB_PROVIDERS[id].storage.threadKey : 'threadId';
    delete settings[threadKey];
  }
  return { mode: 'chat', contexts: { chat } };
}

function requireSkillProvider(record) {
  if (providerOf(record) !== 'chatgpt') throw Error('原生技能仅适用于 ChatGPT，请先切换后台');
}

class Conversations {
  constructor(file, { defaultWebProvider = 'chatgpt' } = {}) {
    this.defaultWebProvider = normalizeWebProvider(defaultWebProvider);
    this.file = file;
    const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
    const data = original === undefined ? { version: FORMAT_VERSION, items: [], current: {} } : JSON.parse(original);
    if (!data || typeof data !== 'object') throw Error('会话数据格式无效');
    if (data.version !== FORMAT_VERSION && data.version !== 2) {
      throw Error(data.version > FORMAT_VERSION ? '会话数据来自更新版本，未修改原文件' : '会话数据版本不受支持，请检查数据文件');
    }
    if (!Array.isArray(data.items) || !data.current || typeof data.current !== 'object' || Array.isArray(data.current)) throw Error('会话数据格式无效');
    const items = data.items.map(item => validateConversation(item, { clone: false, version: data.version }));
    this.data = { ...data, version: FORMAT_VERSION, items: data.version === 2 ? splitLegacyTopics(items) : items };
    this.index();
  }
  key(owner, chat) { return JSON.stringify([owner, chat]); }
  index() {
    this.openByScope = new Map();
    this.legacyTopics = new Map();
    this.usedIds = new Set();
    for (const item of this.data.items) {
      if (item.id) this.usedIds.add(item.id);
      const legacy = item.legacyTopic;
      if (legacy?.id && (legacy.mode === 'chat' || legacy.mode === 'work')) {
        this.legacyTopics.set(JSON.stringify([item.owner, item.chat, legacy.id, legacy.mode]), item.id);
      }
      if (item.closed) continue;
      const key = this.key(item.owner, item.chat);
      if (!this.openByScope.has(key)) this.openByScope.set(key, new Map());
      this.openByScope.get(key).set(item.id, item);
    }
  }
  migrateJobTopic(job) {
    // New chat jobs can reuse the old Work ID. Only unversioned records
    // predate the split. Resolve them identically on summary and body reads.
    if (!job.sessionId || job.topicVersion != null || !this.legacyTopics.size) return;
    const id = this.legacyTopics.get(JSON.stringify([job.owner, job.conversation, job.sessionId, modeOf(job)]));
    if (id) { job.sessionId = id; job.topicVersion = FORMAT_VERSION; }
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
    if (options.mode !== undefined) normalizeMode(options.mode);
    const settings = inheritedSettings(options.from);
    const { contexts } = settings;
    if (!options.from && this.defaultWebProvider !== 'chatgpt') contexts.chat.provider = this.defaultWebProvider;
    if (options.skill !== undefined) {
      requireSkillProvider(settings);
      contexts.chat.skill = skillName(options.skill);
    }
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
  updateContext(id, owner, chat, mode, update) {
    if (mode !== 'chat') throw Error('不支持当前会话模式');
    return this.commit(this.requireOpen(id, owner, chat), item => update(item.contexts.chat, item));
  }
  setReasoning(id, owner, chat, value, { normalized = false } = {}) {
    const s = this.get(id, owner, chat); if (!s) throw Error('未找到你的会话');
    const provider = providerOf(s), mode = modeOf(s);
    const level = normalized ? (value ?? 'default') : normalizeReasoning(value, mode, provider);
    return this.updateContext(id, owner, chat, mode, context => {
      const target = mutableProviderContext(context, provider);
      // For ChatGPT chat an absent value means Instant. Persist an explicit
      // opt-out so it survives reloads and /chat new.
      if (provider === 'chatgpt') {
        target.reasoningEffort = level;
        if (level === 'instant') delete target.webModel;
      } else if (level === 'default') delete target.reasoningEffort;
      else target.reasoningEffort = level;
    });
  }
  setWebModel(id, owner, chat, value, { normalized = false } = {}) {
    const s = this.get(id, owner, chat); if (!s) throw Error('未找到你的会话');
    const provider = providerOf(s), site = webProvider(provider);
    if (site.webModel.kind === 'unsupported') {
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
    requireSkillProvider(s);
    if (value !== undefined) value = skillName(value);
    return this.updateContext(id, owner, chat, 'chat', context => {
      if (value === undefined) delete context.skill;
      else context.skill = value;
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
    return this.updateContext(s.id, s.owner, s.chat, 'chat', context => { context.provider = id; });
  }
  bindProvider(s, id, threadId, mode = modeOf(s)) {
    const definition = webProvider(id);
    if (!definition.modes.includes(mode) || !definition.validThread(threadId)) throw Error('无效的 ' + definition.label + ' 会话编号');
    const { threadKey } = definition.storage;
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
    if (mode !== 'chat') throw Error('不支持当前会话模式');
    if (!providerThreadOf(s, mode, id)) return s;
    return this.updateContext(s.id, s.owner, s.chat, mode, context => {
      delete mutableProviderContext(context, id)[threadKey];
    });
  }
}
module.exports = { Conversations, DEFAULT_NAME, FORMAT_VERSION, validateConversation, inheritedSettings };
