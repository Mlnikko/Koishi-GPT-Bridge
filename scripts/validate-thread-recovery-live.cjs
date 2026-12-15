'use strict';
// Real Chrome/ChatGPT acceptance with isolated local state. QQ acknowledgements
// are simulated; no message is sent to a real QQ contact or group.
const fs = require('node:fs');
const path = require('node:path');
const net = require('node:net');
const assert = require('node:assert/strict');
const { randomUUID, createHash } = require('node:crypto');
const { startValidationBridge } = require('./validation-bridge.cjs');
const { Conversations } = require('../src/core/conversations.cjs');
const { visionPng } = require('./vision-fixture.cjs');
const { safeReason } = require('../src/lib/feedback.cjs');

const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function seedRecoveryTopics(root, owner, imageOnly) {
  const chats = new Conversations(path.join(root, 'conversations.json'));
  return (imageOnly ? ['image'] : ['text', 'image']).map(kind => {
    const name = kind === 'image' ? '图文恢复验收' : '文本恢复验收';
    const topic = chats.create(owner, 'qq:' + owner, name);
    const missingThread = randomUUID();
    chats.bindProvider(topic, 'chatgpt', missingThread);
    // Both start without a preference so the default Instant path is tested.
    return { kind, sessionId: topic.id, missingThread, marker: 'RECOVERY-' + randomUUID().slice(0, 8) };
  });
}

