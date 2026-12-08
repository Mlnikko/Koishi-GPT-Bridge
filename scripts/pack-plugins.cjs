'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createRequire } = require('node:module');
const { execFileSync } = require('node:child_process');
const rootPackage = require('../package.json');

const root = path.join(__dirname, '..');
const koishiVersion = process.env.KOISHI_VERSION || rootPackage.devDependencies.koishi;

function npm(args, cwd) {
  if (!process.env.npm_execpath) throw Error('请使用 npm run pack:plugins 验收独立插件。');
  return execFileSync(process.execPath, [process.env.npm_execpath, ...args], { cwd, encoding: 'utf8' });
}

async function verify(workspace, staging, packageNames) {
  const dir = path.join(root, workspace);
  const pkg = require(path.join(dir, 'package.json'));
  const [pack] = JSON.parse(npm(['pack', '--ignore-scripts', '--json', '--pack-destination', staging], dir));
  assert.equal(pack.name, pkg.name);
  assert.equal(pack.version, pkg.version);
  const files = pack.files.map(file => file.path);
  for (const file of [pkg.main, 'README.md', 'LICENSE']) assert.ok(files.includes(file), '发行包缺少 ' + file);
  for (const file of files) {
    assert.doesNotMatch(file, /(^|\/)(?:node_modules|data|test|dist|\.env(?:\..*)?|\.npmrc|gallery-upload\.json|web-bridge-token)(?:\/|$)/);
  }

  // Install each tarball into its own empty project. Workspace links in the
  // checkout must not mask a missing file or dependency in a published plugin.
  const instance = path.join(staging, pkg.name);
  fs.mkdirSync(instance);
  fs.writeFileSync(path.join(instance, 'package.json'), JSON.stringify({ name: 'smoke', private: true }));
  npm(['install', '--no-audit', '--no-fund', '--ignore-scripts', '--package-lock=false', '--prefer-offline',
    '--registry=https://registry.npmjs.org', path.join(staging, pack.filename), 'koishi@' + koishiVersion], instance);
  const local = createRequire(path.join(instance, 'package.json'));
  for (const other of packageNames.filter(name => name !== pkg.name)) {
    assert.throws(() => local.resolve(other), { code: 'MODULE_NOT_FOUND' }, '隔离实例安装了其他插件 ' + other);
  }
  const plugin = local(pkg.name);
  assert.equal(typeof plugin.Config, 'function');
  assert.equal(typeof plugin.apply, 'function');
  const { App } = local('koishi');
  const app = new App();
  app.baseDir = instance;
  try {
    const dataDir = path.join(instance, 'data');
    const config = pkg.name === 'koishi-plugin-group-gallery'
      ? { dataDir, url: 'https://gallery.invalid/api/koishi/publish', groupId: 'test-group', key: 'koishi_' + '0'.repeat(64) }
      : pkg.name === 'koishi-plugin-studio-worker'
        ? { dataDir, url: 'https://studio.invalid/api/studio/worker', key: 'studio_' + '0'.repeat(64) }
        : pkg.name === 'koishi-plugin-group-friend'
          ? { dataDir, groups: ['test-group'], provider: 'lmstudio' }
          : { dataDir, allowedUsers: ['alice'] };
    const fork = app.plugin(plugin, config);
    await app.start();
    assert.ifError(fork.runtime.error);
    assert.ifError(fork.error);
    assert.ok(fork.isActive && fork.runtime.isActive, pkg.name + ' 独立启动失败');
    if (pkg.name === 'koishi-plugin-group-gallery') {
      assert.equal(fs.readdirSync(path.join(dataDir, 'gallery-outbox')).length, 1, '画廊未启动独立上传队列');
    }
  } finally {
    await app.stop();
  }
  return pack.filename;
}

async function main() {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'koishi-standalone-'));
  try {
    const packageNames = [rootPackage.name, ...rootPackage.workspaces.map(workspace =>
      require(path.join(root, workspace, 'package.json')).name)];
    const archives = [];
    for (const workspace of rootPackage.workspaces) archives.push(await verify(workspace, staging, packageNames));
    const destination = path.join(root, 'dist', 'plugins');
    fs.mkdirSync(destination, { recursive: true });
    for (const file of archives) {
      fs.copyFileSync(path.join(staging, file), path.join(destination, file));
      console.log('已验证独立安装和 Koishi 启动：' + path.join(destination, file));
    }
  } finally {
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
