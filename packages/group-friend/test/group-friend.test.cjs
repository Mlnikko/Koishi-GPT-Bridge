'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { App, Bot, h } = require('koishi');
const { GroupFriend } = require('../group-friend.cjs');
const { GroupMemory, groupKey } = require('../memory.cjs');
const groupFriendPlugin = require('../index.cjs');

const makeConfig = (overrides = {}) => ({
  groups: ['group'],
  admins: [],
  provider: 'chatgpt',
  probability: 0.02,
  cooldownMs: 60000,
  hourlyLimit: 10,
  historyMessages: 100,
  historyHours: 24,
  contextChars: 10000,
  maxTextChars: 1500,
  replyTimeoutMs: 240000,
  ...overrides,
});

const session = (id, text, fields = {}) => ({ platform: 'qq', selfId: 'bot', channelId: 'group', userId: 'alice',
  messageId: id, timestamp: Date.now(), isDirect: false, elements: [{ type: 'text', attrs: { content: text } }], ...fields });

function setup(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'group-policy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = makeConfig(options);
  const memory = new GroupMemory(root, config), calls = [];
  const group = new GroupFriend(config, { memory, random: () => 0.01,
    logger: { warn() {} }, submit: async (...args) => { calls.push(args); return { accepted: true }; } });
  const handle = s => group.handle(s, () => 'passed-through');
  return { group, memory, calls, handle };
}

test('collects non-mentions, shares speaker-tagged text, and enforces cooldown/hourly limits', async t => {
  const f = setup(t, { probability: 0 });
  const first = session('1', '周日去爬山', { username: '小明' });
  await f.handle(first); assert.equal(f.calls.length, 0);
  await f.handle(session('2', '几点出发？', { userId: 'bob', username: '小红', stripped: { appel: true } }));
  assert.equal(f.calls.length, 1);
  assert.match(f.calls[0][2], /小明[\s\S]*周日去爬山[\s\S]*小红[\s\S]*几点出发/);
  assert.equal(f.memory.get(groupKey(first)).messages.length, 2);

  const f2 = setup(t, { hourlyLimit: 1 });
  await f2.handle(session('1', '随机接话'));
  assert.equal(f2.calls[0][1].trigger, 'random');
  await f2.handle(session('2', '处理时的消息'));
  assert.equal(f2.calls.length, 1);
  f2.group.finished(f2.calls[0][1]);
  await f2.handle(session('3', '冷却期间'));
  assert.equal(f2.calls.length, 1);
  await f2.handle(session('4', '明确提问', { stripped: { appel: true } }));
  assert.equal(f2.calls.length, 2);
  assert.equal(f2.calls[1][1].trigger, 'mention');
});

test('admin commands require mention and trusted membership, deduplicate across restart, and pass slash commands through', async t => {
  const f = setup(t, { admins: ['configured-admin'], probability: 0 });
  const first = session('1', '留下的记忆'); await f.handle(first);
  assert.equal(await f.handle(session('2', '/groupfriend clear')), 'passed-through');
  assert.match(await f.handle(session('3', '/groupfriend clear', { stripped: { appel: true } })), /只有群主/);
  const admin = { stripped: { appel: true }, event: { member: { roles: [{ id: 'admin' }] } } };
  assert.match(await f.handle(session('4', '/groupfriend clear', admin)), /已清空/);
  assert.equal(f.memory.get(groupKey(first)).messages.length, 0);
  assert.match(await f.handle(session('5', '/groupfriend off', admin)), /已关闭/);
  assert.equal(await f.handle(session('6', '关闭后不记录')), 'passed-through');
  assert.equal(f.memory.get(groupKey(first)).messages.length, 0);
  assert.match(await f.handle(session('7', '/groupfriend on', { userId: 'configured-admin', stripped: { appel: true } })), /已开启/);
  assert.match(await f.handle(session('8', '/groupfriend provider deepseek', admin)), /deepseek/);
  assert.equal(f.memory.get(groupKey(first)).provider, 'deepseek');
  assert.equal(await f.handle(session('9', '/danbooru miku', { stripped: { appel: true } })), 'passed-through');
});

