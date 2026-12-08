'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { unzipSync } = require('fflate');
const { registerOnboarding } = require('../../src/app/onboarding.cjs');
const { extensionPackage, saveExtensionArchive, exportExtension } = require('../../src/lib/extension-package.cjs');
const { WebBridge } = require('../../src/adapters/transports/web-bridge.cjs');
const { version } = require('../../package.json');

const packageRoot = path.resolve(__dirname, '../..');
function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-onboarding-'));
  const web = new WebBridge({ root: path.join(root, 'custom runtime data'), port: 0, pluginVersion: version });
  const listeners = new Map(), entries = [], disposers = [];
  const ctx = {
    console: {
      addEntry: file => entries.push(file),
      addListener: (name, callback, access) => listeners.set(name, { callback, access }),
    },
    inject: (services, callback) => { assert.deepEqual(services, ['console']); return callback(ctx); },
    on: (name, callback) => { if (name === 'dispose') disposers.push(callback); },
  };
  registerOnboarding(ctx, { web, version, baseDir: root, packageRoot, ...options });
  const dispose = () => { for (const callback of disposers) callback(); web.close(); };
  t.after(() => { dispose(); fs.rmSync(root, { recursive: true, force: true }); });
  return { web, root, listeners, entries, dispose };
}

async function savedResult(listeners, saveId) {
  for (let attempt = 0; attempt < 20; attempt++) {
    const result = await listeners.get('chatgpt-bridge/extension-save-status').callback(saveId);
    if (!result.pending) return result;
    await new Promise(resolve => setImmediate(resolve));
  }
  throw Error('test save did not finish');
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
  assert.deepEqual(Object.keys(files).sort(), [...require('../../src/lib/extension-files.cjs').EXTENSION_FILES, 'config.js'].sort());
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
  await assert.rejects(first.listeners.get('chatgpt-bridge/save-extension').callback(), /插件已停用/);
  await assert.rejects(first.listeners.get('chatgpt-bridge/export-extension').callback(), /插件已停用/);
});

test('Desktop saves a complete paired ZIP in the running dataDir and ignores remote output paths', async t => {
  const { web, root, listeners } = fixture(t);
  const listener = listeners.get('chatgpt-bridge/save-extension');
  assert.equal(listener.access.authority, 4);
  const result = await listener.callback({ outputDir: path.join(root, 'ignored'), port: 123 });
  const outputFile = path.join(web.root, 'downloads', `chatgpt-bridge-${version}.zip`);
  assert.deepEqual(result, { outputFile });
  const files = unzipSync(fs.readFileSync(outputFile));
  assert.deepEqual(Object.keys(files).sort(), [...require('../../src/lib/extension-files.cjs').EXTENSION_FILES, 'config.js'].sort());
  const config = JSON.parse(vm.runInNewContext(Buffer.from(files['config.js']).toString() + '\nJSON.stringify(BRIDGE)'));
  assert.deepEqual(config, { url: `http://127.0.0.1:${web.port}`, token: web.token });
  assert.equal(JSON.parse(Buffer.from(files['manifest.json'])).version, version);
  assert.ok(!JSON.stringify(result).includes(web.token));
  assert.equal(fs.existsSync(path.join(root, 'ignored')), false);
  assert.equal(fs.existsSync(path.join(web.root, 'browser-extension')), false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(outputFile).mode & 0o777, 0o600);
  assert.deepEqual(await listener.callback(), result, 'repeated saves keep the same discoverable path');
});

test('a failed ZIP save preserves the previous archive and removes temporary files', async t => {
  const { web, listeners } = fixture(t);
  const save = () => listeners.get('chatgpt-bridge/save-extension').callback();
  const { outputFile } = await save();
  const previous = fs.readFileSync(outputFile);
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === outputFile) throw Object.assign(Error('simulated save failure'), { code: 'EPERM' });
    return rename(from, to);
  });
  await assert.rejects(save(), /simulated save failure/);
  assert.deepEqual(fs.readFileSync(outputFile), previous);
  assert.deepEqual(fs.readdirSync(path.join(web.root, 'downloads')), [path.basename(outputFile)]);
});

