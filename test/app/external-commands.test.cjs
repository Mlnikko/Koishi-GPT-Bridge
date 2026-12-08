'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { App, Bot, h } = require('koishi');
const bridge = require('../../src/index.cjs');

test('Bridge yields slash commands registered by sibling Koishi plugins across DM, groups, group-friend rooms, prefixes, and blocked permissions', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-external-cmds-'));
  const sent = [];
  const app = new App({ prefix: ['/', ''] });
  app.baseDir = root;

  class MockQQ extends Bot {
    async start() { this.online(); }
    async stop() {}
    async sendMessage(_channel, content) { sent.push(String(content)); return ['ack']; }
  }
  let bot;
  const botFork = app.plugin(ctx => { bot = new MockQQ(ctx, {}, 'qq'); bot.user = { id: 'bot-1' }; });
  t.after(async () => {
    await botFork.dispose();
    await app.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  // Independent sibling plugins registered via standard Koishi commands (no Bridge coupling).
  app.command('danbooru [query:text]', { checkUnknown: false }).alias('anime', '/anime', '/danbooru')
    .action(argv => 'danbooru:' + (argv.source.replace(/^\S+\s*/, '') || 'random'));
  app.command('echo <text:text>').action((_argv, text) => 'echo:' + text);
  app.command('help').action(() => 'koishi-help');
  app.intersect(session => session.userId === 'alice')
    .command('secret [text:text]').alias('/secret')
    .action((_argv, text) => 'secret:' + (text || 'ok'));

  const dataDir = path.join(root, 'bridge-state');
  app.plugin(bridge, {
    allowedUsers: ['*'],
    commandPermissions: false,
    groupChat: true,
    groupFriendGroups: ['room-gf'],
    groupFriendAdmins: ['alice'],
    dataDir,
    webBridgePort: 0,
    notifyProgress: false,
  });
  await app.start();

  let seq = 0;
  async function send(text, { userId = 'alice', isDirect = true, group = 'g1', mention = true } = {}) {
    sent.length = 0;
    const id = String(++seq);
    const elements = isDirect || !mention ? h.parse(text) : [h.at('bot-1'), ...h.parse(' ' + text)];
    const session = bot.session({
      type: 'message',
      timestamp: Date.now(),
      user: { id: userId },
      channel: { id: isDirect ? userId : group, type: isDirect ? 1 : 0 },
      guild: isDirect ? undefined : { id: group },
      message: { id, elements },
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { off(); reject(Error('middleware timed out: ' + text)); }, 3000);
      const off = app.on('middleware', s => {
        if (s.messageId !== id) return;
        clearTimeout(timer); off(); resolve();
      });
      bot.dispatch(session);
    });
    return [...sent];
  }

  // Explicit /alias sibling commands (e.g. koishi-plugin-danbooru) work in DM and group.
  assert.deepEqual(await send('/danbooru miku'), ['danbooru:miku']);
  assert.deepEqual(await send('/ANIME --help'), ['danbooru:--help']);
  assert.deepEqual(await send('/danbooru miku', { isDirect: false }), ['danbooru:miku']);
  assert.deepEqual(await send('/anime', { isDirect: false }), ['danbooru:random']);

  // Standard Koishi prefix command without explicit /alias passes through when '/' prefix is active.
  assert.deepEqual(await send('/echo hello'), ['echo:hello']);

  // Non-slash sibling commands also pass through when '' is an active Koishi prefix.
  assert.deepEqual(await send('danbooru bare-dm'), ['danbooru:bare-dm']);
  assert.deepEqual(await send('echo bare-dm'), ['echo:bare-dm']);
  assert.deepEqual(await send('danbooru bare-group', { isDirect: false }), ['danbooru:bare-group']);

  // Bridge still owns its own /help even though Koishi also has a 'help' command under '/' prefix.
  const helpReply = await send('/help');
  assert.match(helpReply.join('\n'), /当前模式：/);

  // Blocked user invoking a sibling plugin's command is neither intercepted nor forwarded to Bridge chat.
  assert.deepEqual(await send('/secret hidden', { userId: 'bob' }), []);
  assert.deepEqual(await send('/secret ok', { userId: 'alice' }), ['secret:ok']);

  // Group-friend room (both when disabled and enabled) passes sibling commands without polluting Bridge jobs.
  assert.match((await send('/groupfriend off', { isDirect: false, group: 'room-gf' })).join('\n'), /已关闭/);
  assert.deepEqual(await send('danbooru off-mode', { isDirect: false, group: 'room-gf' }), ['danbooru:off-mode']);
  assert.deepEqual(await send('/danbooru off-slash', { isDirect: false, group: 'room-gf' }), ['danbooru:off-slash']);
  assert.match((await send('/groupfriend on', { isDirect: false, group: 'room-gf' })).join('\n'), /已开启/);
  assert.deepEqual(await send('/danbooru on-slash', { isDirect: false, group: 'room-gf' }), ['danbooru:on-slash']);
  assert.deepEqual(await send('danbooru on-bare', { isDirect: false, group: 'room-gf' }), ['danbooru:on-bare']);
  assert.deepEqual(await send('/anime on-unmentioned', { isDirect: false, group: 'room-gf', mention: false }), ['danbooru:on-unmentioned']);

  // Unregistered slash command still reports Bridge's unknown-command help hint.
  assert.match((await send('/definitelyunknown')).join('\n'), /没有这个命令：\/definitelyunknown/);

  // None of the sibling commands leaked into Bridge's chat job queue.
  const jobsDir = path.join(dataDir, 'jobs');
  assert.equal(fs.existsSync(jobsDir) ? fs.readdirSync(jobsDir).length : 0, 0);
});

test('Bridge yields sibling commands under custom non-slash Koishi prefixes', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-custom-prefix-'));
  const sent = [];
  const app = new App({ prefix: ['/', '!'] });
  app.baseDir = root;
  class MockQQ extends Bot {
    async start() { this.online(); }
    async stop() {}
    async sendMessage(_channel, content) { sent.push(String(content)); return ['ack']; }
  }
  let bot;
  const botFork = app.plugin(ctx => { bot = new MockQQ(ctx, {}, 'qq'); bot.user = { id: 'bot-1' }; });
  t.after(async () => {
    await botFork.dispose();
    await app.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  app.command('ping [word:text]').action((_argv, word) => 'pong:' + (word || 'ok'));
  const dataDir = path.join(root, 'bridge-state');
  app.plugin(bridge, { allowedUsers: ['*'], dataDir, webBridgePort: 0, notifyProgress: false });
  await app.start();
  const session = bot.session({
    type: 'message', timestamp: Date.now(), user: { id: 'alice' },
    channel: { id: 'alice', type: 1 }, message: { id: '1', elements: h.parse('!ping hello') },
  });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { off(); reject(Error('middleware timed out')); }, 3000);
    const off = app.on('middleware', s => { if (s.messageId !== '1') return; clearTimeout(timer); off(); resolve(); });
    bot.dispatch(session);
  });
  assert.deepEqual(sent, ['pong:hello']);
  const jobsDir = path.join(dataDir, 'jobs');
  assert.equal(fs.existsSync(jobsDir) ? fs.readdirSync(jobsDir).length : 0, 0);
});
