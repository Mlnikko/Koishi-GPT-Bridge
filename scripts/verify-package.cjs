'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const net = require('node:net');
const { unzipSync } = require('fflate');
const { createRequire } = require('node:module');
const { spawnSync, execFile } = require('node:child_process');
const { createHash } = require('node:crypto');

const root = path.join(__dirname, '..');
const pkg = require('../package.json');
const npmCli = process.env.npm_execpath;
const npxCli = npmCli && path.join(path.dirname(npmCli), 'npx-cli.js');
const koishiVersion = process.env.KOISHI_VERSION || pkg.devDependencies.koishi;
let currentStage = '准备发行包';
const stage = value => { currentStage = value; fs.writeSync(1, value + '\n'); };
process.on('exit', code => { if (code) fs.writeSync(2, '发行包验收退出阶段：' + currentStage + '\n'); });

function npm(args, cwd = root) {
  if (!npmCli) throw Error('请使用 npm run check:package 运行打包验收。');
  const result = spawnSync(process.execPath, [npmCli, ...args], { cwd, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error('npm ' + args[0] + ' 失败：\n' + result.stderr + result.stdout);
  return result.stdout;
}

async function npx(args, cwd) {
  if (!npxCli) throw Error('请使用 npm run check:package 运行打包验收。');
  // The same process serves the bridge HTTP endpoints. Keep its event loop
  // running while npm installs, so idle sockets close before doctor reuses one.
  return new Promise((resolve, reject) => {
    execFile(process.execPath, [npxCli, ...args], {
      cwd, encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024,
    }, (err, stdout, stderr) => {
      if (err) return reject(Error('npx 验收失败：' + (stderr || err.message)));
      resolve(stdout);
    });
  });
}

// Execute the installed, exported entry with a browser API stub. This catches
// missing nested scripts and bootstrap errors that syntax checks cannot see.
async function verifyExportedWorker(outputDir) {
  const values = {}, loaded = [], listener = { addListener() {} };
  const sandbox = vm.createContext({ URL, AbortSignal, setTimeout, fetch,
    setInterval() {}, console,
    chrome: {
      alarms: { create() {}, onAlarm: listener },
      runtime: { onStartup: listener, onInstalled: listener, onMessage: listener,
        getManifest: () => ({ version: pkg.version }) },
      storage: { local: {
        get: async keys => Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, values[key]])),
        set: async update => Object.assign(values, update),
      } },
      tabs: { create: () => assert.fail('安装验证不能打开网页任务') },
    },
    importScripts(...files) {
      for (const file of files) {
        loaded.push(file);
        vm.runInContext(fs.readFileSync(path.join(outputDir, file), 'utf8'), sandbox, { filename: file });
      }
    },
  });
  vm.runInContext(fs.readFileSync(path.join(outputDir, 'background.js'), 'utf8'), sandbox);
  for (let i = 0; i < 100 && !values.status; i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(values.status, '已连接本机 Koishi，等待任务', '导出扩展不能从真实入口完成本机轮询');
  assert.ok(loaded.includes('providers/chatgpt/page.js'));
  assert.ok(loaded.includes('providers/chatgpt/worker.js'));
  assert.ok(loaded.includes('providers.js'));
  assert.ok(loaded.includes('providers/deepseek/page.js'));
  assert.ok(loaded.includes('providers/deepseek/settings.js'));
  assert.ok(loaded.includes('providers/deepseek/worker.js'));
  assert.ok(loaded.includes('providers/gemini/page.js'));
  assert.ok(loaded.includes('providers/gemini/settings.js'));
  assert.ok(loaded.includes('providers/gemini/worker.js'));
  const manifest = JSON.parse(fs.readFileSync(path.join(outputDir, 'manifest.json'), 'utf8'));
  assert.ok(manifest.host_permissions.includes('https://gemini.google.com/*'));
  assert.ok(manifest.host_permissions.includes('https://chat.deepseek.com/*'));
}

