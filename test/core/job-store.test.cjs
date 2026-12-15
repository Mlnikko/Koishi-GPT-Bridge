'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { JobQueue, JOB_VERSION } = require('../../src/core/queue.cjs');

function fixture(t, count = 4) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'job-store-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const jobs = Array.from({ length: count }, (_, index) => {
    const id = index.toString(16).padStart(12, '0'), dir = path.join(root, id);
    const job = { version: JOB_VERSION, id, dir, owner: 'alice', conversation: 'qq:alice', sessionId: 's',
      messageId: 'm' + index, createdAt: Date.now() - 20 * 86400000 + index,
      status: 'ready', delivery: 'sent', mode: 'chat', input: [{ type: 'text', text: 'private input ' + index }],
      output: [{ type: 'text', text: 'private reply ' + index + 'x'.repeat(32768) }] };
    fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'job.json'), JSON.stringify(job));
    return job;
  });
  const open = options => new JobQueue(root, () => assert.fail('historical jobs must never generate'), undefined, options);
  return { root, jobs, open };
}
function trackBodies(t) {
  const reads = [], read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', function(file, ...args) {
    if (typeof file === 'string' && path.basename(file) === 'job.json') reads.push(file);
    return read.call(this, file, ...args);
  });
  return reads;
}

test('legacy jobs gain disposable summaries; subsequent startup and unauthorized lookups read no bodies', t => {
  const { jobs, open } = fixture(t);
  const first = open(); first.close();
  const reads = trackBodies(t), queue = open({ historyCacheSize: 2 });
  assert.equal(reads.length, 0);
  assert.equal(queue.jobs.length, jobs.length);
  assert.equal(queue.store.cache.size, 0);
  assert.ok(queue.jobs.every(entry => !Object.hasOwn(entry, 'input') && !Object.hasOwn(entry, 'output')));
  assert.equal(queue.find(jobs[0].id, 'bob', 'qq:alice'), undefined);
  assert.equal(queue.find(jobs[0].id, 'alice', 'qq:other'), undefined);
  assert.equal(reads.length, 0);
  const requested = queue.find(jobs[0].id, 'alice', 'qq:alice');
  assert.deepEqual(requested.output, jobs[0].output); assert.equal(reads.length, 1);
  assert.equal(queue.duplicate('alice', 'qq:alice', 'm0'), requested);
  assert.equal(reads.length, 1, 'repeated lookups reuse the bounded cache');
  for (let i = 1; i < jobs.length; i++) queue.find(jobs[i].id, 'alice', 'qq:alice');
  assert.ok(queue.store.cache.size <= 2);
  assert.equal(queue.find(undefined, 'alice', 'qq:alice', 's').id, jobs.at(-1).id);
  assert.deepEqual(queue.find(jobs[0].id, 'alice', 'qq:alice').input, jobs[0].input);
  assert.equal(reads.length, jobs.length + 1, 'evicted bodies are reloaded only when requested');
  queue.close();
});

test('summary corruption and externally changed job files fall back to authoritative data', t => {
  const { jobs, open } = fixture(t, 2); open().close();
  fs.writeFileSync(path.join(jobs[0].dir, 'summary.json'), '{invalid');
  jobs[1].owner = 'bob'; jobs[1].messageId = 'updated';
  fs.writeFileSync(path.join(jobs[1].dir, 'job.json'), JSON.stringify(jobs[1]));
  const reads = trackBodies(t), queue = open();
  assert.equal(reads.length, 2);
  assert.equal(queue.find(jobs[1].id, 'alice', 'qq:alice'), undefined);
  assert.deepEqual(queue.duplicate('bob', 'qq:alice', 'updated').output, jobs[1].output);
  queue.close(); reads.length = 0;
  open().close(); assert.equal(reads.length, 0, 'fallbacks rebuild usable summaries');
});

