'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { GroupFriend } = require('../../src/app/group-friend.cjs');
const { GroupMemory, groupKey } = require('../../src/core/group-memory.cjs');
const { normalizeConfig } = require('../../src/core/config.cjs');
const { createQQPlatform } = require('../../src/adapters/platforms/qq.cjs');
const { Platforms } = require('../../src/core/platforms.cjs');

const session = (id, text, fields = {}) => ({ platform: 'qq', selfId: 'bot', channelId: 'group', userId: 'alice',
  messageId: id, timestamp: Date.now(), isDirect: false, elements: [{ type: 'text', attrs: { content: text } }], ...fields });
function setup(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'group-policy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = normalizeConfig({ allowedUsers: ['alice'], groupFriendGroups: ['group'], ...options }, root);
  const memory = new GroupMemory(root, config), calls = [];
  const group = new GroupFriend(config, { memory, platforms: new Platforms([createQQPlatform(config)]), random: () => 0.01,
    logger: { warn() {} }, submit: async (...args) => { calls.push(args); return { accepted: true }; } });
  const handle = s => group.handle(s, () => 'personal command', () => 'personal message');
  return { group, memory, calls, handle };
}

test('collects non-mentions and shares speaker-tagged text between members', async t => {
  const f = setup(t, { groupFriendProbability: 0 });
  const first = session('1', '周日去爬山', { username: '小明' });
  await f.handle(first); assert.equal(f.calls.length, 0);
  await f.handle(session('2', '几点出发？', { userId: 'bob', username: '小红', stripped: { appel: true } }));
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0][2], /小明[\s\S]*周日去爬山[\s\S]*小红[\s\S]*几点出发/);
  assert.equal(f.memory.get(groupKey(first)).messages.length, 2);
});

test('random replies obey cooldown and hourly limits, mentions bypass both, busy messages remain remembered', async t => {
  const f = setup(t, { groupFriendHourlyLimit: 1 });
  const first = session('1', '随机接话');
  await f.handle(first); assert.equal(f.calls[0][1].trigger, 'random');
  await f.handle(session('2', '处理时的消息'));
  assert.equal(f.calls.length, 1);
  f.group.finished(f.calls[0][1]);
  await f.handle(session('3', '冷却期间')); assert.equal(f.calls.length, 1);
  await f.handle(session('4', '明确提问', { stripped: { appel: true } }));
  assert.equal(f.calls.length, 2); assert.equal(f.calls[1][1].trigger, 'mention');
  assert.match(f.calls[1][2], /处理时的消息[\s\S]*冷却期间/);
});

test('duplicate events, self messages, other bots and commands never randomly reply', async t => {
  const f = setup(t, { groupFriendProbability: 1, groupFriendCooldownMs: 0 });
  const first = session('1', 'hello'); await f.handle(first); f.group.finished(f.calls[0][1]);
  await f.handle(first);
  await f.handle(session('2', 'self', { userId: 'bot' }));
  await f.handle(session('3', 'other bot', { event: { _data: { t: 'GROUP_MESSAGE_CREATE', d: { author: { bot: true } } } } }));
  assert.equal(await f.handle(session('4', '/new')), undefined);
  assert.equal(await f.handle(session('5', '/new', { stripped: { appel: true } })), 'personal command');
  assert.equal(f.calls.length, 1);
});

test('admin commands require mention and trusted membership or explicit admin IDs', async t => {
  const f = setup(t, { groupFriendAdmins: ['configured-admin'], groupFriendProbability: 0 });
  const first = session('1', '留下的记忆'); await f.handle(first);
  assert.equal(await f.handle(session('2', '/groupfriend clear')), undefined);
  assert.match(await f.handle(session('3', '/groupfriend clear', { stripped: { appel: true } })), /只有群主/);
  const admin = { stripped: { appel: true }, event: { member: { roles: [{ id: 'admin' }] } } };
  assert.match(await f.handle(session('4', '/groupfriend clear', admin)), /已清空/);
  assert.equal(f.memory.get(groupKey(first)).messages.length, 0);
  assert.match(await f.handle(session('5', '/groupfriend off', admin)), /已关闭/);
  await f.handle(session('6', '关闭后不记录'));
  assert.equal(f.memory.get(groupKey(first)).messages.length, 0);
  assert.match(await f.handle(session('7', '/groupfriend on', { userId: 'configured-admin', stripped: { appel: true } })), /已开启/);
  assert.match(await f.handle(session('8', '/groupfriend provider deepseek', admin)), /deepseek/);
  assert.equal(f.memory.get(groupKey(first)).provider, 'deepseek');
});

test('failed submissions release the group, clear suppresses late replies, and successful parts are recorded once', async t => {
  const f = setup(t), s = session('1', 'hi');
  f.group.submit = async () => { throw Error('offline'); };
  await f.handle(s); assert.equal(f.group.active.size, 0);
  f.group.submit = async (...args) => { f.calls.push(args); return { accepted: true }; };
  await f.handle(session('2', 'question', { stripped: { appel: true } }));
  const request = f.calls[0][1], job = { id: 'task', groupFriend: request };
  f.group.delivered(job, { type: 'text', text: '已发送的回答' }, 0);
  f.group.delivered(job, { type: 'text', text: '已发送的回答' }, 0);
  assert.equal(f.memory.get(groupKey(s)).messages.filter(m => m.text === '已发送的回答').length, 1);
  f.memory.clear(groupKey(s));
  assert.equal(f.group.current(request), false);
  f.group.delivered(job, { type: 'text', text: '过期回答' }, 1);
  assert.deepEqual(f.memory.get(groupKey(s)).messages, []);
});

test('replaying management events after restart preserves newer messages, settings and active work', async t => {
  const f = setup(t, { groupFriendProbability: 0, groupFriendAdmins: ['alice'] });
  const admin = { stripped: { appel: true } };
  const events = ['clear', 'off', 'on', 'provider deepseek', 'provider gemini']
    .map((action, i) => session('cmd-' + i, '/groupfriend ' + action, admin));
  const key = groupKey(events[0]), cancelled = [];
  f.group.cancel = value => cancelled.push(value);
  for (const event of events) assert.ok(await f.handle(event));
  await f.handle(session('new', '新的群记忆'));
  assert.equal(cancelled.length, events.length);
  const epoch = f.memory.get(key).epoch;

  const memory = new GroupMemory(f.memory.root, f.group.config);
  const group = new GroupFriend(f.group.config, { memory, platforms: f.group.platforms,
    cancel: value => cancelled.push(value), logger: f.group.logger });
  for (const event of events.toReversed()) assert.equal(await group.handle(event), undefined);
  assert.equal(await group.handle(session('stale', '/groupfriend clear', { ...admin, timestamp: Date.now() - 300000 })), undefined);
  assert.equal(await group.handle(session('', '/groupfriend clear', admin)), undefined);
  assert.equal(cancelled.length, events.length);
  const state = memory.get(key);
  assert.equal(state.epoch, epoch);
  assert.equal(state.enabled, true);
  assert.equal(state.provider, 'gemini');
  assert.deepEqual(state.messages.map(message => message.text), ['新的群记忆']);
});

test('only allowlisted groups qualify, with account isolation and no private access expansion', t => {
  const f = setup(t), s = session('1', 'hello');
  assert.equal(f.group.accepts(s), true);
  for (const change of [{ isDirect: true }, { platform: 'other' }, { channelId: 'outside' }])
    assert.equal(f.group.accepts({ ...s, ...change }), false);
});
