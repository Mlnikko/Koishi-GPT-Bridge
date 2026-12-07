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
