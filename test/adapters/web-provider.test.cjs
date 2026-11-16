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