for (const mutation of [{ mode: 'unknown' }, { status: 'running' }, { owner: 'bob' }])
test('a damaged but parseable summary cannot change task state or ownership: '+JSON.stringify(mutation), t => {
  const { jobs, open } = fixture(t, 1); open().close();
  const file = path.join(jobs[0].dir, 'summary.json'), summary = JSON.parse(fs.readFileSync(file));
  Object.assign(summary.job, mutation); fs.writeFileSync(file, JSON.stringify(summary));
  const queue = open(), job = queue.find(jobs[0].id, 'alice', 'qq:alice');
  assert.equal(job.status, 'ready'); assert.equal(job.owner, 'alice'); assert.equal(job.mode, 'chat');
  assert.deepEqual(job.output, jobs[0].output); queue.close();
});

test('retention prunes historical metadata without hydrating prompts or replies', t => {
  const { jobs, open } = fixture(t); open().close();
  const reads = trackBodies(t), queue = open();
  assert.equal(queue.prune(7), jobs.length); assert.equal(reads.length, 0);
  assert.equal(queue.jobs.length, 0); assert.equal(queue.store.cache.size, 0);
  for (const job of jobs) assert.equal(fs.existsSync(job.dir), false);
  queue.close(); assert.equal(open().jobs.length, 0);
});

test('failed summary publication cannot fail a committed job or hide its newer state after restart', t => {
  const { jobs, open } = fixture(t, 1); open().close();
  const queue = open(), job = queue.find(jobs[0].id, 'alice', 'qq:alice');
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', function(from, to) {
    if (path.basename(to) === 'summary.json') throw Error('summary disk failure');
    return rename.call(this, from, to);
  });
  job.delivery = 'failed'; job.deliveryCursor = 2; queue.save(job); queue.close();
  const rebooted = open(), restored = rebooted.find(job.id, job.owner, job.conversation);
  assert.equal(restored.delivery, 'failed'); assert.equal(restored.deliveryCursor, 2);
  assert.ok(!fs.readdirSync(job.dir).some(file => file.endsWith('.tmp')));
  rebooted.close();
});

test('restarting an in-flight delivery keeps its confirmed cursor and releases retention protection', t => {
  const { jobs, open } = fixture(t, 1); const original = jobs[0];
  original.delivery = 'sending'; original.deliveryCursor = 1; original.finishedAt = original.createdAt;
  fs.writeFileSync(path.join(original.dir, 'job.json'), JSON.stringify(original));
  const queue = open(), job = queue.find(original.id, original.owner, original.conversation);
  assert.equal(job.status, 'ready'); assert.equal(job.delivery, 'failed'); assert.equal(job.deliveryCursor, 1);
  assert.match(job.deliveryError, /重启.*不确定/);
  assert.equal(queue.prune(7), 1); queue.close();
});

test('active generation and queued deliveries survive cache pressure and keep object identity', t => {
  const { jobs, open } = fixture(t, 3), queue = open({ historyCacheSize: 1 });
  const held = queue.find(jobs[0].id, 'alice', 'qq:alice'); held.delivery = 'sending'; queue.save(held);
  for (const job of jobs.slice(1)) queue.find(job.id, 'alice', 'qq:alice');
  assert.equal(queue.find(held.id, 'alice', 'qq:alice'), held);
  held.delivery = 'sent'; queue.save(held);
  assert.ok(queue.store.cache.size <= 1); queue.close();
});

test('a finished job awaiting its notification stays pinned until the callback completes', async t => {
  const { root, jobs } = fixture(t, 3);
  let release; const held = new Promise(resolve => { release = resolve; });
  const queue = new JobQueue(root, async () => [{ type: 'text', text: 'answer' }],
    async job => { if (job.status === 'ready') await held; }, { historyCacheSize: 1 });
  const { job } = queue.enqueue({ owner: 'alice', conversation: 'qq:alice', messageId: 'new',
    segments: [{ type: 'text', text: 'new prompt' }] });
  const pumping = queue.pump();
  try {
    await new Promise(setImmediate);
    assert.equal(job.status, 'ready'); assert.equal(queue.active.size, 0);
    for (const old of jobs) queue.find(old.id, old.owner, old.conversation);
    assert.equal(queue.find(job.id, job.owner, job.conversation), job);
  } finally { release(); await pumping; queue.close(); }
  assert.equal(queue.store.pins.size, 0); assert.ok(queue.store.cache.size <= 1);
});
