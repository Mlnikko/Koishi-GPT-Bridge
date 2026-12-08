'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { App, Bot, h } = require('koishi');
const bridge = require('../../src/index.cjs');
const lmstudio = require('koishi-plugin-lmstudio');

test('Koishi connects a late-loaded LM Studio plugin, keeps old local history and isolates standalone commands', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-lm-integration-'));
  const requests = [], sent = [];
  const server = http.createServer(async (req, res) => {
    if (req.url === '/v1/models') return res.end(JSON.stringify({ data: [{ id: 'local' }] }));
    assert.equal(req.url, '/v1/chat/completions');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push(JSON.parse(Buffer.concat(chunks)).messages);
    res.end(JSON.stringify({ choices: [{ message: { content: '本地结果' }, finish_reason: 'stop' }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const app = new App();
  app.baseDir = root;
  class QQ extends Bot {
    async start() { this.online(); }
    async stop() {}
    async sendMessage(channel, content) { sent.push(String(content)); return ['reply']; }
  }
  let bot;
  const botFork = app.plugin(ctx => { bot = new QQ(ctx, {}, 'qq'); bot.user = { id: 'fixture-bot' }; });
  t.after(async () => { await botFork.dispose(); await app.stop(); server.closeAllConnections(); server.close(); fs.rmSync(root, { recursive: true, force: true }); });
  const config = { allowedUsers: ['*'], commandPermissions: false, dataDir: 'bridge-state',
    webBridgePort: 0, notifyProgress: false, lmStudioBaseUrl: 'http://127.0.0.1:' + server.address().port + '/v1' };
  app.plugin(bridge, config);
  await app.start();
  let sequence = 0;
  async function send(text, user = 'alice') {
    const id = String(++sequence);
    const session = bot.session({ type: 'message', timestamp: Date.now(), user: { id: user },
      channel: { id: user, type: 1 }, message: { id, elements: h.parse(text) } });
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => { off(); reject(Error('middleware timed out')); }, 3000);
      const off = app.on('middleware', s => { if (s.messageId === id) { off(); clearTimeout(timeout); resolve(); } });
      bot.dispatch(session);
    });
  }
  await send('/mode 本地');
  assert.match(sent.at(-1), /安装并启用/);
  let extension = app.plugin(lmstudio, { allowedUsers: ['alice'], baseUrl: config.lmStudioBaseUrl });
  await app.lifecycle.flush();
  await send('/mode 本地');
  assert.match(sent.at(-1), /已切换到本地/);
  async function ask(text) {
    const count = sent.filter(s => s === '本地结果').length;
    await send(text);
    for (let i = 0; i < 100 && sent.filter(s => s === '本地结果').length === count; i++) await delay(10);
    assert.equal(sent.filter(s => s === '本地结果').length, count + 1);
  }
  await ask('第一轮');
  await extension.dispose(); await app.lifecycle.flush();
  await send('/admin model');
  assert.match(sent.at(-1), /安装并启用/);
  extension = app.plugin(lmstudio, { allowedUsers: ['alice'], baseUrl: config.lmStudioBaseUrl });
  await app.lifecycle.flush();
  await ask('第二轮');
  assert.deepEqual(requests[1].map(s => s.content), ['第一轮','本地结果','第二轮']);
  assert.equal(fs.readdirSync(path.join(root, 'bridge-state/lmstudio')).filter(s => s.endsWith('.json')).length, 1);
  await ask('/lm 独立对话');
  assert.deepEqual(requests[2].map(s => s.content), ['独立对话']);
  await send('/lm 私密内容', 'blocked');
  assert.equal(requests.length, 3);
  assert.equal(fs.readdirSync(path.join(root, 'bridge-state/jobs')).length, 2);
});

test('Koishi connects published chat()-only lmstudio plugins without desktopPresets and preserves desktop preset selection', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-lm011-'));
  const presetsDir = path.join(root, 'lm-presets');
  fs.mkdirSync(presetsDir, { recursive: true });
  fs.writeFileSync(path.join(presetsDir, 'koko.preset.json'), JSON.stringify({
    name: '可可 · 测试',
    operation: { fields: [
      { key: 'llm.prediction.systemPrompt', value: '你是测试猫娘' },
      { key: 'llm.prediction.temperature', value: 0.6 },
    ] },
  }));
  const stages = [], disposes = [], sent = [], chatCalls = [], roots = [];
  const ctx = {
    set(name, value) { this[name] = value; },
    intersect: filter => ({ middleware: fn => stages.push({ filter, fn }) }),
    setInterval: () => {},
    on: (event, fn) => { if (event === 'dispose') disposes.push(fn); },
    logger: () => ({ info: () => {}, warn: () => {} }),
  };
  t.after(() => { for (const fn of disposes) fn(); fs.rmSync(root, { recursive: true, force: true }); });
  bridge.apply(ctx, {
    allowedUsers: ['*'],
    commandPermissions: false,
    dataDir: path.join(root, 'bridge-state'),
    webBridgePort: 0,
    notifyProgress: false,
    lmStudioPresetsDir: presetsDir,
    lmStudioDefaultPreset: 'lmstudio/可可 · 测试',
  });

  const dispatch = async (s, text) => {
    s.stripped = { content: text };
    const run = async index => {
      if (index === stages.length) return;
      const stage = stages[index];
      if (!stage.filter(s)) return run(index + 1);
      return stage.fn(s, async fallback => {
        const result = await run(index + 1);
        return result === undefined && typeof fallback === 'function' ? fallback() : result;
      });
    };
    return run(0);
  };
  const makeSession = (text, id) => ({
    platform: 'qq', userId: 'alice', channelId: 'alice', isDirect: true, messageId: id, timestamp: Date.now(),
    elements: text ? [{ type: 'text', attrs: { content: text } }] : [],
    send: async content => { sent.push(String(content)); return ['ack']; },
  });

  // Still fails when koishi-plugin-lmstudio is absent.
  assert.match(await dispatch(makeSession('', 'm0'), '/preset show lmstudio/可可 · 测试'), /安装并启用 koishi-plugin-lmstudio/);

  // Simulate koishi-plugin-lmstudio@0.1.1 service surface (no .run(), no .desktopPresets).
  ctx.set('lmstudio', {
    models: async () => ['gemma-local'],
    resolveModel: async selected => selected || 'gemma-local',
    clearHistory: () => {},
    chat: async req => ({ text: req.id, truncated: false, model: 'gemma-local' }),
    createClient(options) {
      roots.push(options.root);
      return {
        models: async () => ['gemma-local'],
        resolveModel: async selected => selected || 'gemma-local',
        clearHistory: () => {},
        chat: async req => {
          chatCalls.push(req);
          return { text: '猫娘回复：' + req.preset?.prompt, truncated: false, model: req.model };
        },
      };
    },
  });

  const modeReply = await dispatch(makeSession('', 'm1'), '/mode 本地');
  assert.match(modeReply, /gemma-local/);
  const listReply = await dispatch(makeSession('', 'm2'), '/preset list');
  assert.match(listReply, /lmstudio\/可可 · 测试 \[LM Studio\]/);
  const reply = await dispatch(makeSession('你好呀', 'm3'), '你好呀');
  assert.equal(reply, undefined);
  for (let i = 0; i < 100 && !sent.some(text => text.includes('猫娘回复：你是测试猫娘')); i++) await delay(10);
  assert.ok(sent.some(text => text.includes('猫娘回复：你是测试猫娘')));
  assert.equal(chatCalls.length, 1);
  assert.equal(chatCalls[0].preset.name, 'lmstudio/可可 · 测试');
  assert.equal(chatCalls[0].preset.request.temperature, 0.6);
  assert.ok(roots.every(entry => entry.endsWith(path.join('bridge-state', 'lmstudio'))));
});
