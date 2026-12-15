'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { startValidationBridge } = require('../scripts/validation-bridge.cjs');
const { seedRecoveryTopics } = require('../scripts/validate-thread-recovery-live.cjs');
const { visionPng } = require('../scripts/vision-fixture.cjs');

// All state, including the simulated extension's credentials, is test-local.
async function setup(t, { seed, ...options } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'validator-test-'));
  const token = 'd'.repeat(64);
  fs.writeFileSync(path.join(root, 'web-bridge-token'), token);
  let bridge;
  t.after(async () => {
    await bridge?.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const topics = seed?.(root, 'validator');
  bridge = await startValidationBridge({ root, owner: 'validator', port: 0, ...options });
  const port = fs.readFileSync(path.join(root, 'web-bridge-port'), 'utf8');
  const headers = { 'x-bridge-token': token,
    'x-bridge-capabilities': 'provider-chatgpt-unified-v1,reasoning,chatgpt-model-picker-v1,native-skills' };
  const request = (route, init = {}) => fetch('http://127.0.0.1:' + port + route,
    { ...init, headers: { ...headers, ...init.headers } });
  return { root, request, topics, ...bridge };
}

for (const provider of ['gemini', 'deepseek']) {
  test(provider + ' 验收通过 Koishi 路由新话题、切换后台和推理设置', async t => {
    const { root, command } = await setup(t, { defaultWebProvider: provider });
    assert.match(await command('/chat new 离线验收'), /已开启/);
    assert.match(await command('/admin provider chatgpt'), /ChatGPT/);
    assert.match(await command('/admin provider ' + provider), /已切换到/);
    assert.match(await command('/admin webmodel ' + (provider === 'gemini' ? 'Test Model' : 'chat')), /已设为/);
    assert.match(await command('/admin reasoning ' + (provider === 'gemini' ? 'low' : 'on')), /已设为/);
    assert.deepEqual(fs.readdirSync(path.join(root, 'jobs')), []);
  });
}

for (const imageOnly of [false, true]) {
  test('ChatGPT 失效恢复验收按话题分别设置模拟失效编号，imageOnly=' + imageOnly, async t => {
    const { root, command, topics } = await setup(t, {
      seed: (dir, owner) => seedRecoveryTopics(dir, owner, imageOnly),
    });
    assert.deepEqual(topics.map(topic => topic.kind), imageOnly ? ['image'] : ['text', 'image']);
    const saved = JSON.parse(fs.readFileSync(path.join(root, 'conversations.json'), 'utf8'));
    assert.equal(saved.items.length, topics.length);
    for (const key of ['sessionId', 'missingThread', 'marker'])
      assert.equal(new Set(topics.map(topic => topic[key])).size, topics.length);
    for (const topic of topics) {
      assert.match(await command('/chat ' + topic.sessionId), /已切换/);
      const record = saved.items.find(item => item.id === topic.sessionId);
      assert.equal(record.contexts.chat.webThreadId, topic.missingThread);
      assert.equal(record.contexts.chat.reasoningEffort, undefined);
    }
  });
}

test('统一 ChatGPT 在同一话题选择和关闭技能，通过真实 Koishi 分发图片并收到模拟网页回复', async t => {
  const { request, dispatch, session, command, waitForBrowser } = await setup(t);
  await assert.rejects(waitForBrowser(0), /未连接/);
  const poll = async () => (await (await request('/state')).json()).job;
  assert.equal(await poll(), null);
  await waitForBrowser(0);
  assert.match(await command('/admin reasoning medium'), /已设为.*中/);
  assert.match(await command('/skill chatgpt-jp-portrait'), /已选择技能/);
  assert.match(await command('/chat new 图片验收'), /沿用技能：chatgpt-jp-portrait/);
  const incoming = session('离线图片', visionPng());
  assert.equal(await dispatch(incoming), undefined);
  const job = await poll();
  assert.equal(job.mode, 'chat');
  assert.equal(job.reasoningEffort, 'medium');
  assert.equal(job.skill.name, 'chatgpt-jp-portrait');
  assert.equal(job.images.length, 1);
  const png = visionPng({ width: 24, height: 24 });
  const upload = await request('/result-asset?id=' + job.id + '&i=0', {
    method: 'POST', headers: { 'x-bridge-provider': 'chatgpt' }, body: png,
  });
  assert.equal(upload.status, 200);
  const reply = await request('/result', { method: 'POST', body: JSON.stringify({
    id: job.id, provider: 'chatgpt', threadId: '11111111-2222-3333-4444-555555555555',
    segments: [{ type: 'text', text: '模拟响应' }, { type: 'image', asset: 0 }],
  }) });
  assert.equal(reply.status, 200);
  for (let i = 0; i < 100 && incoming.sent.length < 2; i++) await sleep(10);
  assert.equal(incoming.sent[0], '模拟响应');
  assert.ok(incoming.sent[1].includes('src="data:image/png;base64,' + png.toString('base64') + '"'));
  assert.match(await command('/skill off'), /不再选择技能/);
  const next = session('普通追问');
  assert.equal(await dispatch(next), undefined);
  const follow = await poll();
  assert.equal(follow.threadId, '11111111-2222-3333-4444-555555555555');
  assert.equal(follow.reasoningEffort, 'medium');
  assert.equal(follow.skill, undefined);
  const answer = await request('/result', { method: 'POST', body: JSON.stringify({
    id: follow.id, provider: 'chatgpt', threadId: follow.threadId,
    segments: [{ type: 'text', text: '已续聊' }],
  }) });
  assert.equal(answer.status, 200);
  for (let i = 0; i < 100 && !next.sent.length; i++) await sleep(10);
  assert.equal(next.sent[0], '已续聊');
});
