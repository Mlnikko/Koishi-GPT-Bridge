'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { App, Bot, h } = require('koishi');
const plugin = require('..');

async function setup(t, config) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'koishi-draw-'));
  const app = new App();
  app.baseDir = root;
  const sent = [];
  class TestBot extends Bot {
    async start() { this.online(); }
    async stop() {}
    async sendMessage(_channel, content) { sent.push(h.normalize(content).join('')); return ['reply']; }
  }
  let bot;
  const botFork = app.plugin(ctx => { bot = new TestBot(ctx, {}, 'qq'); bot.user = { id: 'bot' }; });
  const draw = app.plugin(plugin, config);
  t.after(async () => { await botFork.dispose(); await app.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  await app.start();
  let sequence = 0;
  const send = async (user, text, direct = true, id = String(++sequence)) => {
    const session = bot.session({
      type: 'message', timestamp: Date.now(), user: { id: user },
      channel: { id: direct ? user : 'group', type: direct ? 1 : 0 },
      guild: direct ? undefined : { id: 'group' }, message: { id, elements: h.parse(text) },
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { dispose(); reject(Error('Koishi message middleware did not finish')); }, 2000);
      const dispose = app.on('middleware', received => {
        if (received.messageId !== id) return;
        clearTimeout(timer); dispose(); resolve();
      });
      bot.dispatch(session);
    });
    return session;
  };
  return { app, root, draw, sent, send };
}

test('standalone /anime retries interrupted requests and returns images only in allowed QQ chats', async t => {
  const { send, sent } = await setup(t, { allowedUsers: ['alice'], groupChat: true });
  const imageUrl = 'https://cdn.donmai.us/original/00/00/art.png';
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/1qoAAAAASUVORK5CYII=', 'base64');
  let metadataRequests = 0, imageRequests = 0;
  const request = t.mock.method(globalThis, 'fetch', async url => {
    if (url === imageUrl) {
      if (++imageRequests === 1) return new Response(null, { status: 503 });
      return new Response(png);
    }
    assert.equal(new URL(url).searchParams.get('tags'), 'rating:g date:<2017-01-01');
    if (++metadataRequests === 1) throw new TypeError('fetch failed', { cause: Object.assign(Error('connection reset'), { code: 'ECONNRESET' }) });
    return Response.json({ id: 100, rating: 'g', created_at: '2015-01-01T00:00:00Z',
      file_url: imageUrl, tag_string_artist: '插画师', pixiv_id: 1234567 });
  });
  await send('outsider', '/anime');
  await send('alice', '/anime', false);
  await send('alice', '/anime other');
  assert.deepEqual(sent, ['用法：/anime']);
  assert.equal(request.mock.callCount(), 0);

  await send('alice', '/ANIME');
  await send('alice', '<at id="bot"/> /anime', false);
  assert.equal(request.mock.callCount(), 6);
  assert.equal(sent.length, 5);
  for (const index of [1, 3]) {
    const [image] = h.parse(sent[index]);
    assert.equal(image.type, 'img');
    assert.equal(image.attrs.src, 'data:image/png;base64,' + png.toString('base64'));
    assert.equal(sent[index + 1], '画师 插画师 · Pixiv 作品 1234567 · Danbooru 图号 100');
  }
});

test('/anime skips recent, AI-tagged and foreign media before reporting an unavailable gallery', async t => {
  const { send, sent } = await setup(t, { allowedUsers: ['alice'] });
  const request = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 429 }));
  const art = { id: 100, rating: 'g', created_at: '2015-01-01T00:00:00Z', file_url: 'https://cdn.donmai.us/original/art.png' };
  request.mock.mockImplementationOnce(async () => Response.json({ ...art, created_at: '2024-01-01T00:00:00Z' }), 0);
  request.mock.mockImplementationOnce(async () => Response.json({ ...art, tag_string: 'ai-assisted' }), 1);
  request.mock.mockImplementationOnce(async () => Response.json({ ...art, file_url: 'https://example.test/art.png' }), 2);
  await send('alice', '/anime');
  await send('alice', '/anime');
  assert.equal(request.mock.callCount(), 4);
  assert.ok(request.mock.calls.every(call => call.arguments[0].startsWith('https://danbooru.donmai.us/posts/random.json?')));
  assert.deepEqual(sent, ['二次元图库暂时不可用，请稍后再抽。', '二次元图库暂时不可用，请稍后再抽。']);
});

test('loading and removing the bridge switches command routing', async t => {
  const { app, root, draw, sent, send } = await setup(t, { allowedUsers: ['alice'] });
  const session = await send('alice', '/anime wrong-argument');
  assert.deepEqual(sent, ['用法：/anime']);
  const commands = new Map();
  const service = {
    dataDir: path.join(root, 'data', 'codex-image-local'),
    registerImageCommand(value) {
      assert.equal(commands.has(value.name), false);
      commands.set(value.name, value);
      return () => { commands.delete(value.name); };
    },
  };
  const bridge = app.plugin(ctx => { ctx.set('chatgptBridge', service); });
  await app.lifecycle.flush();
  assert.deepEqual([...commands.keys()], ['/coser', '/anime']);
  const command = commands.get('/anime');
  assert.equal(command.buttonId, 'bridge_daily_anime');
  assert.equal(command.accepts(session), true);
  await send('alice', '/anime wrong-argument'); // The bridge owns command routing while its service exists.
  assert.deepEqual(sent, ['用法：/anime']);
  await bridge.dispose();
  assert.equal(commands.size, 0);
  await send('alice', '/anime wrong-argument');
  assert.deepEqual(sent, ['用法：/anime', '用法：/anime']);
  await draw.dispose();
  await send('alice', '/anime wrong-argument');
  assert.deepEqual(sent, ['用法：/anime', '用法：/anime']);
});

test('config can disable both Coser and anime draws', async t => {
  const { app, root, send, sent } = await setup(t, { allowedUsers: ['alice'], enableCoser: false, enableAnime: false });
  const request = t.mock.method(globalThis, 'fetch', assert.fail);
  await send('alice', '/anime');
  assert.deepEqual(sent, []);
  assert.equal(request.mock.callCount(), 0);
  const names = [];
  app.plugin(ctx => {
    ctx.set('chatgptBridge', { dataDir: root, registerImageCommand: spec => {
      names.push(spec.name);
      return () => {};
    } });
  });
  await app.lifecycle.flush();
  assert.deepEqual(names, []);
});