test('Desktop saves only to the path selected in the native dialog and returns promptly while it is open', async t => {
  let select, calls = 0;
  const choice = new Promise(resolve => { select = resolve; });
  const { web, root, listeners } = fixture(t, { chooseFile: async ({ filename, signal }) => {
    calls++;
    assert.equal(filename, `chatgpt-bridge-${version}.zip`);
    assert.equal(signal.aborted, false);
    return choice;
  } });
  const selectedDir = path.join(root, '自己选择的目录 with spaces');
  fs.mkdirSync(selectedDir);
  const selectedFile = path.join(selectedDir, '浏览器扩展.zip');
  const save = listeners.get('chatgpt-bridge/save-extension').callback;
  const ignoredFile = path.join(root, 'remote.zip');
  const { saveId } = await save({ choosePath: true, outputFile: ignoredFile, outputDir: root, port: 123 });
  assert.equal(typeof saveId, 'string');
  assert.equal(calls, 1);
  assert.deepEqual(await listeners.get('chatgpt-bridge/extension-save-status').callback(saveId), { pending: true });
  assert.deepEqual(await save({ choosePath: true }), { saveId }, 'retries reuse an open native dialog');
  assert.equal(calls, 1);
  assert.equal(fs.existsSync(selectedFile), false);
  select(selectedFile);
  assert.deepEqual(await savedResult(listeners, saveId), { outputFile: selectedFile });
  const files = unzipSync(fs.readFileSync(selectedFile));
  const config = JSON.parse(vm.runInNewContext(Buffer.from(files['config.js']).toString() + '\nJSON.stringify(BRIDGE)'));
  assert.deepEqual(config, { url: `http://127.0.0.1:${web.port}`, token: web.token });
  assert.equal(fs.existsSync(ignoredFile), false);
  assert.equal(fs.existsSync(path.join(web.root, 'downloads')), false);
  assert.equal(fs.existsSync(path.join(web.root, 'browser-extension')), false);
  if (process.platform !== 'win32') assert.equal(fs.statSync(selectedFile).mode & 0o777, 0o600);
  await assert.rejects(listeners.get('chatgpt-bridge/extension-save-status').callback('another-request'), /保存请求已失效/);
});

test('a new native save cannot invalidate the completed result of another client', async t => {
  let calls = 0, firstFile;
  const { root, listeners } = fixture(t, { chooseFile: async () => ++calls === 1 ? firstFile : null });
  firstFile = path.join(root, 'first.zip');
  const save = listeners.get('chatgpt-bridge/save-extension').callback;
  const first = await save({ choosePath: true });
  assert.deepEqual(await savedResult(listeners, first.saveId), { outputFile: firstFile });
  const second = await save({ choosePath: true });
  assert.deepEqual(await savedResult(listeners, second.saveId), { cancelled: true });
  assert.deepEqual(await savedResult(listeners, first.saveId), { outputFile: firstFile });
  assert.equal(calls, 2);
});

test('native save result history stays bounded and preserves the most recent requests', async t => {
  const { listeners } = fixture(t, { chooseFile: async () => null });
  const save = listeners.get('chatgpt-bridge/save-extension').callback;
  const ids = [];
  for (let i = 0; i < 17; i++) {
    const { saveId } = await save({ choosePath: true });
    ids.push(saveId);
    assert.deepEqual(await savedResult(listeners, saveId), { cancelled: true });
  }
  await assert.rejects(savedResult(listeners, ids[0]), /保存请求已失效/);
  for (const id of ids.slice(1)) assert.deepEqual(await savedResult(listeners, id), { cancelled: true });
});

test('cancelling a native save creates no ZIP or download directory and a new click can try again', async t => {
  const { web, listeners } = fixture(t, { chooseFile: async () => null });
  const save = listeners.get('chatgpt-bridge/save-extension').callback;
  const first = await save({ choosePath: true });
  assert.deepEqual(await savedResult(listeners, first.saveId), { cancelled: true });
  assert.equal(fs.existsSync(path.join(web.root, 'downloads')), false);
  const next = await save({ choosePath: true });
  assert.notEqual(next.saveId, first.saveId);
  assert.deepEqual(await savedResult(listeners, next.saveId), { cancelled: true });
});

