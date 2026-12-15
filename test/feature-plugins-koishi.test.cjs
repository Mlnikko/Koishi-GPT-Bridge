'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { App, Bot, h } = require('koishi');
const bridgePlugin = require('../src/index.cjs');
const groupGallery = require('../packages/group-gallery');
const { visionPng } = require('../scripts/vision-fixture.cjs');

async function until(read, message) {
  const deadline = Date.now() + 4000;
  do {
    const value = await read();
    if (value) return value;
    await delay(10);
  } while (Date.now() < deadline);
  throw Error(message);
}

// Generic optional image plugin fixture exercising standard Koishi commands + chatgptBridge service hot-load, scope filtering, and gallery publishing.
const sampleImagePlugin = {
  name: 'sample-image-draw',
  inject: { optional: ['chatgptBridge'] },
  apply(ctx, config = {}) {
    const role = config.role || '妮可·罗宾';
    const work = config.work || 'ONE PIECE 航海王';
    ctx.command('card', '测试外部生图插件，每天不限次数')
      .alias('/card')
      .action(({ session }) => {
        if (session.platform !== 'qq') return;
        const bridge = ctx.chatgptBridge;
        if (!bridge?.submitImage || !bridge?.findImageJob) return;
        const key = 'external-card:' + createHash('sha256')
          .update(JSON.stringify([session.selfId || '', session.channelId, session.userId, session.messageId]))
          .digest('hex');
        if (bridge.findImageJob(key)) return;
        const id = bridge.submitImage(session, {
          key,
          prompt: `扮演《${work}》中的「${role}」`,
          caption: `${role} · 《${work}》`,
          publishToGallery: true,
        });
        return `已提交角色抽卡（任务 ${id}）。`;
      });
  },
};

