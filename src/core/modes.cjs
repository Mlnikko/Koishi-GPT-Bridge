'use strict';

// Product modes share the web bridge, but never a webpage conversation or a selected skill.
const MODES = Object.freeze({
  chat: Object.freeze({ id: 'chat', label: '聊天', provider: 'chatgpt' }),
  work: Object.freeze({ id: 'work', label: '工作', provider: 'chatgpt' }),
});
const aliases = new Map([
  ['chat', 'chat'], ['聊天', 'chat'], ['work', 'work'], ['工作', 'work'],
]);

function normalizeMode(value) {
  const key = String(value || '').trim().toLowerCase();
  const mode = aliases.get(key);
  if (!mode) throw Error('用法：/mode 聊天 或 /mode 工作');
  return mode;
}

function modeOf(record) {
  if (record?.mode !== undefined) {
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
