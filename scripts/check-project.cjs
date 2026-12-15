'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const { EXTENSION_FILES } = require('../src/lib/extension-files.cjs');

const root = path.join(__dirname, '..');
function sources(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return ['dist', 'node_modules'].includes(entry.name) ? [] : sources(file);
    return /\.(?:cjs|js)$/.test(entry.name) && entry.name !== 'config.js' ? [file] : [];
  });
}

const pkg = require('../package.json');
const files = ['src', 'browser-extension', 'scripts', 'test', ...pkg.workspaces].flatMap(dir => sources(path.join(root, dir)));
for (const file of files) new vm.Script(fs.readFileSync(file, 'utf8'), { filename: path.relative(root, file) });
const clientFile = path.join(root, 'client', 'index.js');
const clientCheck = spawnSync(process.execPath, ['--input-type=module', '--check'], {
  input: fs.readFileSync(clientFile, 'utf8'), encoding: 'utf8',
});
if (clientCheck.status !== 0) throw Error('控制台入口语法无效：' + clientCheck.stderr);
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json')));
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'browser-extension/manifest.json')));
for (const workspace of pkg.workspaces) {
  const plugin = require(path.join(root, workspace, 'package.json'));
  if (plugin.version !== lock.packages[workspace]?.version) throw Error('子插件与锁文件版本不一致：' + workspace);
  if (!fs.existsSync(path.join(root, workspace, plugin.main))) throw Error('子插件入口缺失：' + workspace);
}
if (pkg.version !== manifest.version) throw Error('插件与扩展版本不一致');
if (pkg.version !== lock.version || pkg.version !== lock.packages[''].version) throw Error('插件与依赖锁文件版本不一致');
for (const file of EXTENSION_FILES) {
  const entry = path.join(root, 'browser-extension', file);
  if (!fs.statSync(entry, { throwIfNoEntry: false })?.isFile()) throw Error('扩展缺少配对文件：' + file);
}
for (const reference of [pkg.main, 'browser-extension/' + manifest.background.service_worker,
  'browser-extension/' + manifest.action.default_popup]) {
  if (!fs.existsSync(path.join(root, reference))) throw Error('入口文件缺失：' + reference);
}
for (const file of files.filter(file => file.includes('browser-extension' + path.sep))) {
  const source = fs.readFileSync(file, 'utf8');
  for (const call of source.matchAll(/importScripts\(([^)]*)\)/g)) {
    for (const match of call[1].matchAll(/['"]([^'"]+)['"]/g)) {
      if (match[1] === 'config.js') continue;
      if (!fs.existsSync(path.join(path.dirname(file), match[1]))) throw Error('扩展脚本缺失：' + match[1]);
    }
  }
}
console.log(`检查通过：${files.length} 个脚本语法、插件/扩展版本 ${pkg.version}、入口和扩展导入。`);
