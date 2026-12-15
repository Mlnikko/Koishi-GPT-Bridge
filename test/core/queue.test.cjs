const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { JobQueue, JOB_VERSION } = require('../../src/core/queue.cjs');
const root = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-queue-test-'));
const input = id => ({ owner: 'alice', conversation: 'qq:alice', messageId: id, segments: [{ type: 'text', text: 'a cat' }] });
const fullJob = (queue, index = 0) => {
  const entry = queue.jobs[index];
  return queue.find(entry.id, entry.owner, entry.conversation);
};

test('同一真实目录只能有一个活动队列，初始化失败后可以重试', t => {
  const dir = root(), alias = path.join(dir, 'alias');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.symlinkSync(dir, alias, 'junction');
  const open = () => new JobQueue(alias, () => assert.fail('must not submit'));
  const first = new JobQueue(dir, () => assert.fail('must not submit'));
  const job = first.enqueue(input('one')).job;
  assert.throws(open, /任务目录正在使用/);
  assert.equal(first.find(job.id, job.owner, job.conversation).status, 'queued');
  first.close();
  const read = t.mock.method(fs, 'readdirSync', () => { throw Error('read failed'); });
  assert.throws(open, /read failed/);
  read.mock.restore();
  const reloaded = open();
  assert.equal(reloaded.jobs[0].status, 'interrupted');
  reloaded.close();
});

test('web skill snapshots survive edits, deduplication and restart without touching user input', () => {
  const { parseSkill } = require('../../src/core/skills.cjs');
  const dir = root(), q = new JobQueue(dir, () => assert.fail('must not submit'));
  const skill = parseSkill('---\nname: summarize\ndescription: 整理\n---\n原始技能指令', 'summarize');
  assert.throws(() => q.enqueue({ ...input('bad'), skill: { ...skill, instructions: 'tampered' } }), /快照/);
  assert.throws(() => q.enqueue({ ...input('gemini'), skill, provider: 'gemini' }), /不支持.*技能/);
  const first = q.enqueue({ ...input('web'), skill, mode: 'chat', reasoningEffort: 'high', webModel: 'auto' }).job;
  assert.equal(first.mode, 'chat');
  assert.equal(first.webModel, 'auto');
  assert.equal(first.reasoningEffort, 'high');
  skill.instructions = 'changed';
  assert.equal(first.skill.instructions, '原始技能指令');
  assert.equal(q.enqueue({ ...input('web'), skill }).job, first);
  assert.equal(first.input[0].text, 'a cat');
  q.close();
  const restored = new JobQueue(dir, () => assert.fail('must not submit'));
  assert.equal(restored.jobs.length, 1);
  assert.ok(restored.jobs.every((entry, index) => fullJob(restored, index).skill.instructions === '原始技能指令' && entry.status === 'interrupted'));
  restored.close();
});
for (const [ext, bytes] of [
  ['png', require('../../scripts/vision-fixture.cjs').visionPng({ width: 32, height: 32 })],
  ['gif', require('../helpers/media.cjs').animatedGif()],
  ['jpg', Buffer.concat([Buffer.from('ffd8ff','hex'), Buffer.alloc(61)])],
  ['webp', Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(52)])],
]) test('restart recovers committed ' + ext + ' bytes with the correct MIME and no regeneration', async () => {
  const dir=root(),q=new JobQueue(dir,()=>assert.fail('must not resubmit'));
  const j=q.enqueue(input('media-receipt')).job;j.status='running';q.save(j);
  fs.writeFileSync(path.join(j.dir,'result-0.'+ext),bytes);
  fs.writeFileSync(path.join(j.dir,'result.json'),JSON.stringify({id:j.id,segments:[{type:'image',asset:0}]}));
  q.close();
  const recovered=new JobQueue(dir,()=>assert.fail('must not resubmit'));
  assert.equal(recovered.jobs[0].status,'ready');
  assert.equal(fullJob(recovered).output[0].mime,{'png':'image/png','gif':'image/gif','jpg':'image/jpeg','webp':'image/webp'}[ext]);
  assert.deepEqual(fs.readFileSync(path.join(j.dir,'result-0.'+ext)),bytes);
  await recovered.pump();recovered.close();
});

