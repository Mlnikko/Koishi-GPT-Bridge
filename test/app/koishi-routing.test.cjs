'use strict';
// 从仓库根目录运行。真实 Koishi 指令管线，模拟 QQ，扩展离线。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { App, Bot, h } = require('koishi');
const bridge = require('../../src/index.cjs');
const { WebBridge } = require('../../src/adapters/transports/web-bridge.cjs');
const { visionPng } = require('../../scripts/vision-fixture.cjs');

async function fixture(t, options = {}, before) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-routing-'));
  const app = new App(options);
  app.baseDir = root;
  let bot, seq = 0;
  const sent = [];
  class QQ extends Bot {
    async start() { this.online(); }
    async stop() {}
    async sendMessage(channel, content) { sent.push(String(content)); return ['ack']; }
  }
  const botFork = app.plugin(ctx => {
    bot = new QQ(ctx, {}, 'qq');
    bot.user = { id: 'mock-bot' };
  });
  t.after(async () => {
    await botFork.dispose();
    await app.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const sibling = before?.(app);
  const enable = () => app.plugin(bridge, { allowedUsers: ['alice'], groupChat: true, dataDir: root, webBridgePort: 0 });
  const fork = enable();
  await app.start();
  assert.ok(app.chatgptBridge, '插件应完成装配');
  async function send(text, group = false) {
    const id = String(++seq);
    const s = bot.session({
      type: 'message', timestamp: Date.now(), user: { id: 'alice' },
      channel: { id: group ? 'room' : 'alice', type: group ? 0 : 1 },
      guild: group ? { id: 'room' } : undefined,
      message: { id, elements: h.parse(text) },
    });
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { off(); reject(Error('等待 Koishi 管线超时')); }, 3000);
      const off = app.on('middleware', received => {
        if (received.messageId !== id) return;
        clearTimeout(timeout);
        off();
        resolve(received.stripped);
      });
      bot.dispatch(s);
    });
  }
  const jobCount = () => fs.readdirSync(path.join(root, 'jobs')).length;
  return { app, bot, root, enable, fork, sibling, send, sent, jobCount };
}

test('Koishi 显式前缀指令不应作为提示词入队', async t => {
  const { send, sent, jobCount } = await fixture(t, { prefix: ['!'], prefixMode: 'strict' });
  const stripped = await send('!skill list');
  assert.equal(stripped.prefix, '!');
  assert.match(sent.join(''), /当前技能/);
  assert.equal(jobCount(), 0);
});

test('严格前缀下，未通过 Koishi 路由的指令不能在兜底中执行或入队', async t => {
  const { app, send, sent, jobCount } = await fixture(t, { prefix: ['!'], prefixMode: 'strict' });
  const checked = [];
  app.before('command/execute', ({ command }) => {
    if (command.name !== 'bridge.chat.new') return;
    checked.push(command.name);
    return 'Koishi 已拦截';
  });
  for (const text of ['!chat.new 短名', '!bridge.chat.new 全名']) {
    await send(text);
    assert.equal(sent.at(-1), 'Koishi 已拦截');
  }
  assert.equal(checked.length, 2);
  for (const text of ['/chat.new 短名', '/bridge.chat.new 全名', '/chat new 话题']) {
    await send(text);
    assert.match(sent.at(-1), /指令前缀/);
  }
  assert.equal(checked.length, 2);
  await send('!chat');
  assert.doesNotMatch(sent.join(''), /已开启|短名|全名/);
  await send('!admin');
  assert.match(sent.at(-1), /需要开发 \/ 管理权限/);
  assert.equal(jobCount(), 0);
});

test('旧模式指令不会入队，也不占用其他插件的同名指令', async t => {
  const { app, send, sent, jobCount } = await fixture(t, { prefix: ['!'], prefixMode: 'strict' });
  for (const text of ['!mode 工作', '!bridge.mode 聊天']) await send(text);
  assert.equal(jobCount(), 0);
  app.command('mode [value:text]').action((_, value) => 'sibling ' + value);
  await send('!mode 工作');
  assert.equal(sent.at(-1), 'sibling 工作');
  assert.equal(jobCount(), 0);
});

test('群聊约定需要 @ 时，仅出现昵称不能启动网页任务', async t => {
  const { send, jobCount } = await fixture(t, { nickname: ['小桥'] });
  const stripped = await send('小桥 你好', true);
  assert.equal(stripped.atSelf, false);
  assert.equal(stripped.appel, true);
  assert.equal(jobCount(), 0);
});

test('本地模型插件缺席时，/lm 加图应留在本机', async t => {
  const { send, sent, jobCount } = await fixture(t);
  const png = visionPng({ width: 10, height: 10 });
  const image = '<img src="data:image/png;base64,' + png.toString('base64') + '"/>';
  for (const text of ['/lm test ' + image, '/lm' + image, image + ' /lm test', '/task stop ' + image]) {
    await send(text);
    assert.match(sent.at(-1), /未提交网页/);
  }
  assert.equal(jobCount(), 0);
});

test('图片位于自定义前缀之前时，指令留在本机，普通图文继续入队', async t => {
  const prefix = session => session.isDirect ? ['!', '##'] : '#';
  const { send, sent, jobCount } = await fixture(t, { prefix, prefixMode: 'strict' });
  const image = '<img src="data:image/png;base64,' + visionPng({ width: 10, height: 10 }).toString('base64') + '"/>';
  for (const text of [image + ' !lm test', image + '##task stop', image + ' !bridge.chat.new 话题', '!lm' + image]) {
    await send(text);
    assert.equal(jobCount(), 0);
    assert.match(sent.at(-1), /未提交网页/);
  }
  const replies = sent.length;
  await send(image + ' #lm test', true);
  assert.equal(sent.length, replies);
  await send('<at id="mock-bot"/>' + image + ' #lm test', true);
  assert.match(sent[replies], /未提交网页/);
  assert.equal(jobCount(), 0);
  await send(image + ' 帮我看看 !lm 这几个字');
  assert.equal(jobCount(), 1);
});

