'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { unzipSync } = require('fflate');
const { registerOnboarding } = require('../../src/app/onboarding.cjs');
const { extensionPackage } = require('../../src/lib/extension-package.cjs');
const { WebBridge } = require('../../src/bridge/web-bridge.cjs');
const { version } = require('../../package.json');

const packageRoot = path.resolve(__dirname, '../..');
function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-onboarding-'));
  const web = new WebBridge({ root: path.join(root, 'custom runtime data'), port: 0, pluginVersion: version });
  const listeners = new Map(), entries = [];
  const ctx = {
    console: {
      addEntry: file => entries.push(file),
      addListener: (name, callback, access) => listeners.set(name, { callback, access }),
    },
    inject: (services, callback) => { assert.deepEqual(services, ['console']); return callback(ctx); },
  };
  registerOnboarding(ctx, { web, version, baseDir: root, packageRoot, ...options });
  t.after(() => { web.close(); fs.rmSync(root, { recursive: true, force: true }); });
  return { web, root, listeners, entries };
}

test('setup status exposes the running port and connection without credentials', async t => {
  const { web, listeners, entries } = fixture(t);
  const info = await listeners.get('chatgpt-bridge/setup').callback();
  assert.equal(info.bridgeUrl, `http://127.0.0.1:${web.port}`);
  assert.equal(info.version, version);
  assert.equal(info.browserOnline, false);
  assert.ok(!JSON.stringify(info).includes(web.token));
  assert.ok(fs.existsSync(entries[0]));
  for (const { access } of listeners.values()) assert.equal(access.authority, 4, 'installation actions require console administration');
});

test('download pairs the packaged extension with this instance, including port 0 and custom dataDir', async t => {
  const { web, root, listeners } = fixture(t);
  await web.ready;
  const original = fs.readFileSync(path.join(web.root, 'web-bridge-token'));
  const archive = await listeners.get('chatgpt-bridge/download-extension').callback({ dataDir: '/ignored', port: 123 });
  assert.equal(archive.filename, `chatgpt-bridge-${version}.zip`);
  const files = unzipSync(Buffer.from(archive.base64, 'base64'));
  assert.deepEqual(Object.keys(files).sort(), ['manifest.json', 'background.js', 'bridge-client.js', 'page.js', 'popup.html', 'popup.js', 'config.js'].sort());
  const config = JSON.parse(vm.runInNewContext(Buffer.from(files['config.js']).toString() + '\nJSON.stringify(BRIDGE)'));
  assert.equal(config.token, web.token);
  assert.equal(config.url, `http://127.0.0.1:${web.port}`);
  assert.equal(JSON.parse(Buffer.from(files['manifest.json'])).version, version);
  assert.deepEqual(fs.readFileSync(path.join(web.root, 'web-bridge-token')), original);
  assert.equal(fs.existsSync(path.join(root, 'browser-extension')), false, 'download should not require a server-side export directory');
  assert.equal(fs.existsSync(path.join(web.root, 'browser-extension')), false);
  const response = await fetch(config.url + '/state', { headers: { 'x-bridge-token': config.token } });
  assert.equal(response.status, 200);
  assert.equal((await listeners.get('chatgpt-bridge/setup').callback()).browserOnline, true);
});

test('each instance produces only its own pairing configuration and rejects stale downloads after disposal', async t => {
  const first = fixture(t), second = fixture(t);
  const download = item => item.listeners.get('chatgpt-bridge/download-extension').callback();
  const a = await download(first), b = await download(second);
  assert.notEqual(first.web.token, second.web.token);
  for (const [archive, own, other] of [[a, first, second], [b, second, first]]) {
    const files = unzipSync(Buffer.from(archive.base64, 'base64'));
    const config = Buffer.from(files['config.js']).toString();
    assert.ok(config.includes(own.web.token)); assert.ok(!config.includes(other.web.token));
  }
  first.web.close();
  await assert.rejects(download(first), /插件已停用/);
});

test('extension download ignores a developer config.js and other files in the package', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-extension-package-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.cpSync(path.join(packageRoot, 'browser-extension'), path.join(root, 'browser-extension'), { recursive: true });
  fs.writeFileSync(path.join(root, 'browser-extension/config.js'), 'DEVELOPER_SECRET');
  fs.writeFileSync(path.join(root, 'browser-extension/private-file.txt'), 'PRIVATE_FILE');
  const archive = extensionPackage({ packageRoot: root, version, port: 5142, token: 'a'.repeat(64) });
  const files = unzipSync(archive.bytes);
  assert.ok(!Object.hasOwn(files, 'private-file.txt'));
  assert.ok(!Object.values(files).some(bytes => Buffer.from(bytes).includes('DEVELOPER_SECRET')));
  assert.throws(() => extensionPackage({ packageRoot: root, version, port: 0, token: 'a'.repeat(64) }), /尚未就绪/);
  assert.throws(() => extensionPackage({ packageRoot: root, version, port: 5142, token: '' }), /配对信息无效/);
  assert.throws(() => extensionPackage({ packageRoot: root, version: '999.0.0', port: 5142, token: 'a'.repeat(64) }), /版本不一致/);
});

test('onboarding remains optional when no console service is available', () => {
  assert.doesNotThrow(() => registerOnboarding({}, { web: {}, version, baseDir: os.tmpdir() }));
});
