'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { setImmediate } = require('node:timers/promises');
const { App } = require('koishi');
const plugin = require('../../src/index.cjs');
const { WebBridge } = require('../../src/adapters/transports/web-bridge.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-startup-'));
  const app = new App();
  app.baseDir = root;
  const servers = [], errors = [];
  app.on('internal/error', error => errors.push(error));
  const createServer = http.createServer;
  t.mock.method(http, 'createServer', (...args) => {
    const server = createServer(...args);
    servers.push(server);
    return server;
  });
  t.after(async () => {
    await app.stop();
    // 即使断言失败，也不能让残留监听器挂住测试进程。
    for (const server of servers) {
      if (server.listening) await new Promise(resolve => server.close(resolve));
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  const config = { allowedUsers: ['test'], dataDir: root, webBridgePort: 0 };
  return { app, root, config, servers, errors };
}

test('重复加载同一数据目录失败时，原服务仍可写入且不会恢复正在执行的任务', async t => {
  const { app, config, root, servers, errors } = fixture(t);
  t.mock.method(require('../../src/app/browser-launcher.cjs').BrowserLauncher.prototype, 'ensureConnected',
    ({ signal }) => new Promise(resolve => signal.addEventListener('abort', resolve, { once: true })));
  app.plugin(plugin, config);
  await app.start();
  const session = { platform: 'qq', selfId: 'bot', isDirect: true, userId: 'test',
    channelId: 'test', timestamp: Date.now(), async send() { return ['ok']; } };
  const api = app.chatgptBridge;
  const submit = key => api.images.submit(session, { key, prompt: 'synthetic', caption: 'fixture' });
  const first = submit('one');
  await setImmediate();
  const file = path.join(root, 'jobs', first, 'job.json');
  assert.equal(JSON.parse(fs.readFileSync(file)).status, 'running');
  delete require.cache[require.resolve('../../src/index.cjs')];
  const second = app.plugin(require('../../src/index.cjs'), config);
  await app.lifecycle.flush();
  await setImmediate();
  await second.dispose();
  assert.equal(servers.filter(server => server.listening).length, 1);
  assert.equal(app.chatgptBridge, api);
  assert.equal(JSON.parse(fs.readFileSync(file)).status, 'running');
  assert.notEqual(submit('two'), first);
  assert.ok(errors.some(error => /任务目录正在使用/.test(error.message)));
});

test('任务目录初始化失败时，Koishi 卸载插件应释放桥接端口', async t => {
  const { app, root, config, servers, errors } = fixture(t);
  fs.writeFileSync(path.join(root, 'jobs'), '阻止创建同名目录');
  await app.start();
  const fork = app.plugin(plugin, config);
  await app.lifecycle.flush();
  await setImmediate();
  await fork.dispose();
  assert.ok(errors.some(error => error.code === 'EEXIST'), '未触发预期的任务目录冲突');
  assert.equal(servers.filter(server => server.listening).length, 0);
  assert.equal(app.chatgptBridge, undefined);
});

for (const hot of [false, true]) {
  test(`Koishi ${hot ? '热加载' : '启动'}时端口已占用，报告错误并撤回插件服务`, async t => {
    const { app, config, errors } = fixture(t);
    const occupied = net.createServer();
    await new Promise(resolve => occupied.listen(0, '127.0.0.1', resolve));
    t.after(() => occupied.close());
    if (hot) await app.start();
    app.plugin(plugin, { ...config, webBridgePort: occupied.address().port });
    if (!hot) await app.start();
    await app.lifecycle.flush();
    await setImmediate();
    assert.ok(errors.some(error => error.code === 'EADDRINUSE'));
    assert.equal(app.chatgptBridge, undefined);
  });
}

test('监听完成前立即卸载，ready 和正在等待 ready 的任务均结束', { timeout: 2000 }, async t => {
  const { root } = fixture(t);
  const web = new WebBridge({ root, port: 0 });
  const job = { id: 'startup', dir: root, input: [{ type: 'text', text: 'hello' }] };
  const results = Promise.allSettled([web.ready, web.run(job), web.run({ ...job, id: 'queued' })]);
  web.close();
  web.close();
  for (const result of await results) {
    assert.equal(result.status, 'rejected');
    assert.equal(result.reason.code, 'interrupted');
  }
  await setImmediate();
  assert.equal(web.server.listening, false);
  assert.equal(web.runningProviders.size, 0);
  assert.equal(fs.existsSync(path.join(root, 'web-bridge-port')), false);
});