for (const fault of ['missing','wrong-format','ambiguous','symlink'])
test('an incomplete or ambiguous media receipt remains interrupted: ' + fault, () => {
  const dir=root(),q=new JobQueue(dir,()=>assert.fail('must not resubmit'));
  const j=q.enqueue(input('invalid-receipt')).job;j.status='running';q.save(j);
  const bytes=require('../helpers/media.cjs').animatedGif();
  if(fault==='wrong-format')fs.writeFileSync(path.join(j.dir,'result-0.png'),bytes);
  if(fault==='ambiguous'){
    fs.writeFileSync(path.join(j.dir,'result-0.gif'),bytes);
    fs.writeFileSync(path.join(j.dir,'result-0.png'),require('../../scripts/vision-fixture.cjs').visionPng());
  }
  if(fault==='symlink'){
    fs.writeFileSync(path.join(dir,'outside.gif'),bytes);
    fs.symlinkSync(path.join(dir,'outside.gif'),path.join(j.dir,'result-0.gif'));
  }
  fs.writeFileSync(path.join(j.dir,'result.json'),JSON.stringify({id:j.id,segments:[{type:'image',asset:0}]}));
  q.close();
  const recovered=new JobQueue(dir,()=>assert.fail('must not resubmit'));
  assert.equal(recovered.jobs[0].status,'interrupted');
});
test('queued reasoning is validated and retained across restarts and duplicate messages', () => {
  const dir = root(), q = new JobQueue(dir, async () => {});
  assert.throws(() => q.enqueue({ ...input('invalid'), reasoningEffort: 'unknown' }), /用法/);
  assert.equal(q.jobs.length, 0); assert.deepEqual(fs.readdirSync(dir), []);
  const first = q.enqueue({ ...input('m1'), reasoningEffort: '高' }).job;
  assert.equal(first.reasoningEffort, 'high');
  const duplicate = q.enqueue({ ...input('m1'), reasoningEffort: 'pro' });
  assert.equal(duplicate.job.reasoningEffort, 'high'); assert.equal(duplicate.duplicate, true);
  q.close();
  const recovered = new JobQueue(dir, () => assert.fail('must not resubmit'));
  assert.equal(fullJob(recovered).reasoningEffort, 'high');
});

test('restart recovers an acknowledged structured result without resubmitting', () => {
  const dir = root(), q = new JobQueue(dir, async () => {});
  const j = q.enqueue(input('receipt')).job;
  j.status = 'running'; q.save(j);
  const segments = [{ type: 'text', text: 'already generated' }];
  fs.writeFileSync(path.join(j.dir, 'result.json'), JSON.stringify({ id: j.id, segments }));
  q.close();
  const recovered = new JobQueue(dir, () => assert.fail('must not resubmit'));
  assert.equal(recovered.jobs[0].status, 'ready');
  assert.deepEqual(fullJob(recovered).output, segments);
});

test('a recovery write failure keeps the collected reply visible and deduplicated until it can be committed', async t => {
  const dir = root();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let generations = 0;
  const open = () => new JobQueue(dir, async () => { generations++; }, undefined, { historyCacheSize: 1 });
  const original = open(), message = input('redelivered');
  const job = original.enqueue(message).job, file = path.join(job.dir, 'job.json');
  const segments = [{ type: 'text', text: '已生成的回答' }];
  fs.writeFileSync(path.join(job.dir, 'result.json'), JSON.stringify({ id: job.id, segments }));
  const old = original.enqueue(input('prunable')).job;
  old.status = 'ready'; old.finishedAt = Date.now() - 10 * 86400000; original.save(old);
  original.close();

  const rename = fs.renameSync;
  let blocked = true, failures = 0;
  t.mock.method(fs, 'renameSync', function (from, to) {
    if (blocked && to === file) { failures++; throw Object.assign(Error('file busy'), { code: 'EBUSY' }); }
    return rename(from, to);
  });
  const queue = open();
  t.after(() => queue.close());
  assert.equal(failures, 1);
  queue.find(old.id, old.owner, old.conversation);
  assert.equal(queue.prune(1), 1);
  const { job: duplicate, duplicate: repeated } = queue.enqueue(message);
  assert.equal(repeated, true); assert.equal(duplicate.id, job.id);
  assert.equal(duplicate.status, 'ready'); assert.deepEqual(duplicate.output, segments);
  assert.equal(JSON.parse(fs.readFileSync(file)).status, 'queued');
  assert.equal(queue.pendingJobs.size, 0);
  await queue.pump();
  assert.equal(generations, 0); assert.deepEqual(fs.readdirSync(dir), [job.id]);

  blocked = false;
  assert.equal(queue.find(job.id, job.owner, job.conversation), duplicate);
  assert.equal(JSON.parse(fs.readFileSync(file)).status, 'ready');
  queue.close();
  const restarted = open();
  assert.deepEqual(restarted.duplicate(job.owner, job.conversation, job.messageId).output, segments);
  restarted.close();
});

