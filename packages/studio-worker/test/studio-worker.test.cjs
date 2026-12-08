'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { setImmediate: settle, setTimeout: delay } = require('node:timers/promises');
const { App } = require('koishi');
const { StudioWorker } = require('../studio-worker.cjs');
const studioPlugin = require('../index.cjs');

test('studio retries interrupted jobs after a transient failure and resumes polling when the lease has expired', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-studio-recovery-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'studio-worker.json'), JSON.stringify({
    url: 'https://studio.example/api/studio/worker', key: 'studio_' + '1'.repeat(64),
  }));
  const task = { id: randomUUID(), lease: randomUUID() };
  const calls = [];
  const worker = new StudioWorker(root, { health: () => ({ online: true, busy: false }) },
    { info() {}, warn() {} }, { request: async (_, options) => {
      const body = JSON.parse(options.body);
      calls.push(body);
      if (body.action === 'fail') return new Response(null, { status: calls.length === 1 ? 503 : 409 });
      return Response.json({ job: null });
    } });
  t.after(() => worker.close());
  const dir = path.join(worker.root, task.id);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify(task));

  await worker.tick();
  assert.equal(fs.existsSync(dir), true);
  await worker.tick();
  assert.deepEqual(calls, [
    { ...task, action: 'fail', reason: 'interrupted' },
    { ...task, action: 'fail', reason: 'interrupted' },
    { action: 'poll', online: true, busy: false, claim: true },
  ]);
  assert.equal(fs.existsSync(dir), false);
});

test('studio leaves QQ queue priority and recovers completed images without resubmitting to ChatGPT', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-studio-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const url = 'https://studio.example/api/studio/worker';
  const key = 'studio_' + '1'.repeat(64);
  fs.writeFileSync(path.join(root, 'studio-worker.json'), JSON.stringify({ url, key }));
  const job = { id: randomUUID(), lease: randomUUID(), prompt: 'Green glass lamp', ratio: '3:4', style: '摄影' };
  const image = Buffer.from('decoded original image');
  let generated = 0;
  let busy = true;
  let claimed = false;
  let uploads = 0;
  const web = {
    health: () => ({ online: true, busy: false }),
    async run(task) {
      generated++;
      assert.match(task.input[0].text, /3:4/);
      assert.match(task.input[0].text, /Green glass lamp/);
      assert.equal(task.provider, 'chatgpt');
      fs.writeFileSync(path.join(task.dir, 'result-0.png'), image);
      fs.writeFileSync(path.join(task.dir, 'result.json'), JSON.stringify({
        id: task.id, provider: 'chatgpt', segments: [{ type: 'image', asset: 0, mime: 'image/png' }],
      }));
    },
  };
  const request = async (target, options) => {
    assert.equal(options.headers.Authorization, 'Bearer ' + key);
    if (target === url + '/result') {
      assert.equal(options.headers['X-Studio-Lease'], job.lease);
      assert.deepEqual(options.body, image);
      uploads++;
      return uploads === 1 ? new Response(null, { status: 503 }) : Response.json({ ok: true }, { status: 201 });
    }
    const body = JSON.parse(options.body);
    assert.equal(body.action, 'poll');
    if (busy) assert.equal(body.claim, false);
    if (body.claim && !claimed) { claimed = true; return Response.json({ job }); }
    return Response.json({ job: null });
  };
  const logger = { info() {}, warn() {} };
  const worker = new StudioWorker(root, web, logger, { request, otherWork: () => busy });
  await worker.tick();
  assert.equal(generated, 0);
  busy = false;
  await worker.tick();
  await settle();
  assert.equal(generated, 1);
  assert.equal(uploads, 1);
  worker.close();

  // Even a task with the same ID in the old, unscoped spool has no proven origin.
  const legacy = path.join(root, 'studio-jobs', job.id);
  fs.cpSync(path.join(worker.root, job.id), legacy, { recursive: true });
  const configPath = path.join(root, 'studio-worker.json');
  fs.writeFileSync(configPath, JSON.stringify({ url: 'https://other.example/api/studio/worker', key }));
  const otherCalls = [], warnings = [];
  const other = new StudioWorker(root, web, { info() {}, warn: message => warnings.push(message) }, { request: async (target, options) => {
    otherCalls.push([target, options.body]);
    return target.endsWith('/result') ? new Response(null, { status: 409 }) : Response.json({ job: null });
  } });
  await other.tick(); other.close();
  assert.deepEqual(otherCalls, [['https://other.example/api/studio/worker',
    JSON.stringify({ action: 'poll', online: true, busy: false, claim: true })]]);
  assert.deepEqual(fs.readFileSync(path.join(worker.root, job.id, 'result-0.png')), image);
  assert.deepEqual(fs.readFileSync(path.join(legacy, 'result-0.png')), image);
  assert.match(warnings.join('\n'), /旧版任务/);

  fs.writeFileSync(configPath, JSON.stringify({ url, key }));
  const restarted = new StudioWorker(root, web, logger, { request });
  await restarted.tick();
  assert.equal(generated, 1);
  assert.equal(uploads, 2);
  assert.equal(fs.readdirSync(restarted.root).length, 0);
  assert.equal(fs.existsSync(legacy), true);
  restarted.close();
});

