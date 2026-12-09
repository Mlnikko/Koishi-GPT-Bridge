'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { adapters } = require('../helpers/adapters.cjs');
const { createBot } = require('../../src/app/bot.cjs');
const { Conversations } = require('../../src/core/conversations.cjs');
const { normalizeConfig } = require('../../src/core/config.cjs');
const tick = () => new Promise(setImmediate);

function fixture(t, overrides = {}, web = { close() {}, run: async () => [{ type: 'text', text: '网页回复' }] }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bot-test-'));
  const config = normalizeConfig({ allowedUsers: ['alice'], ...overrides }, root);
  const chats = new Conversations(path.join(root, 'conversations.json'));
  chats.ensure('alice', 'qq:alice');
  const bot = createBot(config, {
    chats,
    skills: {},
    preferences: { enabled: () => true },
    ...adapters({ chats, config, web }),
    logger: { info() {}, warn() {} },
    imageLoader: () => assert.fail('over-budget inputs must fail before downloading'),
  });
  t.after(() => { bot.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const session = {
    platform: 'qq', channelId: 'alice', userId: 'alice', messageId: 'm1', timestamp: Date.now(),
    elements: [{ type: 'text', attrs: { content: '你好' } }], send: async () => ['ok'],
  };
  return { bot, root, session, chats };
}

test('Coser enqueues one standalone image and keeps it scoped to its requester in a shared group', async t => {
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
  const { bot, session, chats, root } = fixture(t, { groupChatShared: true, maxTextChars: 16 }, web);
  const sent = [], textReplies = [];
  const origin = { ...session, isDirect: false, channelId: 'one', send: async s => { textReplies.push(s); return ['ok']; },
    bot: { internal: {
      sendFileGuild: async () => ({ file_info: 'qq-coser-media' }),
      sendMessage: async (channel, data) => { assert.equal(channel, 'one'); sent.push(data); return { id: 'ok' }; },
    } } };
  const other = { ...origin, channelId: 'two' };
  const before = fs.readFileSync(chats.file, 'utf8');
  const drawKey = 'daily-coser:' + 'a'.repeat(64);
  const request = { key: drawKey, prompt: '请生成一张博丽灵梦的 Cosplay 照片。', caption: '博丽灵梦 · 《东方 Project》' };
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
  assert.deepEqual(job.input, [{ type: 'text', text: request.prompt }]);
  assert.equal(fs.readFileSync(chats.file, 'utf8'), before);
  assert.deepEqual(sent.map(message => message.msg_type), [7, 2]);
  assert.equal(sent[0].content, '');
  assert.equal(sent[1].markdown.content, `<qqbot-at-user id="alice" /> ${request.caption}`);
  assert.deepEqual(sent[0].media, { file_info: 'qq-coser-media' });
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

  // Old jobs can have an image-only delivery plan.
  const legacy = bot.currentJob(origin, id);
  legacy.deliveryPlan = [{ ...saved.output[0] }];
  legacy.deliveryCursor = 1;
  await bot.retry({ ...origin, messageId: 'retry' }, id);
  assert.deepEqual(sent.map(message => message.msg_type), [7, 2, 7, 2]);
  assert.equal(sent[3].markdown.content, sent[1].markdown.content);
  assert.deepEqual(sent[2].media, sent[0].media);
  assert.equal(textReplies.length, 0);
});

test('Coser reports text-only model output as a failed generation', async t => {
  const web = { close() {}, async run() { return [{ type: 'text', text: '请稍后再试' }]; } };
  const { bot, session } = fixture(t, {}, web);
  const sent = [];
  session.send = async content => { sent.push(content); return ['ok']; };
  const id = bot.submitImage(session, { key: 'daily-coser:' + 'b'.repeat(64),
    prompt: '生成 Coser 照片', caption: '博丽灵梦 · 《东方 Project》' });
  for (let i = 0; i < 10 && !sent.length; i++) await tick();
  assert.equal(bot.currentJob(session, id).errorCode, 'no_image');
  assert.equal(sent.length, 1);
  assert.match(sent[0], /博丽灵梦 · 《东方 Project》/);
  assert.match(sent[0], /生图没有返回图片/);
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
  const { bot, session } = fixture(t, {}, {
    close() {},
    async run() { events.push('generate'); return [{ type: 'text', text: '网页回复' }]; },
  });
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
  assert.equal(sent.at(-1), '网页回复');
  assert.equal(bot.currentJob(session).delivery, 'sent');
});

test('a later accepted job in the same channel cannot overtake a reply awaiting acceptance', async t => {
  const generated = [], replies = [];
  const { bot, chats, session } = fixture(t, {}, {
    close() {},
    async run(job) {
      const text = job.input[0].text;
      generated.push(text);
      return [{ type: 'text', text }];
    },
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

test('text overflow is rejected before enqueueing or downloading images', async t => {
  let runs = 0;
  const { bot, session, root } = fixture(t, { maxTextChars: 100 }, {
    close() {},
    async run() { runs++; return [{ type: 'text', text: 'ok' }]; },
  });
  session.elements = [{ type: 'text', attrs: { content: 'x'.repeat(120) } }, { type: 'img', attrs: { src: 'https://example.com/image.png' } }];
  assert.match(await bot.forward(session), /文字最多 100 字/);
  assert.equal(runs, 0);
  assert.deepEqual(fs.readdirSync(path.join(root, 'jobs')), []);
});

test('submitImage supports optional gemini provider and rejects non-image providers', async t => {
  const seen = [];
  const web = { close() {}, async run(job) {
    seen.push(job.provider);
    fs.writeFileSync(path.join(job.dir, 'result-0.gif'), require('../helpers/media.cjs').animatedGif());
    return [{ type: 'image', asset: 0, mime: 'image/gif' }];
  } };
  const { bot, session } = fixture(t, {}, web);
  session.bot = { internal: {
    sendFilePrivate: async () => ({ file_info: 'file-info' }),
    sendPrivateMessage: async () => ({ id: 'ok' }),
  } };
  assert.throws(() => bot.submitImage(session, {
    key: 'draw:deepseek', prompt: '画一张图', caption: '测试', provider: 'deepseek',
  }), /仅支持 chatgpt 或 gemini/);
  const id = bot.submitImage(session, {
    key: 'draw:gemini', prompt: '画一张图', caption: '测试', provider: 'gemini',
  });
  assert.equal(bot.findImageJob('draw:gemini'), id);
  for (let i = 0; i < 10 && !seen.length; i++) await tick();
  assert.deepEqual(seen, ['gemini']);
});

test('onProgress updates in-memory task status without rewriting job.json on each phase', async t => {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const web = {
    close() {},
    async run(_job, options) {
      options.onProgress('正在打开 ChatGPT 网页');
      options.onProgress('ChatGPT 已接收，正在生成回复');
      await held;
      return [{ type: 'text', text: '完成' }];
    },
  };
  const { bot, session, root } = fixture(t, {}, web);
  await bot.forward(session);
  await tick();
  const current = bot.currentJob(session);
  assert.equal(current.status, 'running');
  assert.equal(current.progress, 'ChatGPT 已接收，正在生成回复');
  assert.match(bot.taskStatus(session, current.id), /ChatGPT 已接收，正在生成回复/);
  const disk = JSON.parse(fs.readFileSync(path.join(root, 'jobs', current.id, 'job.json'), 'utf8'));
  assert.equal(disk.progress, undefined);
  release();
  for (let i = 0; i < 10 && bot.currentJob(session).delivery !== 'sent'; i++) await tick();
});
