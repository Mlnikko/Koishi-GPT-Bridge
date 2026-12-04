'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setImmediate: settle } = require('node:timers/promises');
const { App, Bot } = require('koishi');
const gallery = require('../../packages/group-gallery');
const { publishGeneratedImages } = require('../../src/app/generated-images.cjs');

test('generated image event carries only ready result paths and preserves the Koishi session filter', () => {
  const events = [], warnings = [];
  const ctx = { emit: (...args) => events.push(args), logger: () => ({ warn: warning => warnings.push(warning) }) };
  const dir = path.resolve('fixtures/example-job');
  const session = { platform: 'qq', channelId: 'group-a', isDirect: false };
  const job = { id: '0a1b2c3d4e5f', status: 'ready', dir, conversation: 'qq:group-a',
    input: [{ type: 'image', asset: 1 }], output: [{ type: 'text', text: 'private' },
      { type: 'image', asset: -1 }, { type: 'image', asset: 2, webReference: true },
      { type: 'image', asset: 0 }, { type: 'image', asset: 1, mime: 'image/jpeg' }] };
  publishGeneratedImages(ctx, { ...job, status: 'failed' }, session);
  publishGeneratedImages(ctx, { ...job, output: [{ type: 'text', text: 'private' }] }, session);
  assert.deepEqual(events, []);
  publishGeneratedImages(ctx, job, session);
  assert.deepEqual(events, [[session, 'chatgpt-bridge/generated-images', {
    jobId: job.id, provider: 'chatgpt', conversation: 'qq:group-a', platform: 'qq', channelId: 'group-a',
    isDirect: false, files: [path.join(dir, 'result-0.png'), path.join(dir, 'result-1.jpg')],
  }]]);
  assert.equal(warnings.length, 1);
  ctx.emit = () => { throw Error('listener failed'); };
  assert.doesNotThrow(() => publishGeneratedImages(ctx, job, session));
});

test('a gallery installed on a filtered Koishi context accepts only matching bridge sessions', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'scoped-gallery-'));
  const app = new App();
  class QQBot extends Bot {
    async start() { this.online(); }
    async stop() {}
  }
  let bot;
  const botFork = app.plugin(ctx => {
    bot = new QQBot(ctx, {}, 'qq');
    bot.user = { id: 'gallery-bot' };
  });
  t.after(async () => { await botFork.dispose(); await app.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    sent.push(options.body.toString());
    return Response.json({ url: 'https://gallery.example/images/' + '0'.repeat(64) }, { status: 201 });
  });
  app.user('alice').plugin(gallery, { dataDir: root, url: 'https://gallery.example/api/koishi/publish',
    groupId: 'group-a', key: 'koishi_' + 'a'.repeat(64) });
  await app.start();
  const session = userId => bot.session({ type: 'message', user: { id: userId },
    channel: { id: 'group-a', type: 0 }, guild: { id: 'group-a' }, message: { id: 'm1' } });
  fs.writeFileSync(path.join(root, 'result-0.png'), 'allowed');
  const job = { id: 'a00000000001', status: 'ready', dir: root, conversation: 'qq:group-a', output: [{ type: 'image', asset: 0 }] };
  publishGeneratedImages(app, job, session('bob'));
  await settle();
  assert.deepEqual(sent, []);
  publishGeneratedImages(app, job, session('alice'));
  await settle();
  assert.deepEqual(sent, ['allowed']);
});
