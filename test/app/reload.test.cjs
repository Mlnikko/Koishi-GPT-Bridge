'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Conversations } = require('../../src/core/conversations.cjs');
const { normalizeConfig } = require('../../src/core/config.cjs');
const { adapters } = require('../helpers/adapters.cjs');

function load(root) {
  // Koishi may reload the modules themselves while the previous send is pending.
  for (const file of ['../../src/app/bot.cjs', '../../src/core/queue.cjs', '../../src/core/job-store.cjs']) {
    delete require.cache[require.resolve(file)];
  }
  const { createBot } = require('../../src/app/bot.cjs');
  const config = normalizeConfig({ allowedUsers: ['alice'], maxTextChars: 16 }, root);
  const chats = new Conversations(path.join(root, 'conversations.json'));
  const web = { close() {}, async run() { return [{ type: 'text', text: 'a'.repeat(30) }]; } };
  return createBot(config, { chats, skills: {}, logger: console, ...adapters({ config, chats, web }) });
}

async function stopDuringSend(t, confirmed) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-reload-'));
  let release, started;
  const receipt = new Promise(resolve => { release = resolve; });
  const sending = new Promise(resolve => { started = resolve; });
  t.after(async () => {
    release();
    await new Promise(setImmediate);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const session = {
    platform: 'qq', userId: 'alice', channelId: 'alice', isDirect: true,
    messageId: 'original', timestamp: Date.now(), elements: [{ type: 'text', attrs: { content: 'hello' } }],
    async send() { started(); await receipt; return confirmed ? ['old-ack'] : []; },
  };
  const old = load(root);
  await old.forward(session);
  await sending;
  const { id } = old.currentJob(session);
  old.close();
  return { root, session, id, release };
}

for (const confirmed of [true, false]) {
  test('热重载后旧实例的迟到回执不能覆盖已重发的两段回复，旧回执' + (confirmed ? '成功' : '失败'), async t => {
    const { root, session, id, release } = await stopDuringSend(t, confirmed);
    const next = load(root);
    const sent = [];
    await next.retry({ ...session, messageId: 'retry', async send(text) {
      sent.push(text.length);
      return ['new-ack'];
    } }, id);
    assert.deepEqual(sent, [16, 14]);
    assert.equal(next.currentJob(session, id).delivery, 'sent');
    release();
    await new Promise(setImmediate);
    next.close();

    // Bypass the live cache to check what survived the late callback.
    const restarted = load(root);
    const job = restarted.currentJob(session, id);
    assert.deepEqual([job.delivery, job.deliveryCursor], ['sent', 2]);
    restarted.close();
  });
}

test('其他数据目录的实例不会阻止已停用实例保存最后一段确认', async t => {
  const { root, session, id, release } = await stopDuringSend(t, true);
  const other = load(path.join(root, 'other'));
  release();
  await new Promise(setImmediate);
  other.close();
  const restarted = load(root);
  const job = restarted.currentJob(session, id);
  assert.deepEqual([job.delivery, job.deliveryCursor], ['failed', 1]);
  restarted.close();
});
