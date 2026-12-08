'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

// Start the installed browser with its existing profile. Arguments are passed
// directly to the executable; no shell, temporary profile or debugging port.
async function launchBrowser(config, { platform = process.platform, env = process.env,
  home = os.homedir(), exists = fs.existsSync, spawnProcess = spawn, openExtensions = false } = {}) {
  const label = config.browserType === 'edge' ? 'Microsoft Edge' : 'Google Chrome';
  let candidates;
  if (config.browserExecutablePath) candidates = [config.browserExecutablePath];
  else if (platform === 'darwin') {
    const binary = config.browserType === 'edge' ? 'Microsoft Edge' : 'Google Chrome';
    candidates = ['/Applications', path.posix.join(home, 'Applications')]
      .map(root => path.posix.join(root, binary + '.app', 'Contents', 'MacOS', binary));
  } else if (platform === 'win32') {
    const parts = config.browserType === 'edge' ? ['Microsoft', 'Edge', 'Application', 'msedge.exe']
      : ['Google', 'Chrome', 'Application', 'chrome.exe'];
    candidates = [env.ProgramFiles || 'C:\\Program Files', env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)',
      env.LOCALAPPDATA || path.win32.join(home, 'AppData', 'Local')].map(root => path.win32.join(root, ...parts));
  } else {
    throw Object.assign(Error('当前系统需要配置 browserExecutablePath，并在运行 Koishi 的桌面会话中安装浏览器和扩展'), { code: 'browser_launch' });
  }
  const executable = candidates.find(file => exists(file));
  if (!executable) throw Object.assign(Error('未找到 ' + label + '，请安装浏览器或配置 browserExecutablePath'), { code: 'browser_launch' });
  const args = config.browserProfileDirectory ? ['--profile-directory=' + config.browserProfileDirectory] : [];
  args.push(openExtensions ? `${config.browserType === 'edge' ? 'edge' : 'chrome'}://extensions` : 'about:blank');
  await new Promise((resolve, reject) => {
    const child = spawnProcess(executable, args, { detached: true, stdio: 'ignore', shell: false, windowsHide: true });
    child.once('error', cause => reject(Object.assign(Error('无法启动 ' + label + '，请检查安装路径和桌面会话', { cause }), { code: 'browser_launch' })));
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

module.exports = { launchBrowser };
