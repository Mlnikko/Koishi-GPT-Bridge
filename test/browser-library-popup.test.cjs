'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const read = file => fs.readFileSync(require.resolve('../browser-extension/' + file), 'utf8');
const html = read('popup.html');
const script = read('popup.js');

function popup({ permission = true, createTab, writeSession } = {}) {
  const elements = new Map([...html.matchAll(/ id="([^"]+)"/g)].map(([, id]) => ['#' + id, {}]));
  const get = selector => elements.get(selector);
  const tabs = [], requests = [], starts = [];
  const chrome = {
    runtime: {
      getManifest: () => ({ version: '1' }),
      getURL: path => 'chrome-extension://bridge/' + path,
      sendMessage: async () => ({ status: '已连接' }),
    },
    permissions: { request({ permissions }) { requests.push([...permissions]); return Promise.resolve(permission); } },
    storage: { session: { async set({ libraryTrashStart }) {
      await writeSession?.();
      starts.push(libraryTrashStart);
    } } },
    tabs: { async create({ url }) { tabs.push(url); await createTab?.(); } },
  };
  vm.runInNewContext(script, { chrome, crypto: require('node:crypto').webcrypto, document: { querySelector: get } });
  return {
    button: get('#library-images'), cleanup: get('#library-auto-delete'), feedback: get('#library-feedback'),
    tabs, requests, starts,
  };
}

test('the popup has a single export action and one opt-in cleanup checkbox', async () => {
  assert.equal(html.match(/type="checkbox"/g)?.length, 1);
  assert.match(html, /<button id="library-images" type="button" aria-describedby="library-hint">/);
  assert.match(html, /<p id="library-hint">未确认保存的旧图可能会重新下载。<\/p>/);
  assert.doesNotMatch(html, /设置与记录|href="library\//);
  const ui = popup();
  assert.equal(ui.cleanup.checked, false);
  assert.deepEqual(ui.tabs, []);
  assert.deepEqual(ui.requests, []);
  const opening = ui.button.onclick();
  assert.deepEqual(ui.requests, [['downloads']]);
  await opening;
  assert.deepEqual(ui.starts, []);
  assert.deepEqual(ui.tabs, ['chrome-extension://bridge/library/index.html#images']);
});

test('cleanup permission is requested in the click handler and double clicks only launch one tab', async () => {
  const ui = popup();
  const before = Date.now();
  ui.cleanup.checked = true;
  const opening = ui.button.onclick();
  assert.deepEqual(ui.requests, [['downloads']]);
  assert.equal(ui.cleanup.disabled, true);
  await ui.button.onclick();
  await opening;
  assert.equal(ui.starts.length, 1);
  const [{ nonce, at }] = ui.starts;
  assert.match(nonce, /^[a-f0-9-]{36}$/);
  assert.ok(at >= before && at <= Date.now());
  assert.deepEqual(ui.tabs, ['chrome-extension://bridge/library/index.html#images-trash=' + nonce]);
  assert.equal(ui.cleanup.checked, false);
  ui.cleanup.checked = true;
  await ui.button.onclick();
  assert.notEqual(ui.starts[1].nonce, nonce);
});

test('denied permission cancels cleanup but still allows a new-images-only export', async () => {
  const ui = popup({ permission: false });
  ui.cleanup.checked = true;
  await ui.button.onclick();
  assert.deepEqual(ui.tabs, []);
  assert.deepEqual(ui.starts, []);
  assert.match(ui.feedback.textContent, /取消/);
  assert.equal(ui.cleanup.checked, false);
  assert.equal(ui.cleanup.disabled, false);
  await ui.button.onclick();
  assert.deepEqual(ui.requests, [['downloads'], ['downloads']]);
  assert.deepEqual(ui.starts, []);
  assert.deepEqual(ui.tabs, ['chrome-extension://bridge/library/index.html#images']);
  assert.equal(ui.feedback.textContent, '');
});

test('a failed session write blocks the cleanup launch', async () => {
  const ui = popup({ writeSession() { throw Error('storage unavailable'); } });
  ui.cleanup.checked = true;
  await ui.button.onclick();
  assert.deepEqual(ui.tabs, []);
  assert.match(ui.feedback.textContent, /无法启动/);
  assert.equal(ui.cleanup.checked, false);
  assert.equal(ui.button.disabled, false);
});

test('a failed tab launch re-enables the popup with cleanup unchecked', async () => {
  const ui = popup({ createTab() { throw Error('closed'); } });
  ui.cleanup.checked = true;
  await ui.button.onclick();
  assert.match(ui.feedback.textContent, /无法启动/);
  assert.equal(ui.cleanup.checked, false);
  assert.equal(ui.button.disabled, false);
});
