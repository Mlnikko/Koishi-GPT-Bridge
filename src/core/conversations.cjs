'use strict';
const fs = require('node:fs');
const crypto = require('node:crypto');
const { writeJson, writeAtomic } = require('../lib/state.cjs');
const { normalizeReasoning } = require('./reasoning.cjs');
const { providerOf } = require('./providers.cjs');
const { normalizeWebModel } = require('./web-model.cjs');
const { presetName } = require('./presets.cjs');
const { promptName } = require('./image-prompts.cjs');
const { skillName } = require('./skills.cjs');
const { normalizeMode, modeOf, contextOf } = require('./modes.cjs');

const { webProvider, normalizeWebProvider } = require('./web-providers.cjs');

const DEFAULT_NAME = '默认会话';
const FORMAT_VERSION = 2;

function migrateConversation(source) {
  if (!source || typeof source !== 'object' || Array.isArray(source)
    || (source.contexts != null && (typeof source.contexts !== 'object' || Array.isArray(source.contexts))))
    throw Error('会话上下文格式无效');
  const s = structuredClone(source);
  s.mode = modeOf(source);
  s.contexts = structuredClone(source.contexts || {});
  for (const mode of ['chat', 'work', 'local']) {
    if (s.contexts[mode] != null && (typeof s.contexts[mode] !== 'object' || Array.isArray(s.contexts[mode])))
      throw Error('会话上下文格式无效');
    s.contexts[mode] ||= {};
  }
  if (!source.contexts) {
    if (source.webThreadId) s.contexts[source.skill ? 'work' : 'chat'].webThreadId = source.webThreadId;
    if (source.reasoningEffort) {
      s.contexts.chat.reasoningEffort = source.reasoningEffort;
      s.contexts.work.reasoningEffort = source.reasoningEffort;
    }
    if (source.skill) {
      s.contexts.work.skill = source.skill;
      s.contexts.local.skill = source.skill;
    }
    if (source.lmStudioModel) s.contexts.local.model = source.lmStudioModel;
    if (source.lmStudioPreset) s.contexts.local.preset = source.lmStudioPreset;
  }
  for (const key of ['backend', 'webThreadId', 'reasoningEffort', 'skill', 'lmStudioModel', 'lmStudioPreset']) delete s[key];
  return s;
}
function inheritedSettings(source) {
  const contexts = structuredClone(source?.contexts || {});
  for (const context of Object.values(contexts)) {
    delete context.webThreadId;
    for (const settings of Object.values(context.providers || {})) delete settings.threadId;
  }
  return { mode: source ? modeOf(source) : 'chat', contexts, imagePrompt: source?.imagePrompt };
}

// Within a scope the former index exposed the last open topic for each ID.
// Keep that ID (and its task/local-history references) on the same topic.
function restoreHiddenTopics(items) {
  const visible = new Map(), reserved = new Set(items.map(item => item.id));
  if (reserved.size === items.length) return false;
  for (const item of items) {
    const key = JSON.stringify([item.owner, item.chat, item.id]);
    if (!item.closed || !visible.has(key)) visible.set(key, item);
  }
  let repaired = false;
  items.forEach((item, index) => {
    const key = JSON.stringify([item.owner, item.chat, item.id]);
    if (visible.get(key) === item) return;
    let attempt = 0;
    do {
      item.id = crypto.createHash('sha256').update(JSON.stringify([key, index, attempt++])).digest('hex').slice(0, 8);
    } while (reserved.has(item.id));
    reserved.add(item.id);
    repaired = true;
  });
  return repaired;
}