test('其他插件的图片指令由 Koishi 优先处理，普通图片继续入队', async t => {
  const { send, sent, jobCount } = await fixture(t, { prefix: ['/'] }, app =>
    app.command('lm [prompt:text]').action(() => 'local reply'));
  const image = '<img src="data:image/png;base64,' + visionPng({ width: 10, height: 10 }).toString('base64') + '"/>';
  await send('/lm test ' + image);
  assert.deepEqual(sent, ['local reply']);
  assert.equal(jobCount(), 0);
  await send(image);
  assert.equal(jobCount(), 1);
});

for (const first of [true, false]) test('同名 chat 共存和卸载，主桥' + (first ? '先加载' : '后加载'), async t => {
  const register = ctx => ctx.command('chat [text:text]', { checkArgCount: true, checkUnknown: true })
    .action((_, text) => 'sibling ' + text);
  const { app, fork, send, sent, jobCount } = await fixture(t, first ? {} : { prefix: ['/'] }, first ? undefined : register);
  if (first) register(app);
  const chat = app.$commander.get('chat');
  await send('/chat hello');
  assert.equal(sent.at(-1), 'sibling hello');
  await send('/bridge.chat new 主桥');
  assert.match(sent.at(-1), /已开启：主桥/);
  await send('/bridge.chat.new 快捷');
  assert.match(sent.at(-1), /已开启：快捷/);
  await send('/bridge.help');
  assert.match(sent.at(-1), /^\/bridge\.chat /m);
  assert.equal(jobCount(), 0);
  await fork.dispose();
  assert.equal(app.$commander.get('chat'), chat);
  assert.equal(chat.config.checkArgCount, true);
  assert.equal(chat.config.checkUnknown, true);
  for (const key of ['/chat', 'chat.new', 'bridge', '/bridge', 'bridge.chat']) {
    assert.equal(app.$commander.get(key), undefined, key);
  }
});

test('其他插件停用后短命令自动恢复，显式前缀和命名空间保持可用', async t => {
  const { app, send, sent, jobCount } = await fixture(t, { prefix: ['!'], prefixMode: 'strict' });
  const sibling = app.plugin(ctx => { ctx.command('other').alias('skill').action(() => 'other'); });
  await send('!skill list');
  assert.equal(sent.at(-1), 'other');
  await send('!bridge.skill list');
  assert.match(sent.at(-1), /当前技能/);
  await sibling.dispose();
  await send('!skill list');
  assert.match(sent.at(-1), /当前技能/);
  assert.equal(jobCount(), 0);
});

test('bridge 根命令被占用时保留原插件并切换整组入口', async t => {
  const { send, sent, jobCount, sibling } = await fixture(t, { prefix: ['/'] },
    app => app.command('bridge [text:text]').action(() => 'other bridge'));
  await send('/bridge hello');
  assert.equal(sent.at(-1), 'other bridge');
  await send('/chatgpt-bridge.chat.new 新话题');
  assert.match(sent.at(-1), /已开启：新话题/);
  await send('/chatgpt-bridge.help');
  assert.match(sent.at(-1), /\/chatgpt-bridge\.help all/);
  assert.equal(sibling.children.length, 0);
  assert.equal(jobCount(), 0);
});

test('菜单通过 Koishi 执行完整指令时使用菜单参数，忽略原消息的指令', async t => {
  const { send, sent, jobCount } = await fixture(t, { prefix: ['/'] }, app =>
    app.command('panel').action(async ({ session }) => {
      await session.execute({ name: 'bridge.chat.new', args: ['按钮话题'], options: {} });
    }));
  await send('/panel');
  assert.match(sent.at(-1), /已开启：按钮话题/);
  assert.equal(jobCount(), 0);
});

test('其他插件仅注册带斜杠的别名时也可接收短命令', async t => {
  const { send, sent, jobCount } = await fixture(t, { prefix: ['/'] }, app =>
    app.command('other').alias('/task').action(() => 'other'));
  await send('/task');
  assert.deepEqual(sent, ['other']);
  assert.equal(jobCount(), 0);
});

test('Koishi 卸载再启用，旧 QQ 回执不会覆盖新实例的续取进度', { timeout: 5000 }, async t => {
  const { app, bot, root, fork, enable, send, sent } = await fixture(t, { prefix: ['/'] });
  let release, started;
  const waiting = new Promise(resolve => { release = resolve; });
  const sending = new Promise(resolve => { started = resolve; });
  t.after(release);
  t.mock.method(WebBridge.prototype, 'run', async () => [{ type: 'text', text: 'z'.repeat(1600) }]);
  t.mock.method(bot, 'sendMessage', async () => {
    started();
    await waiting;
    return ['late'];
  }, { times: 1 });
  await send('分段回复');
  await sending;
  const [id] = fs.readdirSync(path.join(root, 'jobs'));
  const progress = () => {
    const job = JSON.parse(fs.readFileSync(path.join(root, 'jobs', id, 'job.json'), 'utf8'));
    return [job.delivery, job.deliveryCursor];
  };
  await fork.dispose();
  await app.lifecycle.flush();
  const next = enable();
  await app.lifecycle.flush();
  await send('/bridge.task retry ' + id);
  assert.deepEqual(sent.map(part => part.length), [1500, 100]);
  assert.deepEqual(progress(), ['sent', 2]);
  release();
  await new Promise(setImmediate);
  await next.dispose();
  assert.deepEqual(progress(), ['sent', 2]);
});
