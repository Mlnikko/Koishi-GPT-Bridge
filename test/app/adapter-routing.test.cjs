'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Providers, providerOf } = require('../../src/core/providers.cjs');
const { Platforms } = require('../../src/core/platforms.cjs');
const { Conversations } = require('../../src/core/conversations.cjs');
const { Preferences } = require('../../src/core/preferences.cjs');
const { normalizeConfig } = require('../../src/core/config.cjs');
const { JobStore } = require('../../src/core/job-store.cjs');
const { createBot } = require('../../src/app/bot.cjs');
const { createRunner } = require('../../src/app/engines.cjs');
const { createQQPlatform } = require('../../src/adapters/platforms/qq.cjs');
const { accessFilter } = require('../../src/app/session-scope.cjs');

test('QQ recognizes a bare self mention only in a group message without other content', () => {
  const qq = createQQPlatform({ allowedUsers: [] });
  const at = { type: 'at', attrs: { id: 'bridge' } };
  const group = { platform: 'qq', isDirect: false, selfId: 'bridge', stripped: { content: '' }, elements: [at] };
  assert.equal(qq.isBareGroupMention(group), true);
  for (const variation of [
    { isDirect: true }, { platform: 'fixture' }, { elements: [] }, { userId: 'bridge' },
    { elements: [{ type: 'at', attrs: { id: 'other' } }] },
    { elements: [at, { type: 'at', attrs: { id: 'other' } }] },
    { elements: [at, { type: 'text', attrs: { content: '你好' } }] },
    { elements: [at, { type: 'img', attrs: { src: 'test.png' } }] },
    { elements: [at, { type: 'emoji' }] }, { elements: [at, { type: 'quote' }] },
    { event: { message: { quote: { content: 'quoted' } } } },
    { qq: { d: { attachments: [{ content_type: 'audio/mpeg' }] } } },
    { qq: { d: { author: { bot: true } } } },
  ]) assert.equal(qq.isBareGroupMention({ ...group, ...variation }), false, JSON.stringify(variation));
});

// This is deliberately not a fake Telegram implementation. Its wire format,
// identity and lifetime differ from QQ to prove the application uses the port.
function fixturePlatform() {
  return {
    id: 'fixture', label: '测试平台', accepts: s => s.userId === 'alice',
    owner: s => 'fixture:' + s.userId, read: s => s.payload,
    generationDeadline: () => Infinity, expiredMessage: () => '测试超时',
    isFresh: () => true, assertFresh() {},
    render: item => ({ body: item.text }),
    send: async (s, content) => { s.sent.push(content); },
  };
}
const provider = (overrides = {}) => ({ id: 'fixture-web', label: '测试模型', modes: ['chat'],
  status: async () => '测试模型在线', run: async () => [{ type: 'text', text: 'ok' }], ...overrides });
const tick = () => new Promise(setImmediate);

test('another provider and platform use the real queue, durable ID, delivery and retry without QQ deadlines', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'adapter-routing-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const config = normalizeConfig({ allowedUsers: ['alice'], replyTimeoutMs: 400000 }, root);
  const chats = new Conversations(path.join(root, 'conversations.json'));
  const chat = chats.ensure('fixture:alice', 'fixture:room');
  chats.updateContext(chat.id, chat.owner, chat.chat, 'chat', c => { c.provider = 'fixture-web'; });
  const session = { platform: 'fixture', channelId: 'room', userId: 'alice', messageId: 'message',
    timestamp: 0, sent: [], payload: [{ type: 'text', text: '原文' }] };
  let runs = 0, closed = false;
  const providers = new Providers([provider({ run: async (job, options) => {
    runs++;
    assert.ok(options.remaining() > 390000, 'QQ 的 270 秒预算不得影响其他平台');
    assert.equal(job.provider, 'fixture-web'); assert.equal(job.owner, 'fixture:alice');
    assert.equal(options.chat.id, chat.id);
    assert.deepEqual(job.input, session.payload);
    return [{ type: 'text', text: '<answer>' }];
  }, close: () => { closed = true; } })]);
  const platforms = new Platforms([fixturePlatform(), createQQPlatform(config)]);
  const bot = createBot(config, { chats, providers, platforms,
    presets: {}, skills: {}, preferences: new Preferences(path.join(root, 'preferences.json'), false),
    logger: { info() {}, warn() {} } });
  t.after(() => bot.close());
  await bot.forward(session);
  for (let i = 0; i < 100 && bot.currentJob(session)?.delivery !== 'sent'; i++) await tick();
  const job = bot.currentJob(session);
  assert.equal(job.delivery, 'sent');
  assert.deepEqual(session.sent, [{ body: '<answer>' }], '平台负责最终编码');
  assert.equal(new JobStore(path.join(root, 'jobs')).read(job.id).provider, 'fixture-web');
  assert.equal(new JobStore(path.join(root, 'jobs')).metadata(job).provider, 'fixture-web');
  assert.match(await bot.connectionStatus(session), /测试模型在线/);
  assert.equal(bot.currentChat({ ...session, platform: 'qq' }), undefined, '相同用户编号不能跨平台读取话题');
  await bot.retry(session, job.id);
  assert.equal(runs, 1, '重发只使用已有结果');
  assert.deepEqual(session.sent, [{ body: '<answer>' }, { body: '<answer>' }]);
  bot.close(); assert.equal(closed, true);
});

