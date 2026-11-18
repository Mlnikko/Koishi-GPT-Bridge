'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createWebProvider } = require('../../src/adapters/providers/web.cjs');
const { Providers } = require('../../src/core/providers.cjs');

for (const [id, label] of [['chatgpt', 'ChatGPT'], ['gemini', 'Gemini'], ['deepseek', 'DeepSeek']]) {
  test(label + ' status distinguishes offline, outdated and connected browsers', async () => {
    let online = false, supported = false;
    const web = { ready: Promise.resolve(), health: () => ({ pluginVersion: 'test', online }),
      supportsProvider: () => { assert.equal(online, true); return supported; } };
    const provider = createWebProvider(id, { web });
    assert.match(await provider.status(), /浏览器未连接/);
    online = true;
    assert.match(await provider.status(), id === 'chatgpt' ? /浏览器已连接/ : /需更新并重载扩展/);
    supported = true;
    assert.match(await provider.status(), /浏览器已连接/);
    web.ready = Promise.reject(Error('port in use'));
    assert.match(await provider.status(), /桥接未启动/);
  });
}

test('unknown websites cannot be constructed or silently routed to another provider', () => {
  assert.throws(() => createWebProvider('unknown', {}), /未知的网页供应商/);
});

test('shared transport disposal belongs to the registry and runs exactly once', () => {
  const closed = [];
  const adapter = createWebProvider('gemini', {});
  adapter.close = () => closed.push('adapter');
  const providers = new Providers([adapter], { onClose: () => closed.push('transport') });
  providers.close(); providers.close();
  assert.deepEqual(closed, ['adapter', 'transport']);
});

test('a provider close failure still releases the shared transport', () => {
  let closed = false;
  const adapter = createWebProvider('deepseek', {});
  adapter.close = () => { throw Error('close failed'); };
  const providers = new Providers([adapter], { onClose: () => { closed = true; } });
  assert.throws(() => providers.close(), /close failed/);
  assert.equal(closed, true);
  assert.doesNotThrow(() => providers.close());
});

test('web tasks wait for browser connection before submitting and use the remaining budget afterwards', async () => {
  const events = [], signal = new AbortController().signal;
  let budget = 30000;
  const onProgress = () => {};
  const provider = createWebProvider('gemini', { ensureBrowser: async options => {
    assert.equal(options.signal, signal);
    assert.equal(options.timeoutMs, 30000);
    assert.equal(options.onProgress, onProgress);
    events.push('browser connected'); budget = 12000;
  }, web: { run: async (job, options) => {
    events.push('submit'); assert.equal(options.timeoutMs, 12000);
    return [{ type: 'text', text: 'ok' }];
  } } });
  await provider.run({ mode: 'chat' }, { signal, remaining: () => budget, onProgress });
  assert.deepEqual(events, ['browser connected', 'submit']);
});

test('a browser startup failure never submits a web task', async () => {
  const provider = createWebProvider('deepseek', { ensureBrowser: async () => { throw Error('extension offline'); },
    web: { run: () => assert.fail('must not submit') } });
  await assert.rejects(provider.run({ mode: 'chat' }, { remaining: () => 30000 }), /extension offline/);
});
