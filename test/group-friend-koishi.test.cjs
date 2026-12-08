'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { App, Bot, h } = require('koishi');
const plugin = require('../src/index.cjs');

test('real Koishi sessions collect unmentioned group text without swallowing other plugins or bypassing commands', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'group-koishi-'));
  const app = new App(); app.baseDir = root;
  const observed = [], sent = [];
  class TestBot extends Bot {
    async start() { this.online(); }
    async stop() {}
    async sendMessage(_channelId, content) { sent.push(String(content)); return ['sent']; }
  }
  let bot;
  const botFork = app.plugin(ctx => { bot = new TestBot(ctx, {}, 'qq'); bot.user = { id: 'test-bot' }; });
  app.plugin(plugin, { allowedUsers: ['alice'], dataDir: root, webBridgePort: 0,
    groupFriendGroups: ['group'], groupFriendProbability: 0, adminUsers: ['manager'] });
  app.middleware((session, next) => { observed.push(session.messageId); return next(); });
  t.after(async () => { await botFork.dispose(); await app.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  await app.start();
  const send = async (id, content, extra = {}) => {
    const session = bot.session({ type: 'message', timestamp: Date.now(), user: { id: 'alice', name: '小明' },
      channel: { id: 'group', type: 0 }, guild: { id: 'group' }, message: { id, elements: h.parse(content) }, ...extra });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { dispose(); reject(Error('Koishi message middleware did not finish')); }, 2000);
      const dispose = app.on('middleware', received => {
        if (received.messageId !== id) return;
        clearTimeout(timer); dispose(); resolve();
      });
      bot.dispatch(session);
    });
  };
  await send('one', '无人 @ 的共同背景');
  await send('two', '/chat new 不应该执行');
  const memories = () => fs.readdirSync(path.join(root, 'group-memory')).map(name => JSON.parse(fs.readFileSync(path.join(root, 'group-memory', name))));
  assert.match(memories()[0].messages[0].text, /共同背景/);
  assert.deepEqual(observed, ['one', 'two']);
  assert.deepEqual(sent, []);
  assert.equal(fs.existsSync(path.join(root, 'conversations.json')), false);
  await send('status', '<at id="test-bot"/> /groupfriend');
  assert.match(sent.at(-1), /已收到未 @/);
  await send('denied', '<at id="test-bot"/> /groupfriend clear');
  assert.match(sent.at(-1), /只有群主/);
  await send('clear', '<at id="test-bot"/> /groupfriend clear', { member: { roles: [{ id: 'owner' }] } });
  assert.match(sent.at(-1), /已清空/);
  assert.deepEqual(memories()[0].messages, []);
  await send('ordinary-setting', '<at id="test-bot"/> /admin provider gemini');
  assert.match(sent.at(-1), /需要开发 \/ 管理权限/);
  assert.equal(fs.existsSync(path.join(root, 'conversations.json')), false);
  await send('management-setting', '<at id="test-bot"/> /ADMIN\tPROVIDER gemini', { user: { id: 'manager' } });
  assert.match(sent.at(-1), /已切换到 Gemini/);
  await send('management-friend', '<at id="test-bot"/> /groupfriend provider deepseek', { user: { id: 'manager' } });
  assert.match(sent.at(-1), /已切换为 deepseek/);
});
