'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { zipSync } = require('fflate');
const { name } = require('../../package.json');
const { writeAtomic } = require('./state.cjs');

const { EXTENSION_FILES } = require('./extension-files.cjs');
const MARKER = '.koishi-gpt-bridge.json';

// Only the installed extension code and this running bridge's configuration
// enter the download. Never copy a developer's config.js or any runtime data.
function extensionFiles({ packageRoot, version, port, token }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('桥接尚未就绪，请稍后重试。');
  if (!/^[a-f0-9]{64}$/i.test(token || '')) throw Error('桥接配对信息无效，请检查插件是否正常启动。');
  const files = Object.fromEntries(EXTENSION_FILES.map(file => [file,
    fs.readFileSync(path.join(packageRoot, 'browser-extension', file))]));
  if (JSON.parse(files['manifest.json']).version !== version) throw Error('插件与配套扩展版本不一致，请重新安装插件。');
  files['config.js'] = Buffer.from('const BRIDGE = ' + JSON.stringify({ url: `http://127.0.0.1:${port}`, token }) + ';\n');
  return files;
}

function extensionPackage(options) {
  const files = extensionFiles(options);
  const { version } = options;
  return { filename: `chatgpt-bridge-${version}.zip`, bytes: Buffer.from(zipSync(files, { level: 6 })) };
}

function saveExtensionArchive({ outputDir, outputFile, ...options }) {
  const archive = extensionPackage(options);
  if (outputFile !== undefined) {
    if (typeof outputFile !== 'string' || !path.isAbsolute(outputFile) || outputFile.includes('\0'))
      throw Error('ZIP 保存路径必须是完整文件路径。');
    if (!/\.zip$/i.test(outputFile)) throw Error('ZIP 文件名必须以 .zip 结尾。');
    outputDir = path.dirname(outputFile);
  } else {
    fs.mkdirSync(outputDir, { recursive: true, mode: 0o700 });
    outputFile = path.join(outputDir, archive.filename);
  }
  const directory = fs.lstatSync(outputDir);
  if (!directory.isDirectory() || directory.isSymbolicLink()) throw Error('ZIP 输出路径必须是普通目录。');
  try {
    const file = fs.lstatSync(outputFile);
    if (!file.isFile() || file.isSymbolicLink()) throw Error('ZIP 输出路径必须是普通文件。');
  } catch (err) { if (err.code !== 'ENOENT') throw err; }
  writeAtomic(outputFile, archive.bytes);
  return { outputFile };
}

function checkExportTarget(outputDir) {
  try {
    const stat = fs.lstatSync(outputDir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('扩展输出路径必须是普通目录。');
    if (fs.readdirSync(outputDir).length) {
      let marker;
      try { marker = JSON.parse(fs.readFileSync(path.join(outputDir, MARKER), 'utf8')); } catch {}
      if (marker?.name !== name) throw Error('扩展输出目录已有其他文件，不会覆盖；请改用 Chrome / Edge 下载 ZIP 并解压到其他文件夹。');
    }
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

// Desktop WebViews may not save Blob URLs. Export on the Koishi machine so
// The browser can load the folder directly, using the running bridge's identity.
function exportExtension({ outputDir, ...options }) {
  const files = extensionFiles(options);
  const exists = checkExportTarget(outputDir);
  const parent = path.dirname(outputDir);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  const stage = fs.mkdtempSync(path.join(parent, '.bridge-extension-'));
  const backup = outputDir + '.previous-' + randomBytes(6).toString('hex');
  let backedUp = false;
  try {
    for (const [file, bytes] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(stage, file)), { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(stage, file), bytes, { mode: 0o600 });
    }
    fs.writeFileSync(path.join(stage, MARKER), JSON.stringify({ name, version: options.version }) + '\n', { mode: 0o600 });
    if (exists) { fs.renameSync(outputDir, backup); backedUp = true; }
    try { fs.renameSync(stage, outputDir); }
    catch (err) { if (backedUp) { fs.renameSync(backup, outputDir); backedUp = false; } throw err; }
    if (backedUp) fs.rmSync(backup, { recursive: true, force: true });
    return { outputDir };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true });
  }
}

module.exports = { extensionPackage, saveExtensionArchive, exportExtension, checkExportTarget };
