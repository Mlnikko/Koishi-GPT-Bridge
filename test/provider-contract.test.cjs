'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const pkg = require('../package.json');
const manifest = require('../browser-extension/manifest.json');
const { WEB_PROVIDERS, providersWithCapability } = require('../src/core/web-providers.cjs');
const { parseCapabilities, supportsProvider, assertExtensionCapabilities } = require('../src/adapters/transports/web-protocol.cjs');
const { EXTENSION_FILES } = require('../src/lib/extension-files.cjs');

const ids = Object.keys(WEB_PROVIDERS).sort();
const extension = path.join(__dirname, '..', 'browser-extension');
const read = file => fs.readFileSync(path.join(extension, file), 'utf8');
const same = (actual, expected, label) => assert.deepEqual([...actual].sort(), [...expected].sort(), label);

// Run the real worker imports without loading a paired instance or starting a timer.
function loadBackground() {
  const imports = [];
  const listener = { addListener() {} };
  const sandbox = vm.createContext({
    setInterval() {},
    chrome: {
      alarms: { create() {}, onAlarm: listener },
      runtime: { onStartup: listener, onInstalled: listener, onMessage: listener },
      storage: { local: { async set() {} } },
    },
    importScripts(...files) {
      for (const file of files) {
        if (path.basename(file) === 'config.js') throw Error('unpaired');
        imports.push(file);
        vm.runInContext(read(file), sandbox, { filename: file });
      }
    },
  });
  const file = manifest.background.service_worker;
  vm.runInContext(read(file), sandbox, { filename: file });
  return { imports, providers: vm.runInContext('WEB_PROVIDERS', sandbox), header: sandbox.bridgeCapabilities() };
}

test('each registered worker advertises its own provider and settings flags to the server', () => {
  const { providers, header } = loadBackground();
  same(providers.keys(), ids, 'providers.js vs web-providers.cjs');
  const caps = parseCapabilities(header);
  assert.equal(caps.parallelProviders, true);
  for (const id of ids) {
    const site = WEB_PROVIDERS[id], worker = providers.get(id);
    assert.equal(site.id, id);
    assert.equal(worker.id, id);
    assert.equal(typeof worker.step, 'function', id + ' worker.step');
    assert.ok(site.capability, id + ' missing capability');
    if (site.capabilities.webModel || site.capabilities.reasoning)
      assert.ok(site.settingsCapability, id + ' missing settingsCapability');
    const flags = [site.capability, site.settingsCapability,
      id === 'chatgpt' && site.capabilities.reasoning && 'reasoning',
      site.capabilities.nativeSkills && 'native-skills'];
    same(worker.capabilities, flags.filter(Boolean), id + ' protocol flags in providers.js');
    assert.ok(supportsProvider(caps, id), id + ' missing from bridgeCapabilities()');
    assert.equal(caps.providerSettings.has(id), Boolean(site.settingsCapability), id + ' settings negotiation');
    for (const mode of site.modes) {
      assertExtensionCapabilities(caps, {
        provider: id, mode,
        skill: site.capabilities.nativeSkills ? { name: 'fixture' } : undefined,
        webModel: mode === 'chat' && site.capabilities.webModel ? 'auto' : undefined,
      });
    }
  }
});

test('popup origins and manifest permissions match the providers used by workers', () => {
  const origins = vm.runInNewContext(read('popup.js') + '\nproviderOrigins', {
    document: { querySelector: () => ({ disabled: true }) },
    chrome: { runtime: { getManifest: () => manifest } },
  });
  same(origins.keys(), ids, 'popup.js providerOrigins');
  for (const [id, origin] of origins) {
    assert.ok(read('providers/' + id + '/worker.js').includes(origin + '/'), id + ' worker origin vs popup.js');
  }
  same(manifest.host_permissions, ['http://127.0.0.1/*', ...Array.from(origins.values(), origin => origin + '/*')],
    'manifest.json host_permissions');
});

test('provider scripts agree across disk, importScripts, the pairing ZIP and npm files', () => {
  const { imports } = loadBackground();
  const dirs = fs.readdirSync(path.join(extension, 'providers'), { withFileTypes: true });
  same(dirs.filter(entry => entry.isDirectory()).map(entry => entry.name), ids, 'browser-extension/providers directories');
  const scripts = ids.flatMap(id => {
    const dir = 'providers/' + id + '/';
    const names = fs.readdirSync(path.join(extension, dir)).filter(name => name.endsWith('.js'));
    for (const name of ['page.js', 'worker.js']) assert.ok(names.includes(name), 'missing ' + dir + name);
    return names.map(name => dir + name);
  });
  const providerFiles = names => names.filter(file => file.startsWith('providers/'));
  same(providerFiles(imports), scripts, 'background.js importScripts');
  same(providerFiles(EXTENSION_FILES), scripts, 'extension-files.cjs EXTENSION_FILES');
  const npmFiles = pkg.files.filter(file => file.startsWith('browser-extension/')).map(file => file.slice('browser-extension/'.length));
  same(providerFiles(npmFiles), scripts, 'package.json files');
});

test('public TypeScript unions match the web and image-generation providers', () => {
  const file = path.resolve(__dirname, '..', pkg.types);
  const program = ts.createProgram([file], { noLib: true, noResolve: true, types: [] });
  const checker = program.getTypeChecker();
  const declaration = name => program.getSourceFile(file).statements.find(node => node.name?.text === name);
  const idsOf = node => {
    assert.ok(node, 'missing provider declaration in ' + pkg.types);
    const type = checker.getTypeAtLocation(node);
    return (type.isUnion() ? type.types : [type]).map(item => item.value);
  };
  same(idsOf(declaration('WebProviderId')), ids, 'index.d.ts WebProviderId');
  const field = declaration('SubmitImageOptions').members.find(node => node.name.text === 'provider');
  same(idsOf(field), providersWithCapability('imageGeneration').map(site => site.id), 'index.d.ts SubmitImageOptions.provider');
});