test('legacy provider inference is read-only and an unknown or incompatible provider never falls back', () => {
  const records = [{}, { skill: { name: 'skill' } }, { backend: 'lmstudio' }];
  const snapshot = structuredClone(records);
  assert.deepEqual(records.map(providerOf), ['chatgpt', 'chatgpt', 'lmstudio']);
  assert.deepEqual(records, snapshot);
  const providers = new Providers([provider()]);
  assert.throws(() => providers.forRecord({ provider: 'unknown' }), /未安装/);
  assert.throws(() => providers.forRecord({ provider: 'fixture-web', mode: 'work' }), /不支持/);
  assert.throws(() => new Providers([provider(), provider()]), /重复/);
});

test('provider capabilities reject unsupported requests before any execution', () => {
  const providers = new Providers([provider({ run: () => assert.fail('must not execute') })]);
  for (const extra of [{ input: [{ type: 'image' }] }, { skill: { name: 'x' } },
    { reasoningEffort: 'high' }, { preset: {} }])
    assert.throws(() => providers.forTask({ provider: 'fixture-web', mode: 'chat', ...extra }), /不支持/);
  assert.equal(providers.forTask({ provider: 'fixture-web', mode: 'chat', imagePrompt: { text: '画星星' },
    input: [{ type: 'text', text: '画星星' }] }).id, 'fixture-web');
});

test('queued provider changes, unknown platforms and expired QQ sessions do not reach the provider', async () => {
  const providers = new Providers([provider({ run: () => assert.fail('must not execute') })]);
  const platforms = new Platforms([fixturePlatform(), createQQPlatform({ allowedUsers: ['alice'] })]);
  const chat = { mode: 'chat', contexts: { chat: { provider: 'fixture-web' } } };
  let session = { platform: 'qq', timestamp: 0 };
  const runner = createRunner({ chats: { get: () => chat }, providers, platforms, replyTimeoutMs: 300000,
    getSession: () => session, onProgress() {} });
  const job = { id: 'job', sessionId: 'topic', provider: 'fixture-web', mode: 'chat' };
  await assert.rejects(runner(job), err => err.code === 'reply_expired');
  session = { platform: 'uninstalled' };
  await assert.rejects(runner(job), /未安装机器人平台/);
  session = { platform: 'fixture' };
  chat.contexts.chat.provider = 'different';
  await assert.rejects(runner(job), /供应商已变化/);
});

test('platform admission and owner IDs remain isolated across identical users and channels', () => {
  const platforms = new Platforms([fixturePlatform(), createQQPlatform({ allowedUsers: ['alice'], groupChat: true })]);
  const filter = accessFilter(platforms), s = { userId: 'alice', isDirect: true, channelId: 'room' };
  assert.equal(filter({ ...s, platform: 'unknown' }), false);
  assert.equal(filter({ ...s, platform: 'qq' }), true);
  assert.equal(filter({ ...s, platform: 'fixture' }), true);
  assert.equal(filter({ ...s, platform: 'qq', userId: 'bob' }), false);
  assert.equal(filter({ ...s, platform: 'qq', isDirect: false }), false);
  assert.equal(filter({ ...s, platform: 'qq', isDirect: false, stripped: { appel: true } }), true);
  assert.equal(platforms.forSession({ platform: 'qq' }).owner(s), 'alice');
  assert.equal(platforms.forSession({ platform: 'fixture' }).owner(s), 'fixture:alice');
  assert.throws(() => new Platforms([fixturePlatform(), fixturePlatform()]), /重复/);
});
