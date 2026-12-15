'use strict';

const MODES = Object.freeze({
  chat: Object.freeze({ id: 'chat', label: '聊天', provider: 'chatgpt' }),
});
// Historical job metadata and generation receipts must remain readable. New
// conversation and task entry points only accept modes registered in MODES.
const legacyWork = Object.freeze({ id: 'work', label: '旧工作', provider: 'chatgpt' });

function normalizeMode(value) {
  const key = String(value || '').trim().toLowerCase();
  if (key === 'chat' || key === '聊天') return 'chat';
  throw Error('不支持该会话模式，请在当前 ChatGPT 话题直接使用 /skill');
}

function modeOf(record) {
  const mode = record?.mode;
  if (mode === undefined) return 'chat';
  if (mode !== 'work' && !Object.hasOwn(MODES, mode)) throw Error('未知的会话模式，请检查保存的数据');
  return mode;
}
const EMPTY = Object.freeze({});
function contextOf(record, mode = modeOf(record)) { return record?.contexts?.[mode] || EMPTY; }
const definitionOf = record => modeOf(record) === 'work' ? legacyWork : MODES.chat;
const modeLabel = record => definitionOf(record).label;

module.exports = { MODES, normalizeMode, modeOf, contextOf, definitionOf, modeLabel };