test('native dialog failures reach the client without silently saving to a default directory', async t => {
  const { web, listeners } = fixture(t, { chooseFile: async () => { throw Error('native dialog unavailable'); } });
  const { saveId } = await listeners.get('chatgpt-bridge/save-extension').callback({ choosePath: true });
  await assert.rejects(savedResult(listeners, saveId), /native dialog unavailable/);
  assert.equal(fs.existsSync(path.join(web.root, 'downloads')), false);
});

test('disposing the plugin aborts a native dialog and prevents a late selection from writing a ZIP', async t => {
  let select, signal;
  const choice = new Promise(resolve => { select = resolve; });
  const { root, listeners, dispose } = fixture(t, { chooseFile: async options => { signal = options.signal; return choice; } });
  const { saveId } = await listeners.get('chatgpt-bridge/save-extension').callback({ choosePath: true });
  dispose();
  assert.equal(signal.aborted, true);
  const outputFile = path.join(root, 'late.zip');
  select(outputFile);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fs.existsSync(outputFile), false);
  await assert.rejects(savedResult(listeners, saveId), /插件已停用/);
});

test('chosen ZIP targets reject invalid paths and symbolic links without overwriting unrelated files', t => {
  const { root } = fixture(t);
  const options = { packageRoot, version, port: 5142, token: 'a'.repeat(64) };
  assert.throws(() => saveExtensionArchive({ ...options, outputFile: 'relative.zip' }), /完整文件路径/);
  assert.throws(() => saveExtensionArchive({ ...options, outputFile: path.join(root, 'keep.txt') }), /\.zip/);
  const keep = path.join(root, 'keep.zip');
  fs.writeFileSync(keep, 'keep');
  const target = path.join(root, 'link.zip');
  fs.symlinkSync(keep, target);
  assert.throws(() => saveExtensionArchive({ ...options, outputFile: target }), /普通文件/);
  assert.equal(fs.readFileSync(keep, 'utf8'), 'keep');
});

