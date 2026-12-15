'use strict';

// Read the checked-out implementation, including local edits. No browser or job data.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { WEB_PROVIDERS } = require('../../../../src/core/web-providers.cjs');
const root = path.resolve(__dirname, '../../../..');

function git(...args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  return result.status === 0 ? result.stdout.trim() : null;
}

function adapterDigest(id) {
  const folder = 'browser-extension/providers/' + id;
  const files = [
    'src/core/web-providers.cjs', 'src/core/conversations.cjs', 'src/commands/modes.cjs',
    'browser-extension/providers.js', 'browser-extension/provider-settings.js',
    'browser-extension/worker-state.js', 'browser-extension/background.js',
    folder + '/page.js', folder + '/worker.js',
  ];
  if (fs.existsSync(path.join(root, folder, 'settings.js'))) files.push(folder + '/settings.js');
  const hash = createHash('sha256');
  for (const file of files) {
    hash.update(file).update('\0').update(fs.readFileSync(path.join(root, file))).update('\0');
  }
  return hash.digest('hex').slice(0, 12);
}

const ids = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(WEB_PROVIDERS);
if (ids.some(id => !Object.hasOwn(WEB_PROVIDERS, id))) {
  console.error('可选站点为 ' + Object.keys(WEB_PROVIDERS).join('、'));
  process.exit(1);
}

const status = git('status', '--porcelain', '--', 'package.json', 'src', 'browser-extension');
console.log(JSON.stringify({
  capturedAt: new Date().toISOString(),
  head: git('rev-parse', '--short', 'HEAD'),
  sourceModified: status === null ? null : Boolean(status),
  plugin: require('../../../../package.json').version,
  extension: require('../../../../browser-extension/manifest.json').version,
  providers: ids.map(id => {
    const site = WEB_PROVIDERS[id];
    return {
      id, adapterDigest: adapterDigest(id), capability: site.capability,
      capabilities: Object.keys(site.capabilities).filter(key => site.capabilities[key]),
      chatWebModel: site.webModel.kind,
      reasoningByMode: Object.fromEntries(site.modes.map(mode => [mode, site.reasoning.usage(mode)])),
      settingsCapability: site.settingsCapability,
    };
  }),
}, null, 2));