test('a temporarily unreadable body is recovered on lookup without requeueing its incoming message', async t => {
  const dir = root();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const original = new JobQueue(dir, () => assert.fail('must not generate'));
  const message = input('blocked-read'), job = original.enqueue(message).job;
  original.close();
  const file = path.join(job.dir, 'job.json'), read = fs.readFileSync;
  let blocked = true;
  t.mock.method(fs, 'readFileSync', function (name, ...args) {
    if (name === file && blocked) throw Error('read failed');
    return read(name, ...args);
  });
  const queue = new JobQueue(dir, () => assert.fail('must not generate'));
  t.after(() => queue.close());
  assert.throws(() => queue.enqueue(message), /read failed/);
  assert.equal(queue.jobs.length, 1);
  blocked = false;
  const seen = queue.enqueue(message);
  assert.equal(seen.duplicate, true); assert.equal(seen.job.status, 'interrupted');
  assert.equal(queue.pendingJobs.size, 0); await queue.pump();
});

test('image job recovery retains its draw key and requires an actual collected image', () => {
  const dir = root(), initial = new JobQueue(dir, () => assert.fail('must not submit'));
  const text = { type: 'text', text: '图片说明' };
  const image = { type: 'image', asset: 0, mime: 'image/gif' };
  const imageCaption = '博丽灵梦 · 《东方 Project》';
  const good = initial.enqueue({ ...input('coser-with-image'), imageCaption }).job;
  const bad = initial.enqueue({ ...input('coser-no-image'), imageCaption }).job;
  fs.writeFileSync(path.join(good.dir, 'result-0.gif'), require('../helpers/media.cjs').animatedGif());
  const reference = { ...image, webReference: true };
  fs.writeFileSync(path.join(bad.dir, 'result-0.gif'), require('../helpers/media.cjs').animatedGif());
  for (const [job, segments] of [[good, [text, image]], [bad, [text, reference]]]) {
    fs.writeFileSync(path.join(job.dir, 'result.json'), JSON.stringify({ id: job.id, provider: 'chatgpt', segments }));
  }
  initial.close();
  const recovered = new JobQueue(dir, () => assert.fail('must not resubmit'));
  try {
    assert.ok(recovered.jobs.every(record => record.imageCaption === imageCaption));
    const ready = recovered.duplicate('alice', 'qq:alice', good.messageId);
    assert.deepEqual(ready.output, [image]);
    assert.equal(ready.imageCaption, imageCaption);
    const failed = recovered.duplicate('alice', 'qq:alice', bad.messageId);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.errorCode, 'no_image');
  } finally { recovered.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('reopening an in-flight image delivery preserves the QQ acknowledgement boundary', t => {
  const dir = root();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const original = new JobQueue(dir, () => assert.fail('must not generate'));
  const imageCaption = '博丽灵梦 · 《东方 Project》';
  for (const cursor of [0, 1]) {
    const job = original.enqueue({ ...input('image-' + cursor), imageCaption }).job;
    Object.assign(job, { status: 'ready', delivery: 'sending', deliveryCursor: cursor,
      deliveryPlan: [{ type: 'image', asset: 0, caption: imageCaption }] });
    original.save(job);
  }
  original.close();
  const recovered = new JobQueue(dir, () => assert.fail('must not generate'));
  t.after(() => recovered.close());
  const unconfirmed = recovered.duplicate('alice', 'qq:alice', 'image-0');
  assert.equal(unconfirmed.delivery, 'failed');
  assert.equal(unconfirmed.deliveryErrorCode, 'delivery_uncertain');
  const confirmed = recovered.duplicate('alice', 'qq:alice', 'image-1');
  assert.equal(confirmed.delivery, 'sent');
  assert.equal(confirmed.deliveryCursor, 1);
});

test('ordinary deliveries recover the full confirmed plan and resume partial or unknown plans conservatively', t => {
  const dir = root();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const original = new JobQueue(dir, () => assert.fail('must not generate'));
  const plan = [{ type: 'text', text: 'one' }, { type: 'text', text: 'two' }];
  for (const [id, delivery, cursor, deliveryPlan] of [
    ['partial', 'sending', 1, plan], ['complete', 'sending', 2, plan],
    ['old-failure', 'failed', 2, plan], ['unknown', 'sending', 2, undefined],
  ]) {
    const job = original.enqueue(input(id)).job;
    Object.assign(job, { status: 'ready', output: plan, delivery, deliveryPlan, deliveryCursor: cursor,
      deliveryError: 'previous failure' });
    original.save(job);
  }
  original.close();
  const queue = new JobQueue(dir, () => assert.fail('must not generate'));
  t.after(() => queue.close());
  for (const id of ['complete', 'old-failure']) {
    const job = queue.duplicate('alice', 'qq:alice', id);
    assert.equal(job.delivery, 'sent'); assert.equal(job.deliveryCursor, 2);
    assert.ok(job.deliveredAt); assert.equal(job.deliveryError, undefined);
    assert.equal(JSON.parse(fs.readFileSync(path.join(job.dir, 'job.json'))).delivery, 'sent');
  }
  for (const [id, cursor] of [['partial', 1], ['unknown', 2]]) {
    const job = queue.duplicate('alice', 'qq:alice', id);
    assert.equal(job.delivery, 'failed'); assert.equal(job.deliveryCursor, cursor);
    assert.match(job.deliveryError, /未确认/);
  }
});

test('a failing notification does not prevent submission or block the next task', async () => {
  let runs = 0;
  const q = new JobQueue(root(), async () => { runs++; return [{ type: 'text', text: 'ok' }]; }, async () => { throw Error('notification failed'); });
  q.enqueue(input('a')); q.enqueue(input('b'));
  await q.pump(); await new Promise(setImmediate); await new Promise(setImmediate);
  assert.equal(runs, 2); assert.equal(q.active.size, 0); q.close();
});

test('slow final delivery releases the execution slot without allowing simultaneous generation',async()=>{
 let finishDelivery,finishSecond;
 const held=new Promise(resolve=>{finishDelivery=resolve;}),secondHeld=new Promise(resolve=>{finishSecond=resolve;});const runs=[];
 const q=new JobQueue(root(),async job=>{runs.push(job.messageId);if(job.messageId==='second')await secondHeld;return [{type:'text',text:'ok'}];},
  async job=>{if(job.messageId==='first'&&job.status==='ready')await held;});
 q.enqueue(input('first'));q.enqueue(input('second'));q.enqueue(input('third'));
 const first=q.pump();await new Promise(setImmediate);await new Promise(setImmediate);
 const whileDelivering=[...runs];finishDelivery();await first;await new Promise(setImmediate);
 const secondStillActive=q.active.get('chatgpt')?.job.messageId;await q.pump();const beforeRelease=[...runs];
 finishSecond();await new Promise(setImmediate);await new Promise(setImmediate);q.close();
 assert.deepEqual(whileDelivering,['first','second']);
 assert.equal(secondStillActive,'second');assert.deepEqual(beforeRelease,['first','second']);
 assert.deepEqual(runs,['first','second','third']);
});

test('a save failure releases the active slot and does not submit untracked work', async () => {
  let runs = 0;
  const q = new JobQueue(root(), async () => { runs++; });
  const j = q.enqueue(input('a')).job;
  q.save = () => { throw Error('disk full'); };
  await q.pump(); q.close();
  assert.equal(runs, 0); assert.equal(q.active.size, 0);
  assert.equal(j.status, 'failed'); assert.match(j.persistenceError, /disk full/);
});

for (const failedWrite of ['running', 'ready'])
test('a recovered ' + failedWrite + ' write notifies the committed final state once', async t => {
  const dir = root(), notifications = [];
  let runs = 0;
  const q = new JobQueue(dir, async () => {
    runs++;
    return [{ type: 'text', text: '答复' }];
  }, async job => {
    const committed = JSON.parse(fs.readFileSync(path.join(job.dir, 'job.json'), 'utf8'));
    notifications.push([job.status, committed.status, q.active.get('chatgpt')?.job === job]);
  });
  t.after(() => { q.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const { job } = q.enqueue(input('transient-write'));
  const rename = fs.renameSync;
  let failed = false;
  t.mock.method(fs, 'renameSync', function (from, to) {
    if (!failed && to === path.join(job.dir, 'job.json') && job.status === failedWrite) {
      failed = true;
      throw Error('temporary write failure');
    }
    return rename(from, to);
  });
  await q.pump();
  assert.equal(failed, true);
  assert.equal(runs, failedWrite === 'running' ? 0 : 1);
  assert.deepEqual(notifications, failedWrite === 'running'
    ? [['failed', 'failed', false]]
    : [['running', 'running', true], ['ready', 'ready', false]]);
});

test('duplicate incoming message does not enqueue another job; owner and chat are isolated', () => {
  const q = new JobQueue(root(), async () => {});
  const a = q.enqueue(input('m1')); const b = q.enqueue(input('m1'));
  assert.equal(a.job.id, b.job.id); assert.equal(b.duplicate, true); assert.equal(q.jobs.length, 1);
  assert.equal(q.find(a.job.id, 'bob', 'qq:alice'), undefined);
  assert.equal(q.find(a.job.id, 'alice', 'qq:group'), undefined);
});
test('only one job runs at a time; cancellation waits for the current one to finish', async () => {
  let finish, starts = 0;
  const q = new JobQueue(root(), async () => { starts++; await new Promise(r => { finish = r; }); return [{ type: 'text', text: 'ok' }]; });
  const a = q.enqueue(input('m1')).job; const b = q.enqueue(input('m2')).job;
  const active = q.pump(); await new Promise(setImmediate);
  await q.pump(); assert.equal(starts, 1);
  q.cancel(a); assert.equal(starts, 1); assert.equal(b.status, 'queued');
  finish(); await active; await new Promise(setImmediate);
  assert.equal(a.status, 'cancelled'); assert.equal(starts, 2);
  finish(); await new Promise(setImmediate); q.close();
});
test('a finished job keeps its reply for replay', async () => {
  const q = new JobQueue(root(), async () => [{ type: 'text', text: '答复' }, { type: 'image', asset: 0 }]);
  const job = q.enqueue(input('m1')).job;
  await q.pump();
  assert.equal(job.status, 'ready');
  assert.deepEqual(job.output, [{ type: 'text', text: '答复' }, { type: 'image', asset: 0 }]);
  q.close();
});
test('restart marks uncertain tasks interrupted and preserves completed replies', () => {
  const dir = root(); const q = new JobQueue(dir, async () => {});
  const a = q.enqueue(input('m1')).job; a.status = 'running'; q.save(a);
  const b = q.enqueue(input('m2')).job; b.status = 'ready'; b.delivery = 'failed'; q.save(b);
  q.close();
  const recovered = new JobQueue(dir, async () => { throw Error('must not run'); });
  assert.equal(recovered.find(a.id,'alice','qq:alice').status, 'interrupted');
  assert.equal(recovered.find(b.id,'alice','qq:alice').status, 'ready');
});
test('unreadable or unsupported historical job directories are neither loaded nor deleted', () => {
  // 旧版生图任务或已移除模式（如 mode: 'local'）的目录不加载、不删盘，避免阻塞启动。
  const dir = root();
  const legacyImage = path.join(dir, 'aaaaaaaaaaaa');
  fs.mkdirSync(legacyImage);
  fs.writeFileSync(path.join(legacyImage, 'job.json'), JSON.stringify({
    id: 'aaaaaaaaaaaa', owner: 'alice', conversation: 'qq:alice', status: 'ready', prompt: 'a cat', kind: 'image',
  }));
  const legacyLocal = path.join(dir, 'bbbbbbbbbbbb');
  fs.mkdirSync(legacyLocal);
  fs.writeFileSync(path.join(legacyLocal, 'job.json'), JSON.stringify({
    version: JOB_VERSION, id: 'bbbbbbbbbbbb', owner: 'alice', conversation: 'qq:alice',
    createdAt: 1, status: 'ready', delivery: 'sent', mode: 'local', provider: 'lmstudio',
    input: [{ type: 'text', text: 'hi' }],
  }));
  const q = new JobQueue(dir, async () => {});
  assert.deepEqual(q.jobs, []);
  assert.equal(fs.existsSync(path.join(legacyImage, 'job.json')), true);
  assert.equal(fs.existsSync(path.join(legacyLocal, 'job.json')), true);
});
test('tasks remain bound to original conversation and default lookup follows selected conversation', () => {
  const q = new JobQueue(root(), async () => {});
  const a = q.enqueue({ ...input('m1'), sessionId: 'chat-a' }).job;
  q.enqueue({ ...input('m2'), sessionId: 'chat-b' });
  assert.equal(q.find(undefined, 'alice', 'qq:alice', 'chat-a').id, a.id);
  assert.equal(q.find(a.id, 'alice', 'qq:alice', 'chat-b').id, a.id);
  assert.equal(q.find(undefined, 'alice', 'qq:alice', 'empty'), undefined);
});
test('staged reference images move into the job directory and survive a restart', () => {
  const dir = root(), staging = fs.mkdtempSync(path.join(os.tmpdir(), 'stage-'));
  const staged = path.join(staging, 'image-abcd1234.png');
  fs.writeFileSync(staged, Buffer.alloc(200));
  const q = new JobQueue(dir, async () => {});
  const { job } = q.enqueue({ ...input('m1'), segments: [
    { type: 'text', text: '改成夜晚' },
    { type: 'image', file: staged, ext: 'png', mime: 'image/png', size: 200 },
  ] });
  assert.equal(job.version, JOB_VERSION);
  assert.deepEqual(job.input, [
    { type: 'text', text: '改成夜晚' },
    { type: 'image', file: 'input-0.png', mime: 'image/png', size: 200 },
  ]);
  assert.equal(fs.existsSync(path.join(job.dir, 'input-0.png')), true);
  // The staging copy is consumed, so nothing is left behind to leak or duplicate.
  assert.equal(fs.existsSync(staged), false);
  q.close();
  const recovered = new JobQueue(dir, async () => {});
  assert.deepEqual(recovered.find(job.id, 'alice', 'qq:alice').input, job.input);
});
test('a colliding task directory retains its original files', t => {
  const dir = root(), q = new JobQueue(dir, () => assert.fail('must not submit'));
  t.after(() => { q.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const mkdir = fs.mkdirSync;
  let existingFile;
  t.mock.method(fs, 'mkdirSync', (target, options) => {
    if (path.dirname(target) === dir && !existingFile) {
      mkdir(target, options);
      existingFile = path.join(target, 'job.json');
      fs.writeFileSync(existingFile, 'existing task');
    }
    return mkdir(target, options);
  });
  assert.throws(() => q.enqueue(input('collision')), { code: 'EEXIST' });
  assert.equal(fs.readFileSync(existingFile, 'utf8'), 'existing task');
  assert.equal(q.jobs.length, 0);
});
test('an empty message or too many images is rejected without leaving a job directory', () => {
  const dir = root();
  const q = new JobQueue(dir, async () => {});
  assert.throws(() => q.enqueue({ ...input('m1'), segments: [] }), /既没有文字也没有图片/);
  assert.throws(() => q.enqueue({ ...input('m2'), segments: [{ type: 'text', text: '   ' }] }), /既没有文字也没有图片/);
  assert.throws(() => q.enqueue({ ...input('m3'), segments: [{ type: 'text', text: 'x'.repeat(1501) }] }), /文字最多 1500 字/);
  const many = Array.from({ length: 3 }, () => ({ type: 'image', file: '/nope/a.png', ext: 'png', mime: 'image/png', size: 1 }));
  assert.throws(() => q.enqueue({ ...input('m4'), segments: many }), /一次最多发送 2 张图片/);
  assert.deepEqual(fs.readdirSync(dir), []);
});
test('retention pruning is off by default and never touches fresh or pending jobs', () => {
  const dir = root();
  const q = new JobQueue(dir, async () => {});
  const stale = q.enqueue(input('m1')).job;
  stale.status = 'ready'; stale.finishedAt = Date.now() - 10 * 86400000; q.save(stale);
  const fresh = q.enqueue(input('m2')).job;
  fresh.status = 'ready'; fresh.finishedAt = Date.now(); q.save(fresh);
  const pending = q.enqueue(input('m3')).job;
  assert.equal(q.prune(0), 0, '未配置保留天数时不应删除任何东西');
  assert.equal(fs.existsSync(stale.dir), true);
  assert.equal(q.prune(7), 1);
  assert.equal(fs.existsSync(stale.dir), false);
  assert.equal(q.find(stale.id, 'alice', 'qq:alice'), undefined);
  assert.equal(fs.existsSync(fresh.dir), true);
  assert.equal(fs.existsSync(pending.dir), true, '排队中的任务即使很旧也不能删');
});

test('enqueue atomically rejects a second pending message in the same session', () => {
  const q = new JobQueue(root(), async () => {});
  const first = q.enqueue({ ...input('m1'), sessionId: 'same' }).job;
  assert.throws(() => q.enqueue({ ...input('m2'), sessionId: 'same' }), /仍在处理上一条/);
  assert.equal(q.enqueue({ ...input('m1'), sessionId: 'same' }).duplicate, true);
  q.cancel(first);
  assert.ok(first.finishedAt);
  assert.ok(q.enqueue({ ...input('m2'), sessionId: 'same' }).job);
});

test('restart preserves terminal retention timestamps and chronological history', () => {
  const dir = root();
  const q = new JobQueue(dir, async () => {});
  for (let index = 0; index < 4; index++) {
    const job = q.enqueue(input(`old-${index}`)).job;
    job.status = 'failed';
    job.createdAt = Date.now() - (20 - index) * 86400000;
    job.updatedAt = job.createdAt;
    fs.writeFileSync(path.join(job.dir, 'job.json'), JSON.stringify(job));
  }
  q.close();
  const restored = new JobQueue(dir, async () => {});
  assert.deepEqual(restored.jobs.map(j => j.messageId), ['old-0', 'old-1', 'old-2', 'old-3']);
  assert.equal(restored.prune(7), 4);
});

test('messages without platform IDs are not mistaken for duplicates', async () => {
  const q = new JobQueue(root(), async () => []);
  q.enqueue(input(undefined));
  q.enqueue(input(undefined));
  assert.equal(q.jobs.length, 2);
  q.close();
});

test('latest and duplicate indexes rebuild after retention pruning and preserve owner isolation',()=>{
 const q=new JobQueue(root(),()=>assert.fail('must not run'));
 const first=q.enqueue({...input('m1'),sessionId:'same'}).job;first.status='ready';q.save(first);
 const second=q.enqueue({...input('m2'),sessionId:'same'}).job;second.status='ready';q.save(second);
 assert.equal(q.find(undefined,'alice','qq:alice','same').id,second.id);
 assert.equal(q.duplicate('bob','qq:alice','m2'),undefined);
 second.finishedAt=Date.now()-10*86400000;q.save(second);
 assert.equal(q.prune(7),1);assert.equal(q.find(undefined,'alice','qq:alice','same').id,first.id);
 assert.equal(q.duplicate('alice','qq:alice','m2'),undefined);assert.equal(q.busy('same'),false);
 assert.ok(q.enqueue({...input('m2'),sessionId:'same'}).job);assert.equal(q.busy('same'),true);
 assert.equal(q.busy('same', { owner: 'alice', chat: 'qq:alice' }), true);
 assert.equal(q.busy('same', { owner: 'bob', chat: 'qq:alice' }), false);
 assert.equal(q.busy('same', { owner: 'alice', chat: 'qq:other' }), false);
});

test('failed state writes cannot leave a false full or busy slot after disk recovery',async()=>{
 const q=new JobQueue(root(),async()=>[]),save=q.save.bind(q);
 const first=q.enqueue({...input('m1'),sessionId:'same'}).job;
 q.save=()=>{throw Error('disk full');};await q.pump();q.save=save;
 assert.equal(first.status,'failed');assert.equal(q.busy('same'),false);
 assert.ok(q.enqueue({...input('m2'),sessionId:'same'}).job);q.close();
});

for(const provider of [undefined,'chatgpt','gemini'])test('Gemini restart accepts only a matching provider receipt: '+provider,()=>{
 const dir=root(),queue=new JobQueue(dir,()=>assert.fail('must not run'));
 const job=queue.enqueue({...input('gemini-receipt'),provider:'gemini',mode:'chat'}).job;job.status='running';queue.save(job);
 fs.writeFileSync(path.join(job.dir,'result.json'),JSON.stringify({id:job.id,provider,threadId:'0123456789abcdef',segments:[{type:'text',text:'reply'}]}));
 queue.close();
 const recovered=new JobQueue(dir,()=>assert.fail('must not resubmit'));
 assert.equal(recovered.jobs[0].status,provider==='gemini'?'ready':'interrupted');recovered.close();fs.rmSync(dir,{recursive:true,force:true});
});

test('image job lookup stays indexed across restart and retention pruning',()=>{
 const dir=root(),queue=new JobQueue(dir,async()=>[]);
 const plain=queue.enqueue(input('plain-key')).job;
 const image=queue.enqueue({...input('image-key'),imageCaption:'角色 · 《作品》'}).job;
 assert.equal(queue.findByLookupKey('plain-key'),undefined);
 assert.equal(queue.findByLookupKey('image-key'),image.id);
 image.status='ready';image.finishedAt=Date.now()-10*86400000;queue.save(image);
 plain.status='ready';plain.finishedAt=Date.now();queue.save(plain);
 queue.close();
 const reloaded=new JobQueue(dir,async()=>[]);
 assert.equal(reloaded.findByLookupKey('image-key'),image.id);
 assert.equal(reloaded.prune(7),1);
 assert.equal(reloaded.findByLookupKey('image-key'),undefined);
 reloaded.close();fs.rmSync(dir,{recursive:true,force:true});
});

test('legacy Work receipts remain retrievable without re-enqueuing or mapping old tiers', async t => {
  const dir = root();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const original = new JobQueue(dir, () => assert.fail('must not submit'));
  assert.throws(() => original.enqueue({ ...input('new-work'), mode: 'work' }), /不支持/);
  const job = original.enqueue(input('legacy')).job;
  Object.assign(job, { mode: 'work', status: 'running', reasoningEffort: 'tier-4' });
  original.save(job);
  const segments = [{ type: 'text', text: 'saved reply' }];
  fs.writeFileSync(path.join(job.dir, 'result.json'), JSON.stringify({ id: job.id, segments }));
  original.close();
  const recovered = new JobQueue(dir, () => assert.fail('must not resubmit'));
  t.after(() => recovered.close());
  await recovered.pump();
  const restored = recovered.find(job.id, job.owner, job.conversation);
  assert.equal(restored.mode, 'work');
  assert.equal(restored.status, 'ready');
  assert.deepEqual(restored.output, segments);
  assert.equal(recovered.find(job.id, 'other', job.conversation), undefined);
});
