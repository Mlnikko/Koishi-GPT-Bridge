'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { extensionPackage, saveExtensionArchive, exportExtension } = require('../lib/extension-package.cjs');
const { chooseSaveFile } = require('../lib/save-dialog.cjs');
const { launchBrowser } = require('../lib/browser-launch.cjs');
const MAX_SAVE_RESULTS = 16;

function consoleEntry(packageRoot, baseDir) {
  // Keep a node_modules path for Console's static-file policy when a developer
  // linked this checkout into an instance; normal market installs use __dirname.
  const installed = path.join(baseDir, 'node_modules', 'koishi-plugin-chatgpt-bridge');
  try {
    if (fs.realpathSync(installed) === fs.realpathSync(packageRoot)) return path.join(installed, 'client');
  } catch (err) { if (err.code !== 'ENOENT') throw err; }
  return path.join(packageRoot, 'client');
}

function registerOnboarding(ctx, { web, version, baseDir, browserTargets = [],
  packageRoot = path.join(__dirname, '..', '..'), chooseFile = chooseSaveFile,
  openManager = target => launchBrowser(target, { openExtensions: true }) }) {
  // Headless installations keep working; Console can also be enabled later.
  return ctx.inject?.(['console'], scope => {
    let saveJob;
    const saveJobs = new Map();
    const dialog = new AbortController();
    scope.on?.('dispose', () => dialog.abort());
    const ready = async () => {
      await web.ready;
      if (web.closed || dialog.signal.aborted) throw Error('插件已停用，请启用后重新打开安装向导。');
    };
    scope.console.addEntry(consoleEntry(packageRoot, baseDir));
    scope.console.addListener('chatgpt-bridge/setup', async () => {
      await ready();
      const health = web.health();
      return { version, bridgeUrl: `http://127.0.0.1:${web.port}`, browserOnline: health.online, busy: health.busy };
    }, { authority: 4 });
    scope.console.addListener('chatgpt-bridge/download-extension', async () => {
      await ready();
      const archive = extensionPackage({ packageRoot, version, port: web.port, token: web.token });
      return { filename: archive.filename, base64: archive.bytes.toString('base64') };
    }, { authority: 4 });
    scope.console.addListener('chatgpt-bridge/save-extension', async options => {
      await ready();
      if (options?.choosePath === true) {
        // Console RPCs time out after 60 seconds. Keep the native dialog out
        // of an individual request so choosing a location can take longer.
        if (!saveJob?.pending) {
          // Other console clients may still be polling the previous result.
          // Retain a bounded history instead of invalidating it on the next click.
          while (saveJobs.size >= MAX_SAVE_RESULTS) saveJobs.delete(saveJobs.keys().next().value);
          const job = saveJob = { id: randomUUID(), pending: true };
          saveJobs.set(job.id, job);
          Promise.resolve().then(async () => {
            const outputFile = await chooseFile({ filename: `chatgpt-bridge-${version}.zip`, signal: dialog.signal });
            await ready();
            job.result = outputFile === null ? { cancelled: true }
              : saveExtensionArchive({ packageRoot, version, port: web.port, token: web.token, outputFile });
          }).catch(cause => { job.error = cause; }).finally(() => { job.pending = false; });
        }
        return { saveId: saveJob.id };
      }
      return saveExtensionArchive({ packageRoot, version, port: web.port, token: web.token,
        outputDir: path.join(web.root, 'downloads') });
    }, { authority: 4 });
    scope.console.addListener('chatgpt-bridge/extension-save-status', async saveId => {
      await ready();
      const job = saveJobs.get(saveId);
      if (!job) throw Error('保存请求已失效，请重新选择保存位置。');
      if (job.pending) return { pending: true };
      if (job.error) throw job.error;
      return job.result;
    }, { authority: 4 });
    scope.console.addListener('chatgpt-bridge/export-extension', async () => {
      await ready();
      return exportExtension({ packageRoot, version, port: web.port, token: web.token,
        outputDir: path.join(web.root, 'browser-extension') });
    }, { authority: 4 });
    scope.console.addListener('chatgpt-bridge/open-extension-manager', async browserType => {
      await ready();
      if (browserType !== 'chrome' && browserType !== 'edge') throw Error('请选择 Chrome 或 Edge。');
      await openManager(browserTargets.find(target => target.browserType === browserType) || { browserType });
      return true;
    }, { authority: 4 });
  });
}

module.exports = { registerOnboarding };
