'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { App, Bot, h } = require('koishi');
const plugin = require('..');

async function setup(t, config) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'koishi-pear-'));
  const app = new App();
  app.baseDir = root;
  const sent = [];
  class TestBot extends Bot {
    async start() { this.online(); }
    async stop() {}
    async sendMessage(_channel, content) { sent.push(String(content)); return ['reply']; }
  }
  let bot;
  const botFork = app.plugin(ctx => { bot = new TestBot(ctx, {}, 'qq'); bot.user = { id: 'bot' }; });
  const pear = app.plugin(plugin, config);
  t.after(async () => { await botFork.dispose(); await app.stop(); fs.rmSync(root, { recursive: true, force: true }); });
  await app.start();
  let sequence = 0;
  const send = async (user, text, direct = true) => {
    const id = String(++sequence);
    const session = bot.session({
      type: 'message', timestamp: Date.now(), user: { id: user },
      channel: { id: direct ? user : 'group', type: direct ? 1 : 0 },
      guild: direct ? undefined : { id: 'group' }, message: { id, elements: h.parse(text) },
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { dispose(); reject(Error('Koishi message middleware did not finish')); }, 2000);
      const dispose = app.on('middleware', received => {
        if (received.messageId !== id) return;
        clearTimeout(timer); dispose(); resolve();
      });
      bot.dispatch(session);
    });
    return session;
  };
  return { app, root, pear, sent, send };
}

test('standalone QQ draws reuse the daily card, respect direct access and require a group mention', async t => {
  const { send, sent, root } = await setup(t, { allowedUsers: ['alice'], groupChat: true });
  await send('outsider', '/pear');
  await send('alice', '/pear', false);
  await send('alice', 'pear');
  await send('alice', '/pearls');
  await send('alice', '/coser');
  assert.deepEqual(sent, []);
  await send('alice', '/pear wrong-argument');
  assert.deepEqual(sent, ['用法：/pear']);
  await send('alice', '/pear');
  assert.match(sent[1], /^今日冻梨：.*概率 \d+%/);
  await send('alice', '<at id="bot"/> /pear', false);
  const [groupReply] = h.parse(sent[2]);
  assert.equal(groupReply.type, 'qq:markdown');
  assert.equal(groupReply.children[0].attrs.content, `<qqbot-at-user id="alice" /> ${sent[1]}`);
  const dataRoot = path.join(root, 'data', 'codex-image-local');
  assert.deepEqual(fs.readdirSync(dataRoot), ['daily-pear']);
  const day = fs.readdirSync(path.join(dataRoot, 'daily-pear'))[0];
  const dir = path.join(dataRoot, 'daily-pear', day);
  assert.equal(fs.readdirSync(dir).length, 1);
  const receipt = JSON.parse(fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0])));
  assert.ok(sent[1].includes(receipt.card.name));
  assert.equal(receipt.jobId, undefined);
});

test('loading and removing the bridge switches executors and keeps one draw and one image job', async t => {
  const { app, root, pear, sent, send } = await setup(t, { allowedUsers: ['alice'] });
  const session = await send('alice', '/pear');
  const first = sent[0];
  const commands = new Map();
  let retries = 0;
  const submitted = [], actorJobs = new Map();
  const service = {
    dataDir: path.join(root, 'data', 'codex-image-local'),
    registerImageCommand(value) {
      assert.equal(commands.has(value.name), false);
      commands.set(value.name, value);
      return () => { commands.delete(value.name); };
    },
    findImageJob: () => undefined,
    submitImage(_actor, value) { submitted.push(value); return 'image-1'; },
    currentJob: (actor, id) => id === 'image-1' ? actorJobs.get(actor) : undefined,
    retry(_actor, id) { assert.equal(id, 'image-1'); retries++; },
  };
  const bridge = app.plugin(ctx => { ctx.set('chatgptBridge', service); });
  await app.lifecycle.flush();
  assert.deepEqual([...commands.keys()], ['/pear', '/coser']);
  const command = commands.get('/pear');
  assert.equal(command.buttonId, 'bridge_daily_pear');
  assert.equal(command.accepts(session), true);
  await send('alice', '/pear'); // The bridge owns command routing while its service exists.
  assert.deepEqual(sent, [first]);
  command.run(session);
  command.run(session);
  assert.equal(submitted.length, 1);
  assert.equal(submitted[0].caption, first);
  assert.match(submitted[0].prompt, /冻梨/);
  assert.match(submitted[0].key, /^daily-pear:/);
  actorJobs.set(session, { status: 'ready', delivery: 'sending' });
  command.run(session);
  assert.equal(retries, 0);
  actorJobs.set(session, { status: 'ready', delivery: 'sent' });
  command.run(session);
  assert.equal(retries, 1);
  actorJobs.set(session, { status: 'failed', error: '没有返回图片' });
  assert.throws(() => command.run(session), /卡图生成未完成：没有返回图片/);
  await bridge.dispose();
  assert.equal(commands.size, 0);
  await send('alice', '/pear');
  assert.deepEqual(sent, [first, first]);
  await pear.dispose();
  await send('alice', '/pear');
  assert.deepEqual(sent, [first, first]);
});

test('config can disable Coser while keeping the daily pear command', async t => {
  const { app, root } = await setup(t, { enableCoser: false });
  const names = [];
  app.plugin(ctx => {
    ctx.set('chatgptBridge', { dataDir: root, registerImageCommand: spec => {
      names.push(spec.name);
      return () => {};
    } });
  });
  await app.lifecycle.flush();
  assert.deepEqual(names, ['/pear']);
});
