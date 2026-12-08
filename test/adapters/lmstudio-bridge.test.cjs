const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createClient } = require('koishi-plugin-lmstudio');
const { JobQueue } = require('../../src/core/queue.cjs');

async function fixture(t, handler, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lmstudio-test-'));
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const part of req) chunks.push(part);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    requests.push({ url: req.url, headers: req.headers, body });
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/api/v1/models') return res.end(JSON.stringify({ models: [{ key: 'local-chat',
      loaded_instances: [{ id: 'loaded-alias' }], capabilities: { vision: options.vision !== false } }] }));
    if (handler) return handler(req, res, body);
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'local-chat' }, { id: 'text-embedding-nomic' }] }));
    res.end(JSON.stringify({ choices: [{ message: { content: '本地回复' }, finish_reason: 'stop' }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const bridge = createClient({ root, baseUrl: `http://127.0.0.1:${server.address().port}/v1`, ...options });
  const job = (id, overrides = {}) => {
    const dir = path.join(root, 'jobs', id); fs.mkdirSync(dir, { recursive: true });
    return { id, dir, owner: 'alice', conversation: 'qq:alice', sessionId: 'abcd1234', model: 'local-chat',
      input: [{ type: 'text', text: '记住暗号 8427' }], ...overrides };
  };
  return { root, requests, bridge, job };
}

test('queue recovers an LM Studio receipt after restart without re-generating', async t => {
  const { bridge, requests, root } = await fixture(t);
  const queue = new JobQueue(path.join(root, 'jobs'), (j, signal) => bridge.run(j, { signal }));
  const { job } = queue.enqueue({ owner: 'alice', conversation: 'qq:alice', sessionId: 'abcd1234', backend: 'lmstudio', model: 'local-chat', segments: [{ type: 'text', text: '你好' }] });
  await queue.pump();
  job.status = 'running'; queue.save(job);
  const rebooted = new JobQueue(path.join(root, 'jobs'), () => { throw Error('must never re-submit'); });
  assert.equal(rebooted.jobs[0].status, 'ready');
  const restored = rebooted.find(job.id, job.owner, job.conversation);
  assert.deepEqual(restored.output, [{ type: 'text', text: '本地回复' }]);
  assert.equal(restored.model, 'local-chat');
  assert.equal(requests.length, 1);
});

test('createLMStudioProvider adapts chat()-only clients with image input, stateless groupFriend, desktop presets, and receipt recovery', async t => {
  const { createLMStudioProvider } = require('../../src/adapters/providers/lmstudio.cjs');
  const { createDesktopPresets } = require('../../src/core/desktop-presets.cjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lmstudio-chat-adapter-'));
  const presetDir = path.join(root, 'desktop-presets');
  fs.mkdirSync(presetDir, { recursive: true });
  fs.writeFileSync(path.join(presetDir, 'role.preset.json'), JSON.stringify({
    name: '故事助手',
    operation: { fields: [
      { key: 'llm.prediction.systemPrompt', value: '保持角色口吻' },
      { key: 'llm.prediction.temperature', value: 0.35 },
    ] },
  }));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const calls = [], progress = [];
  const chatClient = {
    models: async () => ['local-vision'],
    resolveModel: async selected => selected || 'local-vision',
    chat: async request => {
      calls.push(request);
      return { text: '已收到 ' + request.input.map(s => s.type).join('+'), truncated: false, model: request.model };
    },
  };
  const desktopPresets = createDesktopPresets();
  const provider = createLMStudioProvider({
    getLocal: () => chatClient,
    version: '0.6.0',
    desktopPresets: () => desktopPresets,
    maxImageBytes: 1024,
  });

  const jobDir = path.join(root, 'jobs');
  const queue = new JobQueue(jobDir, (j, signal) => provider.run(j, {
    chat: { backend: 'lmstudio', contexts: { local: { model: 'local-vision' } } },
    signal,
    remaining: () => 5000,
    onProgress: text => progress.push(text),
  }), async () => {}, { desktopPresets: () => desktopPresets });

  const img = path.join(root, 'sample.png');
  fs.writeFileSync(img, Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'));
  const preset = desktopPresets.read('lmstudio/故事助手', presetDir);
  const { job } = queue.enqueue({
    owner: 'alice', conversation: 'qq:alice', sessionId: 'sess-1', backend: 'lmstudio', model: 'local-vision',
    preset, segments: [{ type: 'text', text: '看看这张图' }, { type: 'image', file: img, ext: 'png', mime: 'image/png', size: 16 }],
  });
  await queue.pump();
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].conversation, ['alice', 'qq:alice', 'sess-1']);
  assert.equal(calls[0].preset.name, 'lmstudio/故事助手');
  assert.equal(calls[0].preset.request.temperature, 0.35);
  assert.equal(calls[0].input[0].text, '看看这张图');
  assert.ok(Buffer.isBuffer(calls[0].input[1].bytes));
  assert.deepEqual(progress, ['本地模型 local-vision 正在生成回复']);
  assert.equal(fs.readFileSync(path.join(job.dir, 'reply.md'), 'utf8'), '已收到 text+image');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(job.dir, 'result.json'), 'utf8')), {
    id: job.id,
    segments: [{ type: 'text', text: '已收到 text+image' }],
  });

  job.status = 'running';
  queue.save(job);
  const rebooted = new JobQueue(jobDir, () => { throw Error('must recover from result.json'); }, async () => {}, {
    desktopPresets: () => desktopPresets,
  });
  assert.equal(rebooted.jobs[0].status, 'ready');
  assert.deepEqual(rebooted.find(job.id, job.owner, job.conversation).output, [{ type: 'text', text: '已收到 text+image' }]);

  const { job: friendJob } = rebooted.enqueue({
    owner: 'room-1', conversation: 'qq:room-1', sessionId: 'gf-1', backend: 'lmstudio', model: 'local-vision',
    groupFriend: { key: 'room-1', epoch: 'e1', trigger: 'mention' },
    segments: [{ type: 'text', text: '群里打个招呼' }],
  });
  await provider.run(friendJob, { chat: { backend: 'lmstudio', contexts: { local: { model: 'local-vision' } } }, remaining: () => 5000 });
  assert.equal(calls[1].conversation, undefined);
});
