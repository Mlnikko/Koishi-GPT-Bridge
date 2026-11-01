'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { zipSync } = require('fflate');

const EXTENSION_FILES = ['manifest.json', 'background.js', 'bridge-client.js', 'page.js', 'popup.html', 'popup.js'];

// Only the installed extension code and this running bridge's configuration
// enter the download. Never copy a developer's config.js or any runtime data.
function extensionPackage({ packageRoot, version, port, token }) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('桥接尚未就绪，请稍后重试。');
  if (!/^[a-f0-9]{64}$/i.test(token || '')) throw Error('桥接配对信息无效，请检查插件是否正常启动。');
  const files = Object.fromEntries(EXTENSION_FILES.map(file => [file,
    fs.readFileSync(path.join(packageRoot, 'browser-extension', file))]));
  if (JSON.parse(files['manifest.json']).version !== version) throw Error('插件与配套扩展版本不一致，请重新安装插件。');
  files['config.js'] = Buffer.from('const BRIDGE = ' + JSON.stringify({ url: `http://127.0.0.1:${port}`, token }) + ';\n');
  return { filename: `chatgpt-bridge-${version}.zip`, bytes: Buffer.from(zipSync(files, { level: 6 })) };
}

module.exports = { extensionPackage };
