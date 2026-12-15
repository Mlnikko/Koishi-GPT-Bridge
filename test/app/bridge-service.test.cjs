'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createBridgeService } = require('../../src/app/bridge-service.cjs');
const { adapters } = require('../helpers/adapters.cjs');

const session = { platform: 'qq', selfId: 'bot', channelId: 'room', userId: 'alice', isDirect: true };
const config = { allowedUsers: ['alice'], groupChat: true, replyTimeoutMs: 5000 };
function service(overrides = {}) {
  return createBridgeService({ ...adapters({ config }), config, bot: {},
    ownerCtx: { filter: s => s.channelId !== 'disabled' }, ...overrides });
}

test('访问资格遵循实例过滤器和平台规则，按钮回调无需重新 @', () => {
  const bridge = service();
  assert.equal(bridge.canAccess(session), true);
  assert.equal(bridge.canAccess({ ...session, userId: 'other' }), false);
  assert.equal(bridge.canAccess({ ...session, isDirect: false }), true);
  assert.equal(bridge.canAccess({ ...session, isDirect: false, channelId: 'disabled' }), false);
  assert.equal(bridge.canAccess({ ...session, platform: 'unknown' }), false);
});

test('生图任务去重键区分插件、平台、机器人、频道、用户和事件，缺失字段时拒绝生成', () => {
  const { keyFor } = service().images;
  const key = keyFor(session, 'draw', 'e1');
  assert.equal(key, keyFor({ ...session }, 'draw', 'e1'));
  for (const field of ['platform', 'selfId', 'channelId', 'userId']) {
    assert.notEqual(key, keyFor({ ...session, [field]: 'other' }, 'draw', 'e1'));
  }
  assert.notEqual(key, keyFor(session, 'portrait', 'e1'));
  assert.notEqual(key, keyFor(session, 'draw', 'e2'));
  assert.throws(() => keyFor(session, 'draw', ''), /事件编号/);
});

test('任务快照与队列隔离，旧接口不能改写任务和嵌套字段', () => {
  const job = { id: 'x', status: 'ready', output: [{ text: 'answer' }] };
  const bridge = service({ bot: { currentJob: (_, id) => id === job.id ? job : undefined } });
  assert.equal(bridge.currentJob(session, 'other'), undefined);
  const copy = bridge.tasks.current(session, 'x');
  assert.throws(() => { copy.status = 'failed'; }, TypeError);
  copy.output[0].text = 'changed';
  assert.equal(bridge.currentJob(session, 'x').output[0].text, 'answer');
});

test('续聊编号按站点检查，兼容旧选项，冲突和非法编号在启动浏览器前拒绝', async () => {
  const job = { id: 'x', dir: 'x', provider: 'gemini', input: [{ type: 'text', text: 'hello' }] };
  const threadId = '1111111122222222';
  let launches = 0;
  const { web } = service({ browser: { ensureConnected: () => launches++ },
    web: { run: (_, opts) => { assert.equal(opts.threadId, threadId); return []; } } });
  await assert.rejects(web.run({ ...job, threadId: 'invalid' }, { ensureBrowser: true }), { code: 'thread_invalid' });
  await assert.rejects(web.run({ ...job, threadId }, { ensureBrowser: true, threadId: 'aaaaaaaaaaaaaaaa' }), /冲突/);
  assert.equal(launches, 0);
  await web.run(job, { threadId });
  await web.run({ ...job, threadId });
});

test('外部插件能同轮指定 ChatGPT 技能与模型，旧工作模式和其他后台技能在启动前拒绝', async () => {
  const job = { id: 'x', dir: 'x', provider: 'chatgpt', input: [{ type: 'text', text: 'hello' }],
    skill: { name: 'summarize-text' }, webModel: 'auto', reasoningEffort: 'high' };
  const received = [];
  const { web } = service({ web: { run: task => { received.push(task); return []; } } });
  await web.run(job);
  assert.deepEqual(received, [{ ...job, mode: 'chat' }]);
  await assert.rejects(web.run({ ...job, mode: 'work' }), /不支持模式/);
  await assert.rejects(web.run({ ...job, provider: 'gemini' }), /不支持技能/);
  assert.equal(received.length, 1);
});
