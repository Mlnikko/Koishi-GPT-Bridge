'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const plugin = require('../src/index.cjs');
const { normalizeConfig } = require('../src/core/config.cjs');
const { install } = require('../scripts/install-browser-extension.cjs');

test('安装命令、发行包链接与更新记录匹配待打包版本', () => {
  const { name, version } = require('../package.json');
  const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
  const links = read('README.md').match(/https:\/\/app\.unpkg\.com\/[^)]+/g);
  assert.ok(links?.length);
  for (const link of links) assert.equal(new URL(link).pathname.split('/')[1], name + '@' + version);
  assert.ok(read('docs/installation.md').includes('npm install ' + name + '@' + version + ' '));
  const header = read('docs/release-notes.md').match(/^## .+$/m)[0];
  assert.ok(header.startsWith('## ' + version + ' · '));
  assert.doesNotMatch(header, /未发布/);
});

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-install-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const projectRoot = path.join(root, 'package');
  fs.cpSync(path.join(__dirname, '..', 'browser-extension'), path.join(projectRoot, 'browser-extension'), {
    recursive: true, filter: file => path.basename(file) !== 'config.js',
  });
  // A local config must never be copied into another instance's extension.
  fs.writeFileSync(path.join(projectRoot, 'browser-extension', 'config.js'), 'LOCAL_SOURCE_SECRET');
  return { projectRoot, instanceDir: path.join(root, 'Koishi 实例 with spaces'), root };
}

test('Koishi schema requires a deliberate private allowlist, tolerates obsolete keys, and preserves dynamic limit defaults', () => {
  for (const allowedUsers of [undefined, [], [''], ['  ']]) assert.throws(() => plugin.Config({ allowedUsers }));
  const raw = plugin.Config({
    allowedUsers: ['alice'], maxInputImages: 6, sendTimeoutMs: 90000,
    lmStudioBaseUrl: 'http://127.0.0.1:1234/v1', lmStudioApiKey: 'secret', groupFriendGroups: ['g1'], helpBanner: true,
  });
  const config = normalizeConfig(raw, '/tmp/bridge');
  assert.equal(config.commandPermissions, true);
  assert.deepEqual(config.adminUsers, []);
  assert.equal(config.groupChat, false);
  assert.equal(config.notifyProgress, false);
  assert.equal(config.mediaSendTimeoutMs, 90000);
  for (const dropped of ['lmStudioBaseUrl', 'lmStudioApiKey', 'groupFriendGroups', 'helpBanner']) {
    assert.equal(Object.hasOwn(config, dropped), false);
  }
});

test('Koishi 表单和启动校验都接受省略目录，拒绝显式空白和无效路径', () => {
  const base = { allowedUsers: ['alice'] };
  for (const key of ['dataDir', 'skillsDir']) {
    assert.equal(plugin.Config({ ...base })[key], undefined);
    for (const value of ['', ' ', 'bad\x00path']) {
      assert.throws(() => plugin.Config({ ...base, [key]: value }));
      assert.throws(() => normalizeConfig({ ...base, [key]: value }, os.tmpdir()));
    }
  }
  assert.deepEqual(require('../package.json').koishi.service.optional, plugin.inject.optional);
});

test('configured relative data and skill paths use the Koishi instance, independent of the shell cwd', () => {
  const base = path.resolve(os.tmpdir(), 'Koishi instance');
  const config = normalizeConfig({ allowedUsers: ['alice'], dataDir: 'custom-data', skillsDir: 'shared-skills' }, base, base);
  assert.equal(config.dataDir, path.join(base, 'custom-data'));
  assert.equal(config.skillsDir, path.join(base, 'shared-skills'));
});

test('Koishi plugin configuration exposes the preferred browser and independent fallback settings', () => {
  const raw = plugin.Config({ allowedUsers: ['alice'], autoLaunchBrowser: true, browserType: 'edge',
    browserFallbacks: [{ browserType: 'chrome', browserProfileDirectory: 'Profile 1' }] });
  const config = normalizeConfig(raw, '/tmp/bridge');
  assert.equal(config.browserType, 'edge');
  assert.deepEqual(config.browserFallbacks, [{ browserType: 'chrome', browserProfileDirectory: 'Profile 1', browserExecutablePath: '' }]);
  assert.throws(() => plugin.Config({ allowedUsers: ['alice'], browserFallbacks: [{ browserType: 'firefox' }] }));
  const schema = JSON.stringify(plugin.Config.toJSON());
  assert.match(schema, /Google Chrome/);
  assert.match(schema, /Microsoft Edge/);
  assert.match(schema, /browserFallbacks/);
});

