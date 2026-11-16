'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { adapters } = require('../helpers/adapters.cjs');
const { createBot } = require('../../src/app/bot.cjs');
const { Conversations } = require('../../src/core/conversations.cjs');
const { normalizeConfig } = require('../../src/core/config.cjs');
const tick = () => new Promise(setImmediate);

function fixture(t, overrides = {}, run = async () => [{ type: 'text', text: '模型回复' }]) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-test-'));
  const config = normalizeConfig({ allowedUsers: ['alice'], ...overrides }, root);
  const chats = new Conversations(path.join(root, 'conversations.json'));
  chats.setMode(chats.ensure('alice', 'qq:alice'), 'local', 'local-model');
  const local = { run, resolveModel: async model => model };
  const bot = createBot(config, { chats, presets: {}, skills: {}, preferences: { enabled: () => true },
    ...adapters({ chats, config, local, web: { close() {} } }), logger: { info() {}, warn() {} },
    imageLoader: () => assert.fail('over-budget inputs must fail before downloading') });
  t.after(() => { bot.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const session = { platform: 'qq', channelId: 'alice', userId: 'alice', messageId: 'm1', timestamp: Date.now(),
    elements: [{ type: 'text', attrs: { content: '你好' } }], send: async () => ['ok'] };
  return { bot, root, session, chats, local };
}

test('a superseded mode request cannot clear the newer pending selection', async t => {
  const { bot, session, local } = fixture(t);
  const pending = new Map();
  t.mock.method(local, 'resolveModel', model => new Promise(resolve => pending.set(model, () => resolve(model))));
  const older = bot.switchMode(session, 'local', 'older');
  const newer = bot.switchMode(session, 'local', 'newer');
  const rejected = assert.rejects(older, /状态已变化/);
  pending.get('older')(); await rejected;
  pending.get('newer')(); await newer;
  assert.equal(bot.currentChat(session).contexts.local.model, 'newer');
});

test('completed newer selections invalidate a delayed request even after restoring identical settings', async t => {
  const { bot, session, local } = fixture(t);
  let release, calls = 0;
  t.mock.method(local, 'resolveModel', model => ++calls === 1
    ? new Promise(resolve => { release = () => resolve(model); }) : Promise.resolve(model));
  const older = bot.switchMode(session, 'local', 'local-model');
  const rejected = assert.rejects(older, /状态已变化/);
  await bot.switchMode(session, 'chat');
  await bot.switchMode(session, 'local', 'local-model');
  release(); await rejected;
  assert.equal(bot.currentChat(session).mode, 'local');
  assert.equal(bot.currentChat(session).contexts.local.model, 'local-model');
});

test('slow QQ acceptance never delays generation, while the final reply stays after acceptance', async t => {
  const events = [];
  const { bot, session } = fixture(t, {}, async () => { events.push('generate'); return [{ type: 'text', text: '模型回复' }]; });
  let release; const held = new Promise(resolve => { release = resolve; });
  session.send = async content => {
    if (content.startsWith('已接收')) { events.push('accept-start'); await held; events.push('accept-end'); }
    else events.push('reply');
    return ['ok'];
  };
  const accepted = bot.forward(session);
  try {
    await tick(); await tick();
    assert.ok(events.includes('generate'), 'generation should start before QQ confirms acceptance');
    assert.ok(!events.includes('reply'), 'the final reply must preserve notification order');
  } finally { release(); await accepted; }
  for (let i = 0; i < 5 && !events.includes('reply'); i++) await tick();
  assert.deepEqual(events, ['accept-start', 'generate', 'accept-end', 'reply']);
});

test('a failed acceptance notification does not prevent the final reply', async t => {
  const { bot, session } = fixture(t);
  const sent = [];
  session.send = async content => { sent.push(content); if (content.startsWith('已接收')) throw Error('QQ rejected acceptance'); return ['ok']; };
  await bot.forward(session);
  for (let i = 0; i < 5 && sent.length < 2; i++) await tick();
  assert.equal(sent.at(-1), '模型回复');
  assert.equal(bot.currentJob(session).delivery, 'sent');
});

test('a later accepted job in the same channel cannot overtake a reply awaiting acceptance', async t => {
  const generated = [], replies = [];
  const { bot, chats, session } = fixture(t, {}, async job => {
    const text = job.input[0].text; generated.push(text); return [{ type: 'text', text }];
  });
  let release; const held = new Promise(resolve => { release = resolve; });
  session.elements = [{ type: 'text', attrs: { content: 'first' } }];
  session.send = async content => { if (content.startsWith('已接收')) await held; else replies.push(content); return ['ok']; };
  try {
    await bot.forward(session); await tick();
    chats.create('alice', 'qq:alice', 'second topic', { from: chats.current('alice', 'qq:alice') });
    const second = { ...session, messageId: 'm2', elements: [{ type: 'text', attrs: { content: 'second' } }],
      send: async content => { if (!content.startsWith('已接收')) replies.push(content); return ['ok']; } };
    await bot.forward(second); await tick(); await tick();
    assert.deepEqual(generated, ['first', 'second']); assert.deepEqual(replies, []);
  } finally { release(); }
  for (let i = 0; i < 5 && replies.length < 2; i++) await tick();
  assert.deepEqual(replies, ['first', 'second']);
});

test('local plain text overflow is rejected before enqueueing or downloading images', async t => {
  let runs = 0;
  const { bot, session, root } = fixture(t, { maxTextChars: 2000, lmStudioHistoryChars: 1500 }, async () => { runs++; });
  session.elements = [{ type: 'text', attrs: { content: 'x'.repeat(1800) } }, { type: 'img', attrs: { src: 'https://example.com/image.png' } }];
  assert.match(await bot.forward(session), /上下文字数/);
  assert.equal(runs, 0);
  assert.deepEqual(fs.readdirSync(path.join(root, 'jobs')), []);
});