class Conversations {
  constructor(file, { defaultWebProvider = 'chatgpt' } = {}) {
    this.defaultWebProvider = normalizeWebProvider(defaultWebProvider);
    this.file = file;
    const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : undefined;
    const data = original === undefined ? { items: [], current: {} } : JSON.parse(original);
    if (!data || typeof data !== 'object') throw Error('会话数据格式无效');
    if (data.version != null && data.version > FORMAT_VERSION) throw Error('会话数据来自更新版本，未修改原文件');
    if (!Array.isArray(data.items) || !data.current || typeof data.current !== 'object' || Array.isArray(data.current)) throw Error('会话数据格式无效');
    // Migrate in memory; only a successful atomic mutation writes the new format.
    this.data = { ...data, version: FORMAT_VERSION, items: data.items.map(migrateConversation) };
    const repaired = restoreHiddenTopics(this.data.items);
    if (original !== undefined && (repaired || data.version == null || data.version < FORMAT_VERSION)) {
      this.legacySource = original;
      const sourceVersion = data.version === FORMAT_VERSION ? FORMAT_VERSION : 1;
      const digest = crypto.createHash('sha256').update(original).digest('hex').slice(0, 12);
      this.backupFile = file + '.v' + sourceVersion + '-' + digest + '.bak';
    }
    this.index();
  }
  key(owner, chat) { return JSON.stringify([owner, chat]); }
  // Index only open conversations. Historical/closed topics stay on disk and
  // in the snapshot without increasing the cost of reading the current topic.
  index() {
    this.openByScope = new Map();
    for (const item of this.data.items) {
      if (item.closed) continue;
      const key = this.key(item.owner, item.chat);
      if (!this.openByScope.has(key)) this.openByScope.set(key, new Map());
      this.openByScope.get(key).set(item.id, item);
    }
  }
  save(data = this.data) {
    if (this.legacySource !== undefined) {
      if (!fs.existsSync(this.backupFile)) writeAtomic(this.backupFile, this.legacySource);
      if (fs.readFileSync(this.backupFile, 'utf8') !== this.legacySource) throw Error('旧会话备份校验失败，未迁移原文件');
    }
    writeJson(this.file, data);
    this.legacySource = undefined;
  }
  commit(item, mutate) {
    // Mutations affect one scoped topic and its selection. Stage only those
    // values, then update live references once the complete snapshot is durable.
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
    this.index();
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
  name(name) {
    name = name?.trim() || DEFAULT_NAME;
    if (name.length > 40) throw Error('会话名称最多 40 字');
    return name;
  }
  ensure(owner, chat, name) { return this.current(owner, chat) || this.create(owner, chat, name); }
  create(owner, chat, name, options = {}) {
    if (this.list(owner, chat).length >= 20) throw Error('最多保留 20 个打开的会话，请先用「/chat close 编号」关闭不需要的会话');
    const settings = options.from ? inheritedSettings(options.from) : {
      mode: options.mode ? normalizeMode(options.mode) : modeOf(options), contexts: {}, imagePrompt: options.imagePrompt,
    };
    const contexts = settings.contexts;
    for (const mode of ['chat', 'work', 'local']) contexts[mode] ||= {};
    if (!options.from && this.defaultWebProvider !== 'chatgpt') contexts.chat.provider = this.defaultWebProvider;
    if (options.model) contexts.local.model = options.model;
    if (options.preset !== undefined) contexts.local.preset = presetName(options.preset);
    if (options.skill !== undefined) contexts[settings.mode === 'local' ? 'local' : 'work'].skill = skillName(options.skill);
    const imagePrompt = settings.imagePrompt === undefined ? undefined : promptName(settings.imagePrompt);
    let id;
    do { id = crypto.randomUUID().slice(0, 8); } while (this.data.items.some(item => item.id === id));
    const s = { id, owner, chat, name: this.name(name),
      createdAt: Date.now(), mode: settings.mode, contexts, ...(imagePrompt ? { imagePrompt } : {}) };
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
  setMode(s, mode, model) {
    mode = normalizeMode(mode);
    if (mode === 'local' && !(model || contextOf(s, 'local').model)) throw Error('请选择本地聊天模型');
    const open = this.get(s.id, s.owner, s.chat);
    if (!open) throw Error('会话已关闭或不存在');
    return this.commit(open, item => {
      item.mode = mode;
      if (mode === 'local' && model) item.contexts.local.model = model;
    });
  }
  updateContext(id, owner, chat, mode, update) {
    return this.commit(this.requireOpen(id, owner, chat), item => update(item.contexts[mode], item));
  }
  setReasoning(id, owner, chat, value) {
    const s = this.get(id, owner, chat); if (!s) throw Error('未找到你的会话');
    if (modeOf(s) === 'local') throw Error('本地模型使用自己的推理设置');
    const provider = providerOf(s);
    const level = normalizeReasoning(value, modeOf(s), provider);
    return this.updateContext(id, owner, chat, modeOf(s), context => {
      if (provider !== 'chatgpt') { context.providers ||= {}; context = context.providers[provider] ||= {}; }
      if (level === 'default') delete context.reasoningEffort;
      else context.reasoningEffort = level;
    });
  }
  setWebModel(id, owner, chat, value) {
    const s = this.get(id, owner, chat); if (!s) throw Error('未找到你的会话');
    const provider = providerOf(s), model = normalizeWebModel(value, provider);
    if (!['gemini', 'deepseek'].includes(provider) || modeOf(s) !== 'chat') throw Error('网页模型选择适用于 Gemini 和 DeepSeek 聊天模式');
    if (provider === 'deepseek') return this.setReasoning(id, owner, chat, model || 'default');
    return this.updateContext(id, owner, chat, 'chat', context => {
      context.providers ||= {}; const settings = context.providers[provider] ||= {};
      if (model === undefined) delete settings.webModel; else settings.webModel = model;
    });
  }
  setPreset(id, owner, chat, value) {
    if (value !== undefined) value = presetName(value);
    return this.updateContext(id, owner, chat, 'local', context => {
      if (value === undefined) delete context.preset; else context.preset = value;
    });
  }
  setImagePrompt(id, owner, chat, value) {
    const s = this.requireOpen(id, owner, chat);
    if (value !== undefined) value = promptName(value);
    return this.commit(s, item => {
      if (value === undefined) delete item.imagePrompt; else item.imagePrompt = value;
    });
  }
  setSkill(id, owner, chat, value) {
    const s = this.get(id, owner, chat); if (!s) throw Error('未找到你的会话');
    if (value !== undefined) value = skillName(value);
    const mode = modeOf(s) === 'local' ? 'local' : 'work';
    return this.updateContext(id, owner, chat, mode, (context, item) => {
      if (value === undefined) delete context.skill;
      else { context.skill = value; item.mode = mode; }
    });
  }
  close(id, owner, chat) {
    const key = this.key(owner, chat);
    return this.commit(this.requireOpen(id, owner, chat), (item, current) => {
      item.closed = true;
      if (current[key] === id) delete current[key];
    });
  }
  bindWeb(s, threadId, mode = modeOf(s)) {
    if (!['chat', 'work'].includes(mode) || !webProvider('chatgpt').validThread(threadId)) throw Error('无效的 ChatGPT 会话编号');
    const current = contextOf(s, mode).webThreadId;
    if (contextOf(s, mode === 'chat' ? 'work' : 'chat').webThreadId === threadId) throw Error('聊天与工作不能绑定同一个网页会话');
    if (current && current !== threadId) throw Error('ChatGPT 会话编号发生变化');
    if (current === threadId) return s;
    return this.updateContext(s.id, s.owner, s.chat, mode, context => { context.webThreadId = threadId; });
  }
  unbindWeb(s, mode = modeOf(s)) {
    if (!contextOf(s, mode).webThreadId) return s;
    return this.updateContext(s.id, s.owner, s.chat, mode, context => { delete context.webThreadId; });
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
    if (id === 'chatgpt') return this.bindWeb(s, threadId, mode);
    const context = contextOf(s, mode).providers?.[id];
    if (context?.threadId && context.threadId !== threadId) throw Error(definition.label + ' 会话编号发生变化');
    if (context?.threadId === threadId) return s;
    return this.updateContext(s.id, s.owner, s.chat, mode, target => {
      target.providers ||= {}; target.providers[id] ||= {}; target.providers[id].threadId = threadId;
    });
  }
  unbindProvider(s, id, mode = modeOf(s)) {
    webProvider(id);
    if (id === 'chatgpt') return this.unbindWeb(s, mode);
    if (!contextOf(s, mode).providers?.[id]?.threadId) return s;
    return this.updateContext(s.id, s.owner, s.chat, mode, context => { delete context.providers[id].threadId; });
  }
}
module.exports = { Conversations, DEFAULT_NAME, FORMAT_VERSION, migrateConversation, inheritedSettings };