async function verifyConsole(app, local, dataDir, token, bridgePort) {
  const WebSocket = local('ws');
  const port = app.server.port;
  const entry = Object.values(app.console.entries).find(item => String(item.files).endsWith(path.sep + 'client'));
  assert.ok(entry, '发行包未注册安装向导');
  const [entryUrl] = app.console.resolveEntry(entry.files, entry.id);
  const response = await fetch(`http://127.0.0.1:${port}` + entryUrl, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200, '控制台无法加载发行包的向导入口');
  const source = await response.text();
  assert.ok(source.includes('../client.js') && source.includes('../vue.js'), '控制台入口导入路径未转换');
  assert.ok(!source.includes(token), '静态入口不得包含配对令牌');
  // Exercise the Console permission interceptor, the same boundary used by
  // its auth plugin. This isolated fixture has no database/login provider.
  app.on('console/intercept', (client, options) => options.authority >= 4
    && client.request?.headers['x-validation-role'] === 'limited');
  const rpc = (type, role = 'admin') => new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/bridge-console-api`, { headers: { 'x-validation-role': role } });
    const timer = setTimeout(() => { socket.terminate(); reject(Error('安装向导 RPC 超时')); }, 10000);
    socket.on('error', err => { clearTimeout(timer); reject(err); });
    socket.on('open', () => socket.send(JSON.stringify({ type, args: [], id: 'setup-validation' })));
    socket.on('message', bytes => {
      const message = JSON.parse(bytes.toString());
      if (message.type !== 'response' || message.body.id !== 'setup-validation') return;
      clearTimeout(timer); socket.close(); resolve(message.body);
    });
  });
  for (const type of ['chatgpt-bridge/download-extension', 'chatgpt-bridge/save-extension', 'chatgpt-bridge/extension-save-status', 'chatgpt-bridge/export-extension']) {
    const limited = await rpc(type, 'limited');
    assert.equal(limited.error, 'unauthorized');
    assert.equal(limited.value, undefined);
  }
  assert.equal(fs.existsSync(path.join(dataDir, 'browser-extension')), false, '无权限请求不得生成扩展文件夹');
  assert.equal(fs.existsSync(path.join(dataDir, 'downloads')), false, '无权限请求不得保存配对 ZIP');
  const status = await rpc('chatgpt-bridge/setup');
  assert.equal(status.value.version, pkg.version);
  assert.ok(!JSON.stringify(status).includes(token));
  const download = await rpc('chatgpt-bridge/download-extension');
  assert.ok(!download.error, download.error);
  const files = unzipSync(Buffer.from(download.value.base64, 'base64'));
  const paired = JSON.parse(vm.runInNewContext(Buffer.from(files['config.js']).toString() + '\nJSON.stringify(BRIDGE)'));
  assert.deepEqual(paired, { url: `http://127.0.0.1:${bridgePort}`, token });
  assert.equal(JSON.parse(Buffer.from(files['manifest.json'])).version, pkg.version);
  const saved = await rpc('chatgpt-bridge/save-extension');
  assert.ok(!saved.error, saved.error);
  assert.deepEqual(saved.value, { outputFile: path.join(dataDir, 'downloads', download.value.filename) });
  assert.ok(!JSON.stringify(saved).includes(token));
  const savedFiles = unzipSync(fs.readFileSync(saved.value.outputFile));
  assert.deepEqual(Object.keys(savedFiles).sort(), Object.keys(files).sort());
  for (const [name, bytes] of Object.entries(files)) assert.deepEqual(savedFiles[name], bytes);
  const exported = await rpc('chatgpt-bridge/export-extension');
  assert.ok(!exported.error, exported.error);
  assert.deepEqual(exported.value, { outputDir: path.join(dataDir, 'browser-extension') });
  assert.ok(!JSON.stringify(exported).includes(token));
  for (const [name, bytes] of Object.entries(files))
    assert.deepEqual(fs.readFileSync(path.join(exported.value.outputDir, name)), Buffer.from(bytes));
  assert.equal(fs.readFileSync(path.join(dataDir, 'web-bridge-token'), 'utf8').trim(), token);
}