async function validate({ port = 5141, productionData = path.resolve(__dirname, '..', 'data'), imageOnly = false } = {}) {
  // Refuse a busy endpoint rather than stopping or replacing a running service.
  const probe = net.createServer();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(port, '127.0.0.1', resolve); });
  await new Promise(resolve => probe.close(resolve));
  const acceptance = path.join(productionData, 'acceptance');
  fs.mkdirSync(acceptance, { recursive: true, mode: 0o700 });
  const root = fs.mkdtempSync(path.join(acceptance, 'thread-recovery-'));
  fs.copyFileSync(path.join(productionData, 'web-bridge-token'), path.join(root, 'web-bridge-token'));
  fs.chmodSync(path.join(root, 'web-bridge-token'), 0o600);
  const token = fs.readFileSync(path.join(root, 'web-bridge-token'), 'utf8').trim();
  const owner = 'thread-recovery-live';
  const topics = seedRecoveryTopics(root, owner, imageOnly);
  const report = path.join(root, 'validation.json');
  const evidence = { startedAt: new Date().toISOString(), root, backend: 'real-chatgpt-web',
    qqTransport: 'simulated', imageOnly, topics, turns: [], passed: false };
  const save = () => fs.writeFileSync(report, JSON.stringify(evidence, null, 2) + '\n', { mode: 0o600 });
  const state = async () => {
    const res = await fetch(`http://127.0.0.1:${port}/state`, { headers: { 'x-bridge-token': token,
      'x-bridge-capabilities': 'provider-chatgpt-unified-v1,reasoning,chatgpt-model-picker-v1,native-skills,parallel-providers-v1' }, signal: AbortSignal.timeout(5000) });
    assert.equal(res.status, 200);
    const { jobs, job } = await res.json();
    return jobs?.find(item => item.provider === 'chatgpt') ?? job;
  };
  const { session, dispatch, command, waitForBrowser, close } = await startValidationBridge({ root, port, owner });
  const turn = async ({ name, topic, prompt, image, recover, expectedThread, reasoning = 'instant' }) => {
    const s = session(prompt, image), started = Date.now();
    const row = { name, sessionId: topic.sessionId, reasoning, prompt, expectsRecovery: !!recover, startedAt: new Date().toISOString(),
      requestIds: [], progress: [], statuses: [], passed: false };
    evidence.turns.push(row); save();
    assert.equal(await dispatch(s), undefined);
    console.log('已向真实网页提交：' + name);
    for (;;) {
      const jobs = fs.readdirSync(path.join(root, 'jobs')).map(id => JSON.parse(fs.readFileSync(path.join(root, 'jobs', id, 'job.json'))));
      const job = jobs.find(item => item.messageId === s.messageId);
      if (job) {
        row.jobId = job.id;
        const active = await state();
        if (active && !row.requestIds.includes(active.id)) {
          row.requestIds.push(active.id); console.log(name + ' 网页请求：' + active.id + '，会话：' + (active.threadId || '新建'));
        }
        if (!row.statuses.includes(job.status)) row.statuses.push(job.status);
        if (job.progress && row.progress.at(-1)?.phase !== job.progress) {
          row.progress.push({ phase: job.progress, elapsedMs: Date.now() - started });
          console.log(name + '：' + job.progress);
        }
        const failureFile = path.join(job.dir, 'failure.json');
        if (fs.existsSync(failureFile)) row.observedFailure = JSON.parse(fs.readFileSync(failureFile, 'utf8'));
        save();
        if (['failed', 'cancelled', 'interrupted'].includes(job.status)) throw Error(job.error || job.status);
        if (job.status === 'ready' && job.delivery === 'failed') throw Error(job.deliveryError);
        if (job.status === 'ready' && job.delivery === 'sent') {
          assert.equal(job.sessionId, topic.sessionId); assert.equal(job.mode, 'chat');
          assert.equal(job.input[0].text, prompt); assert.equal(job.reasoningEffort, reasoning);
          assert.ok(job.threadId && job.threadId !== topic.missingThread);
          const receipt = JSON.parse(fs.readFileSync(path.join(job.dir, 'result.json'), 'utf8'));
          const submission = JSON.parse(fs.readFileSync(path.join(job.dir, 'submission.json'), 'utf8'));
          assert.equal(receipt.id, job.id); assert.equal(receipt.threadId, job.threadId);
          assert.equal(submission.requestedMode, 'chat'); assert.equal(submission.observedMode, 'chatgpt');
          assert.equal(submission.reasoningApplied, reasoning); assert.equal(submission.textMatched, true);
          if (reasoning === 'instant') {
            assert.equal(submission.reasoningSelection?.kind, 'chat-model');
            assert.equal(submission.reasoningSelection.model, 'auto');
            assert.equal(submission.reasoningSelection.effort, 'instant');
          }
          assert.ok(submission.userText.includes(prompt));
          assert.equal(fs.existsSync(failureFile), false);
          if (recover) {
            assert.equal(row.observedFailure?.code, 'thread_gone');
            assert.deepEqual(row.requestIds, [job.id, job.id + '-recovery']);
          } else {
            assert.equal(job.threadId, expectedThread); assert.deepEqual(row.requestIds, [job.id]);
          }
          if (image) {
            assert.equal(job.input.filter(input => input.type === 'image').length, 1);
            const storedImage = fs.readFileSync(path.join(job.dir, job.input.find(input => input.type === 'image').file));
            assert.deepEqual(storedImage, image); row.inputImageSha256 = digest(storedImage);
          }
          row.threadId = job.threadId; row.reply = fs.readFileSync(path.join(job.dir, 'reply.md'), 'utf8');
          row.elapsedMs = Date.now() - started; row.delivery = job.delivery;
          row.qqAcknowledgements = s.sent.length; row.submission = submission;
          assert.ok(s.sent.length > 0); assert.ok(s.sent.every(message => !/任务.*失败/.test(message)));
          assert.ok(row.reply.includes(topic.marker));
          assert.ok(!topics.some(other => other !== topic && row.reply.includes(other.marker)));
          if (image) { assert.match(row.reply, /红/); assert.match(row.reply, /蓝/); assert.match(row.reply, /方/); assert.match(row.reply, /圆/); }
          row.passed = true; save();
          console.log(JSON.stringify({ name, passed: true, jobId: job.id, threadId: job.threadId, reply: row.reply, elapsedMs: row.elapsedMs }));
          return row;
        }
      }
      if (Date.now() - started > 290000) throw Error('实际网页验收超时，未重新提交验收消息');
      await pause(500);
    }
  };
  try {
    console.log('验收记录：' + report); save();
    await waitForBrowser(75000);
    evidence.connectedAt = new Date().toISOString();
    console.log('真实 Chrome 扩展已连接');
    for (const topic of topics) {
      const { kind, sessionId, marker } = topic;
      assert.match(await command('/chat ' + sessionId), /已切换/);
      const image = kind === 'image' ? visionPng() : undefined;
      const first = await turn({ name: kind + '-recovery', topic, recover: true, image,
        prompt: image ? '这是网页会话恢复后的看图验收。描述参考图左侧和右侧的颜色、形状，用一行中文回答；记住并在末尾附上标记 ' + marker + '。'
          : '这是网页会话失效自动恢复验收。请记住标记 ' + marker + '，只回复这个标记。' });
      topic.threadId = first.threadId;
      if (image) assert.match(await command('/admin reasoning medium'), /已设为.*中/);
      await turn({ name: kind + '-follow-up', topic, expectedThread: first.threadId, reasoning: image ? 'medium' : 'instant',
        prompt: '上一条消息让你记住的验收标记是什么？只回复标记。' });
    }
    const saved = JSON.parse(fs.readFileSync(path.join(root, 'conversations.json'), 'utf8')).items;
    for (const topic of topics) {
      assert.equal(saved.find(item => item.id === topic.sessionId).contexts.chat.webThreadId, topic.threadId);
    }
    assert.equal(new Set(topics.map(topic => topic.threadId)).size, topics.length);
    assert.equal(fs.readdirSync(path.join(root, 'jobs')).length, topics.length * 2);
    evidence.passed = true;
  } catch (err) {
    evidence.error = safeReason(err.message); throw err;
  } finally {
    await close(); evidence.finishedAt = new Date().toISOString(); save();
    console.log('验收记录：' + report);
  }
  return evidence;
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== '--image-only')) {
    console.error('用法：npm run validate:thread-recovery [-- --image-only]'); process.exitCode = 1;
  } else validate({ port: Number(process.env.WEB_BRIDGE_PORT || 5141), imageOnly: args.includes('--image-only') })
    .catch(err => { console.error(safeReason(err.message)); process.exitCode = 1; });
}

module.exports = { validate, seedRecoveryTopics };
