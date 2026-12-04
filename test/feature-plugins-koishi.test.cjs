'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { App, Bot, h } = require('koishi');
const bridgePlugin = require('../src/index.cjs');
const imageDraw = require('../packages/qq-image-draw');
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

test('real Koishi hot-loads both features, scopes commands and gallery events, and accepts repeated draws', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'koishi-feature-'));
  const app = new App();
  app.baseDir = root;
  const texts = [], rich = [], uploads = [];
  const bytes = visionPng({ width: 24, height: 24 });
  const illustration = 'https://cdn.donmai.us/original/00/00/illustration.png';
  const galleryUrl = 'https://gallery.invalid/api/koishi/publish';
  let wikiLoads = 0;
  const fetchLocal = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (url, init) => {
    if (typeof url === 'string' && url.startsWith('https://danbooru.donmai.us/posts/random.json?')) {
      return Promise.resolve(Response.json({ id: 100, rating: 'g', created_at: '2015-01-01T00:00:00Z', file_url: illustration }));
    }
    if (url === illustration) return Promise.resolve(new Response(bytes));
    if (url === 'https://wiki.biligame.com/ys/角色筛选') {
      wikiLoads++;
      return Promise.resolve(new Response(Array.from({ length: 100 }, (_, i) =>
        `<tr data-param1="5星"><td><a href="/ys/fixture" title="角色${i}"></a></td></tr>`).join('')));
    }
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
  const installDraw = (coserWorks = [{ work: '航海王', characters: '妮可·罗宾' }]) =>
    alice.plugin(imageDraw, { ...config, coserWorks });
  let draw = installDraw();
  const gallery = alice.plugin(groupGallery, { dataDir: 'gallery', url: galleryUrl, key: 'koishi_' + '0'.repeat(64), groupId: 'friends' });
  await app.start();
  let id = 0;
  const send = async (user, content, { channel = 'friends', direct = false } = {}) => {
    const messageId = String(++id);
    const session = bot.session({ type: 'message', timestamp: Date.now(), user: { id: user },
      channel: { id: channel }, ...(direct ? {} : { guild: { id: channel } }),
      message: { id: messageId, elements: h.parse(direct ? content : '<at id="test-bot"/> ' + content) } });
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
  await send('alice', '/anime');
  assert.equal(h.parse(texts[0])[0].type, 'img');
  assert.equal(texts[1], 'Danbooru 图号 100');
  const bridge = app.plugin(bridgePlugin, { allowedUsers: ['*'], ...config, webBridgePort: 0 });
  await app.lifecycle.flush();
  const imageButtons = menu => menu.keyboard.content.rows.flatMap(row => row.buttons)
    .map(button => button.id).filter(id => id.startsWith('bridge_daily_'));
  await send('alice', '/help');
  assert.deepEqual(imageButtons(rich.at(-1)), ['bridge_daily_coser', 'bridge_daily_anime']);
  await send('outside', '/help');
  assert.deepEqual(imageButtons(rich.at(-1)), []);
  await send('outside', '/anime');
  assert.match(texts.at(-1), /没有这个命令/);
  await send('outside', '/coser');
  assert.match(texts.at(-1), /没有这个命令/);

  const portFile = path.join(storage, 'web-bridge-port');
  await until(() => fs.existsSync(portFile), 'bridge did not open its test port');
  const port = fs.readFileSync(portFile, 'utf8').trim();
  const token = fs.readFileSync(path.join(storage, 'web-bridge-token'), 'utf8').trim();
  const web = (route, init) => fetchLocal('http://127.0.0.1:' + port + route, { headers: { 'x-bridge-token': token }, ...init });
  const readJob = jobId => JSON.parse(fs.readFileSync(path.join(storage, 'jobs', jobId, 'job.json')));
  async function returnImage() {
    const job = await until(async () => {
      return (await (await web('/state')).json()).job;
    }, 'image job did not reach the bridge');
    assert.equal((await web('/result-asset?id=' + job.id + '&i=0', { method: 'POST', body: bytes })).status, 200);
    const body = JSON.stringify({ id: job.id, threadId: '11111111-2222-3333-4444-555555555555', segments: [{ type: 'image', asset: 0 }] });
    assert.equal((await web('/result', { method: 'POST', body })).status, 200);
    await until(() => readJob(job.id).delivery === 'sent', 'QQ did not receive the image');
    return job;
  }
  await web('/state');
  await send('alice', '/anime');
  assert.equal(rich.at(-1).msg_type, 7);
  assert.equal(texts.at(-1), 'Danbooru 图号 100');
  assert.deepEqual(uploads, []);
  await send('alice', '/coser');
  assert.match(texts.at(-1), /已提交Coser 盲盒/);
  const coserJob = await returnImage();
  assert.match(coserJob.text, /扮演《ONE PIECE 航海王》中的「妮可·罗宾」/);
  assert.equal(rich.at(-1).markdown.content, '<qqbot-at-user id="alice" /> 妮可·罗宾 · 《ONE PIECE 航海王》');
  await until(() => uploads.length === 1, 'the configured group did not upload the Coser image');
  assert.deepEqual(uploads, [bytes]);
  await send('alice', '/task retry ' + coserJob.id);
  assert.equal(rich.at(-1).markdown.content, '<qqbot-at-user id="alice" /> 妮可·罗宾 · 《ONE PIECE 航海王》');
  assert.deepEqual(uploads, [bytes]);

  await send('alice', '/coser', { channel: 'other-group' });
  await returnImage();
  await send('alice', '/coser', { channel: 'alice', direct: true });
  await returnImage();
  assert.equal(rich.at(-1).msg_type, 0);
  assert.equal(rich.at(-1).content, '妮可·罗宾 · 《ONE PIECE 航海王》');
  assert.deepEqual(uploads, [bytes]);
  await send('outside', '给我一幅图');
  await returnImage();
  assert.deepEqual(uploads, [bytes]);
  await send('alice', '给我一幅图');
  await returnImage();
  assert.deepEqual(uploads, [bytes, bytes]);

  await draw.dispose();
  await send('alice', '/help');
  assert.deepEqual(imageButtons(rich.at(-1)), []);
  await send('alice', '/anime');
  assert.match(texts.at(-1), /没有这个命令/);
  await send('alice', '/coser');
  assert.match(texts.at(-1), /没有这个命令/);
  draw = installDraw([{ work: '原神' }]);
  await app.lifecycle.flush();

  await send('alice', '/coser');
  const wikiJob = await returnImage();
  assert.match(wikiJob.text, /扮演《原神》中的「角色\d+」/);
  assert.match(rich.at(-1).markdown.content, /^<qqbot-at-user id="alice" \/> 角色\d+ · 《原神》$/);
  assert.equal(wikiLoads, 1);
  assert.deepEqual(uploads, [bytes, bytes, bytes]);

  await gallery.dispose();
  await send('alice', '/coser');
  await returnImage();
  assert.deepEqual(uploads, [bytes, bytes, bytes]);
  await bridge.dispose();
  await send('alice', '/anime');
  assert.equal(h.parse(texts.at(-2))[0].type, 'img');
  assert.equal(texts.at(-1), 'Danbooru 图号 100');
  assert.equal(fs.existsSync(path.join(root, 'data', 'codex-image-local')), false);
  await draw.dispose();
});