test('real Koishi hot-loads external image plugin and group gallery, scopes commands and gallery events, and accepts repeated draws', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'koishi-feature-'));
  const app = new App();
  app.baseDir = root;
  const texts = [];
  const rich = [];
  const uploads = [];
  const bytes = visionPng({ width: 24, height: 24 });
  const galleryUrl = 'https://gallery.invalid/api/koishi/publish';
  const fetchLocal = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (url !== galleryUrl) return fetchLocal(url, init);
    uploads.push(init.body);
    return Promise.resolve(Response.json({ url: 'https://gallery.invalid/images/' + 'a'.repeat(64) }, { status: 201 }));
  });
  class QQ extends Bot {
    async start() { this.online(); }
    async stop() {}
    async sendMessage(channel, content) { texts.push(String(content)); return ['delivered']; }
  }
  let bot;
  const botFork = app.plugin(ctx => {
    bot = new QQ(ctx, {}, 'qq');
    bot.user = { id: 'test-bot' };
    bot.internal = {
      sendMessage: async (channel, data) => { rich.push(data); return { id: 'delivered' }; },
      sendPrivateMessage: async (channel, data) => { rich.push(data); return { id: 'delivered' }; },
      sendFileGuild: async () => ({ file_info: 'uploaded' }),
      sendFilePrivate: async () => ({ file_info: 'uploaded' }),
    };
  });
  t.after(async () => {
    await botFork.dispose();
    await app.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const config = { dataDir: 'custom-storage', groupChat: true };
  const storage = path.join(root, config.dataDir);
  const alice = app.user('alice');
  const installDraw = (opts = {}) => alice.plugin(sampleImagePlugin, opts);
  let draw = installDraw();
  const gallery = alice.plugin(groupGallery, {
    dataDir: 'gallery',
    url: galleryUrl,
    key: 'koishi_' + '0'.repeat(64),
    groupId: 'friends',
  });
  await app.start();
  let id = 0;
  const send = async (user, content, { channel = 'friends', direct = false } = {}) => {
    const messageId = String(++id);
    const session = bot.session({
      type: 'message',
      timestamp: Date.now(),
      user: { id: user },
      channel: { id: channel },
      ...(direct ? {} : { guild: { id: channel } }),
      message: { id: messageId, elements: h.parse(direct ? content : '<at id="test-bot"/> ' + content) },
    });
    session.isDirect = direct;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { off(); reject(Error('message middleware did not finish')); }, 4000);
      const off = app.on('middleware', received => {
        if (received.messageId !== messageId) return;
        clearTimeout(timer); off(); resolve();
      });
      bot.dispatch(session);
    });
  };
  await send('alice', '/card');
  assert.deepEqual(texts, []);
  const bridge = app.plugin(bridgePlugin, {
    allowedUsers: ['*'],
    ...config,
    webBridgePort: 0,
  });
  await app.lifecycle.flush();
  await delay(10);
  const textsBeforeOutside = texts.length;
  await send('outside', '/card');
  assert.equal(texts.length, textsBeforeOutside);

  const portFile = path.join(storage, 'web-bridge-port');
  await until(() => fs.existsSync(portFile), 'bridge did not open its test port');
  const port = fs.readFileSync(portFile, 'utf8').trim();
  const token = fs.readFileSync(path.join(storage, 'web-bridge-token'), 'utf8').trim();
  const web = (route, init) => fetchLocal('http://127.0.0.1:' + port + route, { ...init, headers: {
    'x-bridge-token': token, 'x-bridge-capabilities': 'provider-chatgpt-unified-v1,reasoning,chatgpt-model-picker-v1', ...init?.headers } });
  const readJob = jobId => JSON.parse(fs.readFileSync(path.join(storage, 'jobs', jobId, 'job.json')));
  async function returnImage() {
    const job = await until(async () => (await (await web('/state')).json()).job, 'image job did not reach the bridge');
    assert.equal((await web('/result-asset?id=' + job.id + '&i=0', { method: 'POST', headers: { 'x-bridge-provider': 'chatgpt' }, body: bytes })).status, 200);
    const body = JSON.stringify({ id: job.id, provider: 'chatgpt', threadId: '11111111-2222-3333-4444-555555555555', segments: [{ type: 'image', asset: 0 }] });
    assert.equal((await web('/result', { method: 'POST', body })).status, 200);
    await until(() => readJob(job.id).delivery === 'sent', 'QQ did not receive the image');
    return job;
  }
  await web('/state');
  await send('alice', '/card');
  assert.match(texts.at(-1), /已提交角色抽卡/);
  const cardJob = await returnImage();
  assert.equal(cardJob.reasoningEffort, undefined);
  assert.match(cardJob.text, /扮演《ONE PIECE 航海王》中的「妮可·罗宾」/);
  assert.equal(rich.at(-1).markdown.content, '<qqbot-at-user id="alice" /> 妮可·罗宾 · 《ONE PIECE 航海王》');
  await until(() => uploads.length === 1, 'the configured group did not upload the generated image');
  assert.deepEqual(uploads, [bytes]);
  await send('alice', '/task retry ' + cardJob.id);
  assert.equal(rich.at(-1).markdown.content, '<qqbot-at-user id="alice" /> 妮可·罗宾 · 《ONE PIECE 航海王》');
  assert.deepEqual(uploads, [bytes]);

  await send('alice', '/card', { channel: 'other-group' });
  await returnImage();
  await send('alice', '/card', { channel: 'alice', direct: true });
  await returnImage();
  assert.equal(rich.at(-1).msg_type, 0);
  assert.equal(rich.at(-1).content, '妮可·罗宾 · 《ONE PIECE 航海王》');
  assert.deepEqual(uploads, [bytes]);
  await send('outside', '给我一幅图');
  assert.equal((await returnImage()).reasoningEffort, 'instant');
  assert.deepEqual(uploads, [bytes]);
  await send('alice', '给我一幅图');
  await returnImage();
  assert.deepEqual(uploads, [bytes, bytes]);

  await draw.dispose();
  await delay(10);
  await send('alice', '/card');
  assert.match(texts.at(-1), /没有这个命令/);
  draw = installDraw({ work: '原神', role: '角色1' });
  await app.lifecycle.flush();
  await delay(10);

  await send('alice', '/card');
  const reloadedJob = await returnImage();
  assert.match(reloadedJob.text, /扮演《原神》中的「角色1」/);
  assert.equal(rich.at(-1).markdown.content, '<qqbot-at-user id="alice" /> 角色1 · 《原神》');
  assert.deepEqual(uploads, [bytes, bytes, bytes]);

  await gallery.dispose();
  await send('alice', '/card');
  await returnImage();
  assert.deepEqual(uploads, [bytes, bytes, bytes]);
  await bridge.dispose();
  const sentBefore = texts.length;
  await send('alice', '/card');
  assert.equal(texts.length, sentBefore);
  assert.equal(fs.existsSync(path.join(root, 'data', 'chatgpt-bridge')), false);
  await draw.dispose();
});