test('studio isolates invalid leases and reports broken results without blocking healthy work or polling', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-studio-corrupt-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'studio-worker.json'), JSON.stringify({
    url: 'https://studio.example/api/studio/worker', key: 'studio_' + '1'.repeat(64),
  }));
  const calls = [], warnings = [];
  const worker = new StudioWorker(root, { health: () => ({ online: true }) },
    { info() {}, warn: value => warnings.push(value) }, { request: async (url, options) => {
      calls.push(url.endsWith('/result') ? { id: options.headers['X-Studio-Job'], image: options.body } : JSON.parse(options.body));
      return Response.json({ job: null });
    } });
  t.after(() => worker.close());
  function record() {
    const task = { id: randomUUID(), lease: randomUUID() };
    const dir = path.join(worker.root, task.id);
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify(task));
    return { task, dir };
  }
  const unknown = record(), missing = record(), broken = record(), healthy = record();
  fs.writeFileSync(path.join(unknown.dir, 'task.json'), '{');
  fs.writeFileSync(path.join(broken.dir, 'result.json'), '{');
  const image = Buffer.from('original');
  for (const { dir, task } of [healthy, missing]) {
    fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({
      id: task.id, provider: 'chatgpt', segments: [{ type: 'image', asset: 0, mime: 'image/png' }],
    }));
  }
  fs.writeFileSync(path.join(healthy.dir, 'result-0.png'), image);

  await worker.tick();
  for (const { task } of [missing, broken]) {
    assert.deepEqual(calls.find(call => call.id === task.id), { ...task, action: 'fail', reason: 'failed' });
  }
  assert.deepEqual(calls.find(call => call.id === healthy.task.id), { id: healthy.task.id, image });
  assert.equal(calls.some(call => call.id === unknown.task.id), false);
  assert.deepEqual(calls.at(-1), { action: 'poll', online: true, busy: false, claim: true });
  const files = fs.readdirSync(worker.root);
  assert.equal(files.length, 1);
  assert.equal(fs.readFileSync(path.join(worker.root, files[0], 'task.json'), 'utf8'), '{');
  assert.match(warnings.join('\n'), /隔离/);
  await worker.tick();
  assert.equal(calls.length, 5);
});

test('studio retains a temporarily unreadable result, polls normally, then returns the image once readable', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-studio-io-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'studio-worker.json'), JSON.stringify({
    url: 'https://studio.example/api/studio/worker', key: 'studio_' + '1'.repeat(64),
  }));
  const calls = [], warnings = [];
  const worker = new StudioWorker(root, { health: () => ({ online: true }) },
    { info() {}, warn: text => warnings.push(text) }, { request: async (url, options) => {
      calls.push(url.endsWith('/result') ? options.body : JSON.parse(options.body).action);
      return Response.json({ job: null });
    } });
  const task = { id: randomUUID(), lease: randomUUID() }, dir = path.join(worker.root, task.id);
  const file = path.join(dir, 'result-0.png'), image = Buffer.from('stored image');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'task.json'), JSON.stringify(task));
  fs.writeFileSync(path.join(dir, 'result.json'), JSON.stringify({
    id: task.id, provider: 'chatgpt', segments: [{ type: 'image', asset: 0, mime: 'image/png' }],
  }));
  fs.writeFileSync(file, image);
  const read = fs.readFileSync;
  const mock = t.mock.method(fs, 'readFileSync', (source, ...args) => {
    if (source === file) throw Object.assign(Error('busy'), { code: 'EBUSY' });
    return read(source, ...args);
  });
  await worker.tick(); await worker.tick();
  assert.deepEqual(calls, ['poll', 'poll']);
  assert.equal(warnings.length, 1);
  assert.equal(fs.existsSync(file), true);
  mock.mock.restore();
  await worker.tick();
  assert.deepEqual(calls, ['poll', 'poll', image, 'poll']);
  assert.equal(fs.existsSync(dir), false);
  worker.close();
});

test('standalone studio-worker Koishi plugin hot-binds ctx.chatgptBridge.web and accepts inline config', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'koishi-studio-plugin-'));
  const app = new App();
  app.baseDir = root;
  const polls = [];
  const studioUrl = 'https://studio.invalid/api/studio/worker';
  const fetchLocal = globalThis.fetch;
  t.mock.method(globalThis, 'fetch', (target, init) => {
    if (target !== studioUrl) return fetchLocal(target, init);
    polls.push(JSON.parse(init.body));
    return Promise.resolve(Response.json({ job: null }));
  });
  t.after(async () => {
    await app.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  app.plugin(studioPlugin, {
    dataDir: path.join(root, 'studio-data'),
    url: studioUrl,
    key: 'studio_' + 'a'.repeat(64),
    pollIntervalMs: 60000,
  });
  await app.start();
  await delay(20);
  // No polling until chatgptBridge service is provided.
  assert.equal(polls.length, 0);

  const bridgeFork = app.plugin(ctx => {
    ctx.set('chatgptBridge', {
      web: {
        health: () => ({ online: true, busy: false }),
        hasPendingWork: () => false,
        run: async () => [],
      },
    });
  });
  await app.lifecycle.flush();
  for (let i = 0; i < 40 && !polls.length; i++) await delay(10);
  assert.deepEqual(polls, [{ action: 'poll', online: true, busy: false, claim: true }]);
  await bridgeFork.dispose();
});
