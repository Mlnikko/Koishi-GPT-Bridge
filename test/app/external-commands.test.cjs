'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { App, Bot, h } = require('koishi');
const bridge = require('../../src/index.cjs');

test('Bridge yields slash commands registered by sibling Koishi plugins across DM, groups, prefixes, and blocked permissions', async t => {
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

  // When Koishi already registers 'help', /help resolves to Koishi's help while /bridge.help resolves to Bridge's help.
  assert.deepEqual(await send('/help'), ['koishi-help']);
  const bridgeHelpCmd = app.$commander.get('bridge.help');
  assert.ok(!('/help' in (bridgeHelpCmd?._aliases || {})), 'bridge.help should not register a conflicting /help alias');
  const helpReply = await send('/bridge.help');
  assert.match(helpReply.join('\n'), /^当前后台：ChatGPT/);
  assert.match(helpReply.join('\n'), /^\/bridge\.help\b/m);

  // Blocked user invoking a sibling plugin's command is neither intercepted nor forwarded to Bridge chat.
  assert.deepEqual(await send('/secret hidden', { userId: 'bob' }), []);
  assert.deepEqual(await send('/secret ok', { userId: 'alice' }), ['secret:ok']);

  // Unregistered slash command still reports Bridge's unknown-command help hint.
  assert.match((await send('/definitelyunknown')).join('\n'), /没有这个命令：\/definitelyunknown/);

  // None of the sibling commands leaked into Bridge's chat job queue.
  const jobsDir = path.join(dataDir, 'jobs');
  assert.equal(fs.existsSync(jobsDir) ? fs.readdirSync(jobsDir).length : 0, 0);

  // Space-free dot aliases route cleanly through Koishi Commander (QQ menu compatible) while bare words still yield.
  assert.match((await send('/chat.new 快捷话题')).join('\n'), /已开启：快捷话题/);
  assert.match((await send('/task.stop')).join('\n'), /未找到你的任务|已取消|已请求停止/);
  assert.match((await send('/task retry')).join('\n'), /未找到你的任务|排队中|处理中/);
  assert.match((await send('/chat new 空格话题')).join('\n'), /已开启：空格话题/);
  // The offline connector can report failure before or after middleware ends.
  // The queue record unambiguously distinguishes conversation from a command.
  assert.equal(fs.readdirSync(jobsDir).length, 0);
  const replies = await send('chat');
  assert.ok(replies.every(reply => /网页连接器未在线/.test(reply)));
  const jobs = fs.readdirSync(jobsDir);
  assert.equal(jobs.length, 1);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(jobsDir, jobs[0], 'job.json'))).input,
    [{ type: 'text', text: 'chat' }]);
});

test('Bridge resolves /bridge.help under Koishi default prefix in both DM and groups', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-default-prefix-'));
  const sent = [];
  const app = new App(); // Koishi default prefix: [""]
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
  const dataDir = path.join(root, 'bridge-state');
  app.plugin(bridge, { allowedUsers: ['*'], groupChat: true, dataDir, webBridgePort: 0, notifyProgress: false });
  await app.start();

  let seq = 0;
  async function send(text, { isDirect = true } = {}) {
    sent.length = 0;
    const id = String(++seq);
    const elements = isDirect ? h.parse(text) : [h.at('bot-1'), ...h.parse(' ' + text)];
    const session = bot.session({
      type: 'message',
      timestamp: Date.now(),
      user: { id: 'alice' },
      channel: { id: isDirect ? 'alice' : 'g1', type: isDirect ? 1 : 0 },
      guild: isDirect ? undefined : { id: 'g1' },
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
    return sent.join('\n');
  }

  assert.match(await send('/bridge.help'), /^\/bridge\.help\b/m);
  assert.match(await send('/bridge.help', { isDirect: false }), /^\/bridge\.help\b/m);
  assert.match(await send('/bridge.help 会话', { isDirect: false }), /会话命令：/);
  assert.match(await send('/bridge.help all'), /\/task/);
  assert.match(await send('/bhelp'), /没有这个命令：\/bhelp/);
  assert.match(await send('/notify'), /没有这个命令：\/notify/);
  assert.match(await send('/task.retry'), /没有这个命令：\/task\.retry/);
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