test('ZIP saving rejects symlinked output directories and archive targets', async t => {
  const { web, root, listeners } = fixture(t);
  await web.ready;
  const save = () => listeners.get('chatgpt-bridge/save-extension').callback();
  const downloads = path.join(web.root, 'downloads');
  const other = path.join(root, 'other');
  fs.mkdirSync(other);
  fs.symlinkSync(other, downloads, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(save(), /普通目录/);
  assert.deepEqual(fs.readdirSync(other), []);
  fs.unlinkSync(downloads);
  fs.mkdirSync(downloads);
  const original = path.join(other, 'keep.zip');
  fs.writeFileSync(original, 'keep');
  fs.symlinkSync(original, path.join(downloads, `chatgpt-bridge-${version}.zip`));
  await assert.rejects(save(), /普通文件/);
  assert.equal(fs.readFileSync(original, 'utf8'), 'keep');
});

test('Desktop export produces a paired folder in the running dataDir without a browser download', async t => {
  const { web, root, listeners } = fixture(t);
  const tokenFile = path.join(web.root, 'web-bridge-token');
  const original = fs.readFileSync(tokenFile);
  const listener = listeners.get('chatgpt-bridge/export-extension');
  assert.equal(listener.access.authority, 4);
  const result = await listener.callback({ outputDir: path.join(root, 'ignored'), port: 123 });
  assert.deepEqual(result, { outputDir: path.join(web.root, 'browser-extension') });
  const config = JSON.parse(vm.runInNewContext(fs.readFileSync(path.join(result.outputDir, 'config.js'), 'utf8') + '\nJSON.stringify(BRIDGE)'));
  assert.deepEqual(config, { url: `http://127.0.0.1:${web.port}`, token: web.token });
  assert.ok(!JSON.stringify(result).includes(web.token));
  const archive = await listeners.get('chatgpt-bridge/download-extension').callback();
  for (const [name, bytes] of Object.entries(unzipSync(Buffer.from(archive.base64, 'base64'))))
    assert.deepEqual(fs.readFileSync(path.join(result.outputDir, name)), Buffer.from(bytes));
  assert.deepEqual(await listener.callback(), result, 'the managed directory can be regenerated');
  assert.deepEqual(fs.readFileSync(tokenFile), original);
  assert.equal(fs.existsSync(path.join(root, 'ignored')), false, 'RPC parameters cannot select another directory');
});

test('opening the extension manager accepts only Chrome and Edge and reuses configured profiles', async t => {
  const configuredEdge = { browserType: 'edge', browserProfileDirectory: 'Profile 2', browserExecutablePath: '/custom/edge' };
  const opened = [];
  const { listeners, dispose } = fixture(t, { browserTargets: [configuredEdge], openManager: target => opened.push(target) });
  const { callback: open, access } = listeners.get('chatgpt-bridge/open-extension-manager');
  assert.equal(access.authority, 4);
  await assert.rejects(open({ browserType: 'edge', browserExecutablePath: '/some/program' }), /请选择 Chrome 或 Edge/);
  await assert.rejects(open('https://example.com'), /请选择 Chrome 或 Edge/);
  assert.deepEqual(opened, []);
  assert.equal(await open('edge'), true);
  assert.equal(await open('chrome'), true);
  assert.deepEqual(opened, [configuredEdge, { browserType: 'chrome' }]);
  dispose();
  await assert.rejects(open('chrome'), /插件已停用/);
});

test('Desktop export leaves unrelated directories and symlink targets untouched', async t => {
  const { web, root, listeners } = fixture(t);
  const output = path.join(web.root, 'browser-extension');
  const exportFolder = () => listeners.get('chatgpt-bridge/export-extension').callback();
  fs.mkdirSync(output);
  fs.writeFileSync(path.join(output, 'keep.txt'), 'keep');
  await assert.rejects(exportFolder(), /已有其他文件/);
  assert.equal(fs.readFileSync(path.join(output, 'keep.txt'), 'utf8'), 'keep');
  fs.rmSync(output, { recursive: true });
  const other = path.join(root, 'other');
  fs.mkdirSync(other);
  fs.writeFileSync(path.join(other, 'keep.txt'), 'keep');
  fs.symlinkSync(other, output, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(exportFolder(), /普通目录/);
  assert.deepEqual(fs.readdirSync(other), ['keep.txt']);
});

test('a failed Desktop export restores the previous extension and keeps pairing intact', async t => {
  const { web, listeners } = fixture(t);
  const exportFolder = () => listeners.get('chatgpt-bridge/export-extension').callback();
  const { outputDir } = await exportFolder();
  const before = fs.readFileSync(path.join(outputDir, 'config.js'));
  const rename = fs.renameSync;
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (path.basename(from).startsWith('.bridge-extension-') && to === outputDir)
      throw Object.assign(Error('simulated Windows file lock'), { code: 'EPERM' });
    return rename(from, to);
  });
  await assert.rejects(exportFolder(), /simulated Windows file lock/);
  assert.deepEqual(fs.readFileSync(path.join(outputDir, 'config.js')), before);
  assert.equal(fs.readFileSync(path.join(web.root, 'web-bridge-token'), 'utf8').trim(), web.token);
  assert.deepEqual(fs.readdirSync(web.root).filter(name => name.startsWith('.bridge-extension-') || name.includes('.previous-')), []);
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
  const outputDir = path.join(root, 'export');
  exportExtension({ packageRoot: root, version, port: 5142, token: 'a'.repeat(64), outputDir });
  assert.ok(!fs.readdirSync(outputDir).includes('private-file.txt'));
  assert.ok(!fs.readFileSync(path.join(outputDir, 'config.js')).includes('DEVELOPER_SECRET'));
});

test('onboarding remains optional when no console service is available', () => {
  assert.doesNotThrow(() => registerOnboarding({}, { web: {}, version, baseDir: os.tmpdir() }));
});
