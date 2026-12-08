'use strict';

// Product modes share the web bridge, but never a webpage conversation or a selected skill.
const MODES = Object.freeze({
  chat: Object.freeze({ id: 'chat', label: '聊天', backend: 'web', provider: 'chatgpt', webMode: 'chat', skills: false }),
  work: Object.freeze({ id: 'work', label: '工作', backend: 'web', provider: 'chatgpt', webMode: 'work', skills: 'native' }),
});
const aliases = new Map([
  ['chat', 'chat'], ['聊天', 'chat'], ['work', 'work'], ['工作', 'work'],
]);
const legacyLocalAliases = new Set(['local', '本地', '本地模型', 'lmstudio']);

function normalizeMode(value) {
  const key = String(value || '').trim().toLowerCase();
  if (legacyLocalAliases.has(key)) {
    throw Error('本地模型已拆分为独立插件 koishi-plugin-lmstudio，请使用 /lm 对话；网页模式请使用 /mode 聊天 或 /mode 工作。');
  }
  const mode = aliases.get(key);
  if (!mode) throw Error('用法：/mode 聊天 或 /mode 工作');
  return mode;
}

function modeOf(record) {
  if (record?.mode !== undefined) {
    // Archived local jobs still use the shared status and replay code.
    if (record.mode === 'local') return 'chat';
    if (!Object.hasOwn(MODES, record.mode)) throw Error('未知的会话模式，请检查保存的数据');
    return record.mode;
  }
  return record?.skill ? 'work' : 'chat';
}
const EMPTY = Object.freeze({});
function contextOf(record, mode = modeOf(record)) { return record?.contexts?.[mode] || EMPTY; }
const definitionOf = record => MODES[modeOf(record)];
const modeLabel = record => definitionOf(record).label;

module.exports = { MODES, normalizeMode, modeOf, contextOf, definitionOf, modeLabel };