async function verify() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'koishi-package-'));
  let app, serverFork;
  try {
    assert.notEqual(pkg.private, true);
    assert.ok(pkg.peerDependencies.koishi);
    assert.equal(pkg.license, 'MIT');
    // Release verification installs the bytes fetched back from npm. Regular
    // checks still build from the checkout, keeping both paths on one validator.
    const source = process.env.PACKAGE_ARCHIVE ? [path.resolve(process.env.PACKAGE_ARCHIVE)] : [];
    const [pack] = JSON.parse(npm(['pack', ...source, '--ignore-scripts', '--json', '--pack-destination', temp]));
    assert.equal(pack.name, pkg.name, '发行包名称不匹配');
    assert.equal(pack.version, pkg.version, '发行包版本不匹配');
    const files = pack.files.map(file => file.path);
    for (const file of files) {
      assert.ok(!/(^|\/)(?:data|probe|node_modules|test|\.github|dist)(\/|$)/.test(file), '打包了开发或运行数据：' + file);
      assert.ok(!/(^|\/)(?:\.env(?:\..*)?|\.npmrc|config\.js|web-bridge-token)$/.test(file), '打包了本机配置：' + file);
    }
    for (const file of [pkg.main, 'client/index.js', 'src/lib/save-dialog.cjs', 'LICENSE', 'docs/installation.md', 'docs/release-notes.md', ...Object.values(pkg.bin)])
      assert.ok(files.includes(file), '发行包缺少文件：' + file);
    const publishedFiles = new Set(files);
    for (const file of files.filter(name => name.endsWith('.md'))) {
      for (const match of fs.readFileSync(path.join(root, file), 'utf8').matchAll(/\]\(([^)]+)\)/g)) {
        const target = match[1].split('#')[0];
        if (!target || /^[a-z]+:/i.test(target)) continue;
        const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(file), target));
        assert.ok(publishedFiles.has(resolved), `发行包文档链接缺失：${file} -> ${target}`);
      }
    }
    const instance = path.join(temp, 'Koishi 实例 with spaces');
    fs.mkdirSync(instance);
    fs.writeFileSync(path.join(instance, 'package.json'), JSON.stringify({ name: 'bridge-package-smoke', version: '1.0.0', private: true }));
    fs.writeFileSync(path.join(instance, 'koishi.yml'), 'plugins: {}\n');
    stage(`已打包 ${files.length} 个文件；在隔离实例安装 Koishi ${koishiVersion}。`);
    npm(['install', '--ignore-scripts', '--no-audit', '--no-fund', '--package-lock=false', '--prefer-offline',
      '--registry=https://registry.npmjs.org', path.join(temp, pack.filename), 'koishi@' + koishiVersion,
      '@koishijs/plugin-server@' + pkg.devDependencies['@koishijs/plugin-server'],
      '@koishijs/plugin-console@' + pkg.devDependencies['@koishijs/plugin-console']], instance);
    stage('依赖安装完成，正在加载发行包');
    const local = createRequire(path.join(instance, 'package.json'));
    for (const workspace of pkg.workspaces) {
      const { name } = require(path.join(root, workspace, 'package.json'));
      assert.throws(() => local.resolve(name), { code: 'MODULE_NOT_FOUND' }, '桥接单独安装时不应带入 ' + name);
    }
    const plugin = local(pkg.name);
    const installedRoot = path.dirname(path.dirname(local.resolve(pkg.name)));
    assert.equal(typeof plugin.Config, 'function');
    assert.equal(plugin.usage, undefined, '插件配置页应只显示参数与设置，不应包含介绍');
    assert.throws(() => plugin.Config({ allowedUsers: [] }));
    const { App } = local('koishi');
    stage('发行包已加载，正在启动隔离 Koishi');
    app = new App();
    stage('隔离 Koishi 上下文已创建');
    app.baseDir = instance;
    const probe = net.createServer();
    await new Promise(resolve => probe.listen(0, '127.0.0.1', resolve));
    const consolePort = probe.address().port;
    await new Promise(resolve => probe.close(resolve));
    serverFork = app.plugin(local('@koishijs/plugin-server').default, { host: '127.0.0.1', port: consolePort, maxPort: Math.min(65535, consolePort + 20) });
    app.plugin(local('@koishijs/plugin-console').default, { uiPath: '/console', apiPath: '/bridge-console-api', open: false });
    stage('正在注册发行包插件');
    app.plugin(plugin, { allowedUsers: ['package-smoke'], webBridgePort: 0 });
    stage('发行包插件已注册，正在等待启动完成');
    await app.start();
    stage('隔离 Koishi 已启动，正在检查桥接与扩展');
    const dataDir = path.join(instance, 'data', plugin.name);
    const portFile = path.join(dataDir, 'web-bridge-port');
    for (let attempt = 0; !fs.existsSync(portFile) && attempt < 200; attempt++)
      await new Promise(resolve => setTimeout(resolve, 10));
    const port = Number(fs.readFileSync(portFile, 'utf8'));
    const token = fs.readFileSync(path.join(dataDir, 'web-bridge-token'), 'utf8').trim();
    const response = await fetch(`http://127.0.0.1:${port}/health`, { headers: { 'x-bridge-token': token }, signal: AbortSignal.timeout(5000) });
    assert.equal(response.status, 200);
    const health = await response.json();
    assert.equal(health.pluginVersion, pkg.version);
    assert.equal(health.online, false, '验收不应连接真实浏览器');
    stage('正在验收真实控制台入口、安装向导下载与管理员权限');
    await verifyConsole(app, local, dataDir, token, port);
    stage('正在通过 npx 验证本地安装与空目录调用');
    const command = ['--offline', '--yes', '--package=' + pkg.name + '@' + pkg.version];
    const localOutput = await npx([...command, 'koishi-gpt-bridge-setup'], instance);
    assert.ok(!localOutput.includes(token), 'CLI 不应输出令牌');
    const terminal = path.join(temp, '任意终端目录 with spaces');
    fs.mkdirSync(terminal);
    const setupFile = path.join(installedRoot, pkg.bin['koishi-gpt-bridge-setup']);
    const wrongCwd = spawnSync(process.execPath, [setupFile], { cwd: terminal, encoding: 'utf8', timeout: 10000 });
    assert.equal(wrongCwd.status, 1, wrongCwd.stderr);
    assert.match(wrongCwd.stderr, /实例目录.*--instance-dir/);
    // Use this exact tarball as the package source: no project installation or
    // binary is available in the caller's empty working directory.
    const standaloneOutput = await npx(['--offline', '--yes', '--package=' + path.join(temp, pack.filename),
      'koishi-gpt-bridge-setup', '--instance-dir', instance], terminal);
    assert.ok(!standaloneOutput.includes(token), 'CLI 不应输出令牌');
    assert.deepEqual(fs.readdirSync(terminal), [], '不应在调用目录创建配对数据');
    const extension = path.join(dataDir, 'browser-extension');
    const config = vm.runInNewContext(fs.readFileSync(path.join(extension, 'config.js'), 'utf8') + '\nJSON.stringify(BRIDGE)');
    assert.deepEqual(JSON.parse(config), { url: `http://127.0.0.1:${port}`, token });
    assert.equal(JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json'))).version, pkg.version);
    assert.equal(fs.existsSync(path.join(installedRoot, 'data')), false);
    assert.equal(fs.existsSync(path.join(installedRoot, 'browser-extension', 'config.js')), false);
    const { inspect } = require(path.join(installedRoot, 'scripts/doctor.cjs'));
    assert.equal((await inspect({ baseDir: instance })).pluginVersion, pkg.version);
    // Keep this event loop running: it also serves the HTTP health request
    // made by the diagnostic child process.
    const diagnosis = await new Promise((resolve, reject) => {
      execFile(process.execPath, [npxCli, ...command, 'koishi-gpt-bridge-doctor'], { cwd: instance, timeout: 15000 }, (err, stdout, stderr) => {
        if (err && !Number.isInteger(err.code)) return reject(err);
        resolve({ status: err?.code || 0, stdout, stderr });
      });
    });
    assert.equal(diagnosis.status, 2, diagnosis.stderr); // The isolated browser is intentionally offline.
    assert.ok(diagnosis.stdout.includes(pkg.version));
    assert.ok(!diagnosis.stdout.includes(token));
    await verifyExportedWorker(extension);
    assert.equal((await inspect({ baseDir: instance })).online, true, '导出扩展应成功发送认证心跳');
    stage('诊断通过，正在关闭隔离 Koishi');
    await serverFork.dispose(); serverFork = undefined;
    await app.stop(); app = undefined;
    const bytes = fs.readFileSync(path.join(temp, pack.filename));
    const report = { name: pkg.name, version: pkg.version, koishiVersion, node: process.version,
      files: files.length, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
      checks: ['npm tarball install', 'Koishi schema and plugin lifecycle', 'instance data directory',
        'loopback health endpoint', 'extension CLI pairing and version', 'npx explicit package and both binaries',
        'console setup entry with custom uiPath', 'console paired ZIP download', 'Desktop paired folder export', 'console administrator boundary',
        'standalone npx tarball from empty cwd', 'wrong cwd fails without creating pairing data', 'doctor',
        'exported worker bootstrap and authenticated polling (browser stub)',
        'packaged documentation links', 'no local data in package'],
      liveBrowserOrQQTested: false };
    const destination = path.join(root, 'dist');
    fs.mkdirSync(destination, { recursive: true });
    fs.copyFileSync(path.join(temp, pack.filename), path.join(destination, pack.filename));
    fs.writeFileSync(path.join(destination, 'package-validation.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(`发行包验收通过：${path.join(destination, pack.filename)}（${bytes.length} 字节）。`);
    console.log('真实 Koishi 已加载打包产物，配置约束、数据路径、本机 HTTP、扩展生成与配对通过；未请求 ChatGPT 或发送 QQ。');
  } finally {
    if (serverFork) await serverFork.dispose();
    if (app) await app.stop();
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

verify().catch(err => { fs.writeSync(2, String(err.stack || err) + '\n'); process.exitCode = 1; });