test('extension export is complete, isolated from source credentials and repeatable with the same token', t => {
  const input = fixture(t);
  const first = install(input);
  const readConfig = () => JSON.parse(vm.runInNewContext(fs.readFileSync(path.join(first.outputDir, 'config.js'), 'utf8') + '\nJSON.stringify(BRIDGE)'));
  const config = readConfig();
  assert.match(config.token, /^[a-f0-9]{64}$/);
  assert.equal(config.token, fs.readFileSync(path.join(first.dataDir, 'web-bridge-token'), 'utf8'));
  assert.equal(first.dataDir, path.join(input.instanceDir, 'data', plugin.name));
  const manifest = JSON.parse(fs.readFileSync(path.join(first.outputDir, 'manifest.json')));
  for (const file of [manifest.background.service_worker, manifest.action.default_popup, 'bridge-client.js', 'providers.js', 'providers/chatgpt/page.js', 'providers/chatgpt/worker.js', 'popup.js'])
    assert.equal(fs.existsSync(path.join(first.outputDir, file)), true);
  fs.writeFileSync(path.join(first.dataDir, 'web-bridge-port'), '55123');
  install(input);
  assert.deepEqual(readConfig(), { token: config.token, url: 'http://127.0.0.1:55123' });
  assert.equal(fs.readFileSync(path.join(input.projectRoot, 'browser-extension', 'config.js'), 'utf8'), 'LOCAL_SOURCE_SECRET');
  assert.equal(fs.existsSync(path.join(input.projectRoot, 'data')), false);
});

test('an implicit instance outside a Koishi directory stops before creating pairing data', t => {
  const input = fixture(t), cwd = path.join(input.root, 'MacOS');
  fs.mkdirSync(cwd);
  t.mock.method(process, 'cwd', () => cwd);
  assert.throws(() => install({ projectRoot: input.projectRoot }), /实例目录.*--instance-dir/);
  assert.equal(fs.existsSync(path.join(cwd, 'data')), false);
  assert.equal(fs.existsSync(path.join(input.projectRoot, 'data')), false);
});

for (const config of ['koishi.yml', 'koishi.json', 'koishi.config.ts'])
test('default extension export recognises an instance containing ' + config, t => {
  const input = fixture(t);
  fs.mkdirSync(input.instanceDir);
  fs.writeFileSync(path.join(input.instanceDir, config), '');
  t.mock.method(process, 'cwd', () => input.instanceDir);
  const result = install({ projectRoot: input.projectRoot });
  assert.equal(result.dataDir, path.join(input.instanceDir, 'data', plugin.name));
  assert.equal(fs.existsSync(path.join(result.outputDir, 'config.js')), true);
});

test('an explicit absolute data directory works from an unrelated terminal directory', t => {
  const input = fixture(t), cwd = path.join(input.root, 'terminal');
  const dataDir = path.join(input.root, 'custom runtime data');
  fs.mkdirSync(cwd);
  t.mock.method(process, 'cwd', () => cwd);
  const result = install({ projectRoot: input.projectRoot, dataDir });
  assert.equal(result.dataDir, dataDir);
  assert.equal(fs.existsSync(path.join(result.outputDir, 'config.js')), true);
  assert.equal(fs.existsSync(path.join(cwd, 'data')), false);
});

test('the setup CLI explains an unrelated cwd and offers help without creating files', t => {
  const input = fixture(t), cwd = path.join(input.root, 'empty terminal');
  fs.mkdirSync(cwd);
  const script = path.join(__dirname, '..', 'scripts', 'install-browser-extension.cjs');
  const failed = spawnSync(process.execPath, [script], { cwd, encoding: 'utf8', timeout: 10000 });
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stderr, /当前目录不是 Koishi 实例目录.*--instance-dir/);
  const help = spawnSync(process.execPath, [script, '--help'], { cwd, encoding: 'utf8', timeout: 10000 });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /npx --yes --package=koishi-plugin-chatgpt-bridge@/);
  assert.deepEqual(fs.readdirSync(cwd), []);
});

test('export refuses invalid ports and existing unrelated output without creating tokens', t => {
  const input = fixture(t), outputDir = path.join(input.root, 'unrelated');
  fs.mkdirSync(outputDir);
  fs.writeFileSync(path.join(outputDir, 'keep.txt'), 'keep');
  assert.throws(() => install({ ...input, outputDir }), /不会覆盖/);
  assert.equal(fs.readFileSync(path.join(outputDir, 'keep.txt'), 'utf8'), 'keep');
  assert.throws(() => install({ ...input, port: 0 }), /端口/);
  assert.throws(() => install({ ...input, outputDir: path.join(input.projectRoot, 'browser-extension') }), /插件包目录之外/);
  assert.equal(fs.existsSync(input.instanceDir), false);
});

test('a failed extension copy keeps the existing generated extension and token unchanged', t => {
  const input = fixture(t), first = install(input);
  const before = fs.readFileSync(path.join(first.outputDir, 'config.js'));
  fs.unlinkSync(path.join(input.projectRoot, 'browser-extension', 'providers/chatgpt/page.js'));
  assert.throws(() => install(input), /ENOENT/);
  assert.deepEqual(fs.readFileSync(path.join(first.outputDir, 'config.js')), before);
  assert.equal(fs.readdirSync(path.dirname(first.outputDir)).some(name => name.startsWith('.bridge-extension-')), false);
});
