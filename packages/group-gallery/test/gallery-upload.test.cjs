'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { setImmediate: settle } = require('node:timers/promises');
const { createHash } = require('node:crypto');
const { App } = require('koishi');
const plugin = require('../index.cjs');
const { GalleryUpload } = require('../gallery-upload.cjs');

test('queues only new ChatGPT output images for the configured QQ group and resumes after restart', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'koishi-gallery-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const groupId = 'group-a';
  const key = 'koishi_' + 'a'.repeat(64);
  const origin = 'https://gallery.example';
  const url = origin + '/api/koishi/publish';
  fs.writeFileSync(path.join(root, 'gallery-upload.json'), JSON.stringify({ groupId, key, url }));
  const dir = path.join(root, 'job');
  fs.mkdirSync(dir);
  const input = Buffer.from('qq attachment');
  const image = Buffer.from('generated result');
  fs.writeFileSync(path.join(dir, 'input-0.png'), input);
  fs.writeFileSync(path.join(dir, 'result-0.png'), image);
  const payload = { jobId: '0a1b2c3d4e5f', provider: 'chatgpt', conversation: 'qq:' + groupId,
    isDirect: false, platform: 'qq', channelId: groupId, files: [path.join(dir, 'result-0.png')] };
  const logger = { info() {}, warn() {} };
  const requests = [];
  const request = async (target, options) => {
    requests.push({ target, options });
    if (requests.length === 1) return new Response(null, { status: 503 });
    return Response.json({ url: origin + '/images/' + '0'.repeat(64) }, { status: 201 });
  };
  const first = new GalleryUpload(root, logger, { request });
  first.enqueue({ ...payload, isDirect: true });
  first.enqueue({ ...payload, channelId: 'wrong-group' });
  first.enqueue({ ...payload, platform: 'other' });
  first.enqueue({ ...payload, provider: 'gemini' });
  first.enqueue({ ...payload, conversation: 'qq:other' });
  first.enqueue({ ...payload, files: [path.join(dir, 'input-0.png'), 'result-0.png'] });
  await settle();
  assert.equal(requests.length, 0);

  first.enqueue(payload);
  await settle();
  assert.equal(requests.length, 1);
  assert.equal(fs.readdirSync(first.spool).length, 1);
  first.close();

  fs.rmSync(dir, { recursive: true });
  const restarted = new GalleryUpload(root, logger, { request });
  await restarted.flush();
  assert.equal(requests.length, 2);
  assert.equal(requests[1].target, url);
  assert.equal(requests[1].options.headers['X-Koishi-Group-Id'], groupId);
  assert.equal(requests[1].options.headers.Authorization, 'Bearer ' + key);
  assert.deepEqual(requests[1].options.body, image);
  assert.deepEqual(fs.readdirSync(restarted.spool), []);
  await restarted.flush();
  assert.equal(requests.length, 2);
  restarted.close();
});

test('standalone Koishi plugin drains the legacy outbox, accepts new events and disposes its listener', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'standalone-gallery-'));
  const app = new App();
  app.baseDir = root;
  t.after(async () => { await app.stop(); fs.rmSync(root, { recursive: true, force: true }); });

  const url = 'https://gallery.example/api/koishi/publish', groupId = 'group-a';
  const dest = createHash('sha256').update(JSON.stringify([url, groupId])).digest('hex');
  const spool = path.join(root, 'data', 'chatgpt-bridge', 'gallery-outbox', dest);
  fs.mkdirSync(spool, { recursive: true });
  fs.writeFileSync(path.join(spool, 'abcd00000001-result-0.jpg'), 'offline');
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (_url, { body }) => {
    sent.push(body.toString());
    return Response.json({ url: 'https://gallery.example/images/' + 'a'.repeat(64) }, { status: 201 });
  });
  const fork = app.plugin(plugin, { url, groupId, key: 'koishi_' + '1'.repeat(64) });
  await app.start();
  await settle();
  assert.deepEqual(sent, ['offline']);
  assert.deepEqual(fs.readdirSync(spool), []);

  const source = path.join(root, 'result-0.png');
  fs.writeFileSync(source, 'new');
  const event = { jobId: 'abcd00000002', provider: 'chatgpt', platform: 'qq', channelId: groupId,
    conversation: 'qq:' + groupId, isDirect: false, files: [source] };
  app.emit('chatgpt-bridge/generated-images', event);
  await settle();
  assert.deepEqual(sent, ['offline', 'new']);
  await fork.dispose();
  app.emit('chatgpt-bridge/generated-images', event);
  await settle();
  assert.deepEqual(sent, ['offline', 'new']);
  assert.deepEqual(fs.readdirSync(spool), []);
});

test('enqueuing during an active flush schedules an immediate follow-up and 401/403 rejections are quarantined', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'koishi-gallery-q-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const groupId = 'group-a', key = 'koishi_' + 'b'.repeat(64);
  const origin = 'https://gallery.example', url = origin + '/api/koishi/publish';
  const dir = path.join(root, 'job');
  fs.mkdirSync(dir);
  const f1 = path.join(dir, 'result-0.png'), f2 = path.join(dir, 'result-1.png'), f3 = path.join(dir, 'result-2.png');
  fs.writeFileSync(f1, 'one'); fs.writeFileSync(f2, 'two'); fs.writeFileSync(f3, 'bad');
  let releaseFirst;
  const holdFirst = new Promise(resolve => { releaseFirst = resolve; });
  const uploaded = [];
  let calls = 0;
  const request = async (_target, { body }) => {
    calls++;
    const text = body.toString();
    if (text === 'one') await holdFirst;
    if (text === 'bad') return new Response(null, { status: 403 });
    uploaded.push(text);
    return Response.json({ url: origin + '/images/' + 'c'.repeat(64) }, { status: 201 });
  };
  const gallery = new GalleryUpload(root, { info() {}, warn() {} }, { request, config: { url, groupId, key } });
  const base = { provider: 'chatgpt', conversation: 'qq:' + groupId, isDirect: false, platform: 'qq', channelId: groupId };
  gallery.enqueue({ ...base, jobId: 'aaaaaaaaaaaa', files: [f1] });
  await settle();
  // Enqueue second image while first upload is still running.
  gallery.enqueue({ ...base, jobId: 'bbbbbbbbbbbb', files: [f2] });
  releaseFirst();
  for (let i = 0; i < 20 && uploaded.length < 2; i++) await settle();
  assert.deepEqual(uploaded.sort(), ['one', 'two']);

  // Permanent 403 rejection is quarantined and not retried on subsequent flush().
  gallery.enqueue({ ...base, jobId: 'cccccccccccc', files: [f3] });
  for (let i = 0; i < 10 && gallery.quarantined.size === 0; i++) await settle();
  const after403 = calls;
  await gallery.flush();
  assert.equal(calls, after403, 'quarantined 403 file must not be retried');
  gallery.close();
});