test('standalone group-friend works with only ctx.lmstudio (without chatgpt-bridge) and also with ctx.chatgptBridge.web', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'group-friend-koishi-'));
  const app = new App({ prefix: ['/', ''] });
  app.baseDir = root;
  const observed = [], sent = [], lmPrompts = [], webPrompts = [];

  class TestBot extends Bot {
    async start() { this.online(); }
    async stop() {}
    async sendMessage(_channelId, content) { sent.push(String(content)); return ['sent']; }
  }
  let bot;
  const botFork = app.plugin(ctx => { bot = new TestBot(ctx, {}, 'qq'); bot.user = { id: 'test-bot' }; });
  const lmFork = app.plugin(ctx => {
    ctx.set('lmstudio', {
      config: { model: 'qwen-local', historyChars: 8000 },
      resolveModel: async m => m || 'qwen-local',
      chat: async req => { lmPrompts.push(req.input[0].text); return { text: '本地群友回复' }; },
    });
  });
  app.plugin(groupFriendPlugin, {
    groups: ['room'],
    admins: ['manager'],
    provider: 'lmstudio',
    probability: 0,
    dataDir: path.join(root, 'group-memory'),
  });
  app.command('ping').alias('/ping').action(() => 'pong');
  app.middleware((s, next) => { observed.push(s.messageId); return next(); });
  t.after(async () => {
    await lmFork.dispose();
    await botFork.dispose();
    await app.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  await app.start();

  const send = async (id, content, extra = {}) => {
    const s = bot.session({
      type: 'message', timestamp: Date.now(), user: { id: 'alice', name: '小明' },
      channel: { id: 'room', type: 0 }, guild: { id: 'room' },
      message: { id, elements: h.parse(content) }, ...extra,
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { off(); reject(Error('middleware timed out: ' + id)); }, 3000);
      const off = app.on('middleware', r => { if (r.messageId !== id) return; clearTimeout(timer); off(); resolve(); });
      bot.dispatch(s);
    });
  };

  // Unmentioned chat recorded without swallowing downstream listeners.
  await send('m1', '今晚吃火锅');
  assert.deepEqual(observed, ['m1']);
  // Sibling slash command passes cleanly through group-friend room.
  await send('m2', '<at id="test-bot"/> /ping');
  assert.equal(sent.at(-1), 'pong');

  // Mention triggers local lmstudio backend WITHOUT chatgpt-bridge installed!
  await send('m3', '<at id="test-bot"/> 一起去吗');
  for (let i = 0; i < 50 && sent.at(-1) !== '本地群友回复'; i++) await delay(10);
  assert.equal(sent.at(-1), '本地群友回复');
  assert.match(lmPrompts[0], /今晚吃火锅[\s\S]*一起去吗/);

  // Switch provider to deepseek -> fails clearly without bridge, succeeds once chatgptBridge.web hot-loads!
  await send('m4', '<at id="test-bot"/> /groupfriend provider deepseek', { user: { id: 'manager' } });
  assert.match(sent.at(-1), /deepseek/);
  await send('m5', '<at id="test-bot"/> 测试无桥');
  assert.match(sent.at(-1), /需要安装并启用 koishi-plugin-chatgpt-bridge/);

  const bridgeFork = app.plugin(ctx => {
    ctx.set('chatgptBridge', {
      web: {
        health: () => ({ online: true, busy: false }),
        hasPendingWork: () => false,
        run: async job => { webPrompts.push(job); return [{ type: 'text', text: '网页群友回复' }]; },
      },
    });
  });
  await app.lifecycle.flush();
  await send('m6', '<at id="test-bot"/> 测试有桥');
  for (let i = 0; i < 50 && sent.at(-1) !== '网页群友回复'; i++) await delay(10);
  assert.equal(sent.at(-1), '网页群友回复');
  assert.equal(webPrompts[0].provider, 'deepseek');
  await bridgeFork.dispose();
});
