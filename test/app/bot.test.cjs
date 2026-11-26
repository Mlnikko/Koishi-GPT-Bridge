'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { adapters } = require('../helpers/adapters.cjs');
const { createBot } = require('../../src/app/bot.cjs');
const { Conversations } = require('../../src/core/conversations.cjs');
const { normalizeConfig } = require('../../src/core/config.cjs');
const tick = () => new Promise(setImmediate);

function fixture(t, overrides = {}, run = async () => [{ type: 'text', text: '模型回复' }], web = { close() {} }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-test-'));
  const config = normalizeConfig({ allowedUsers: ['alice'], ...overrides }, root);
  const chats = new Conversations(path.join(root, 'conversations.json'));
  chats.setMode(chats.ensure('alice', 'qq:alice'), 'local', 'local-model');
  const local = { run, resolveModel: async model => model };
  const bot = createBot(config, { chats, presets: {}, skills: {}, preferences: { enabled: () => true },
    ...adapters({ chats, config, local, web }), logger: { info() {}, warn() {} },
    imageLoader: () => assert.fail('over-budget inputs must fail before downloading') });
  t.after(() => { bot.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const session = { platform: 'qq', channelId: 'alice', userId: 'alice', messageId: 'm1', timestamp: Date.now(),
    elements: [{ type: 'text', attrs: { content: '你好' } }], send: async () => ['ok'] };
  return { bot, root, session, chats, local };
}

test('daily pear enqueues one standalone image, delivers only to its requester, and is retrievable in a shared group', async t => {
  const calls = [];
  let release;
  const generating = new Promise(resolve => { release = resolve; });
  const web = { close() {}, async run(job, options) {
    calls.push([job, options.threadId]);
    options.onThread('generated-thread');
    await generating;
    fs.writeFileSync(path.join(job.dir, 'result-0.gif'), require('../helpers/media.cjs').animatedGif());
    return [{ type: 'text', text: '生成好了' }, { type: 'image', asset: 0, mime: 'image/gif' }];
  } };
  const { bot, session, chats, root } = fixture(t, { groupChatShared: true, maxTextChars: 16 }, undefined, web);
  const sent = [], textReplies = [];
  const origin = { ...session, isDirect: false, channelId: 'one', send: async s => { textReplies.push(s); return ['ok']; },
    bot: { internal: {
      sendFileGuild: async () => ({ file_info: 'qq-card-media' }),
      sendMessage: async (channel, data) => { assert.equal(channel, 'one'); sent.push(data); return { id: 'ok' }; },
    } } };
  const other = { ...origin, channelId: 'two' };
  const before = fs.readFileSync(chats.file, 'utf8');
  const drawKey = 'daily-pear:2026-11-23:' + 'a'.repeat(64);
  const details = { name: '蓝冰冻梨', rarity: '稀有', probability: 28 };
  const card = { ...details, prompt: '请生成一张梨皮漆黑、砂糖般冰晶沿表面闪烁的冻梨卡牌。' };
  const request = { key: drawKey, prompt: card.prompt, caption: '今日冻梨：【稀有】蓝冰冻梨（该稀有度概率 28%）。' };
  const id = bot.submitImage(origin, request);
  assert.equal(bot.submitImage(other, request), id);
  assert.equal(bot.findImageJob(drawKey), id);
  await tick();
  assert.equal(sent.length, 0);
  assert.equal(textReplies.length, 0);
  release();
  for (let i = 0; i < 10 && sent.length < 2; i++) await tick();
  assert.equal(calls.length, 1);
  const [[job, threadId]] = calls;
  assert.equal(threadId, undefined);
  assert.equal(job.sessionId, undefined);
  assert.equal(job.provider, 'chatgpt');
  assert.deepEqual(job.input, [{ type: 'text', text: card.prompt }]);
  assert.equal(fs.readFileSync(chats.file, 'utf8'), before);
  assert.deepEqual(sent.map(message => message.msg_type), [7, 2]);
  assert.equal(sent[0].content, '');
  assert.equal(sent[1].markdown.content, `<qqbot-at-user id="alice" /> ${request.caption}`);
  assert.deepEqual(sent[0].media, { file_info: 'qq-card-media' });
  assert.equal(bot.currentJob(other, id), undefined);
  assert.equal(bot.currentJob({ ...origin, userId: 'bob' }, id), undefined);
  assert.equal(bot.currentJob(origin, id).delivery, 'sent');
  const saved = JSON.parse(fs.readFileSync(path.join(root, 'jobs', id, 'job.json'), 'utf8'));
  assert.equal(saved.messageId, drawKey);
  assert.equal(saved.imageCaption, request.caption);
  assert.deepEqual(saved.output, [{ type: 'image', asset: 0, mime: 'image/gif' }]);
  assert.deepEqual(saved.deliveryPlan, [
    { ...saved.output[0], imageReply: true },
    { type: 'text', text: request.caption, imageReply: true },
  ]);

  // Old jobs stored card details in a separate receipt and had image-only delivery plans.
  const legacy = bot.currentJob(origin, id);
  delete legacy.imageCaption;
  legacy.dailyPear = true;
  legacy.deliveryPlan = [{ ...saved.output[0] }];
  legacy.deliveryCursor = 1;
  const receiptDir = path.join(root, 'daily-pear', '2026-11-23');
  fs.mkdirSync(receiptDir, { recursive: true });
  fs.writeFileSync(path.join(receiptDir, 'a'.repeat(64) + '.json'),
    JSON.stringify({ card: { ...card, day: '2026-11-23' }, jobId: id }));
  await bot.retry({ ...origin, messageId: 'retry' }, id);
  assert.deepEqual(sent.map(message => message.msg_type), [7, 2, 7, 2]);
  assert.equal(sent[3].markdown.content, sent[1].markdown.content);
  assert.deepEqual(sent[2].media, sent[0].media);
  assert.equal(textReplies.length, 0);
});

test('daily pear reports text-only model output as a failed generation', async t => {
  const web = { close() {}, async run() { return [{ type: 'text', text: '请稍后再试' }]; } };
  const { bot, session } = fixture(t, {}, undefined, web);
  const sent = [];
  session.send = async content => { sent.push(content); return ['ok']; };
  const id = bot.submitImage(session, { key: 'daily-pear:2026-11-23:' + 'b'.repeat(64),
    prompt: '生成冻梨', caption: '今日冻梨：【史诗】极光冻梨（该稀有度概率 10%）。' });
  for (let i = 0; i < 10 && !sent.length; i++) await tick();
  assert.equal(bot.currentJob(session, id).errorCode, 'no_image');
  assert.equal(sent.length, 1);
  assert.match(sent[0], /【史诗】极光冻梨（该稀有度概率 10%）/);
  assert.match(sent[0], /生图没有返回图片/);
});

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

test('text-only messages can be delivered when the attachment staging directory is unavailable', async t => {
  const { bot, session } = fixture(t);
  t.mock.method(fs, 'mkdtempSync', () => { throw Error('temporary directory unavailable'); });
  assert.equal(await bot.forward(session), undefined);
  await tick();
  assert.equal(bot.currentJob(session).delivery, 'sent');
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
