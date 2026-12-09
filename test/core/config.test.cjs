const { test } = require('node:test');
const assert = require('node:assert/strict');
const { normalizeConfig } = require('../../src/core/config.cjs');

test('configuration normalizes defaults and deduplicates user IDs', () => {
  const config = normalizeConfig({ allowedUsers: [' alice ', 'alice'], webBridgePort: '5142' }, '/tmp/bridge');
  assert.deepEqual(config.allowedUsers, ['alice']);
  assert.equal(config.webBridgePort, 5142);
  assert.equal(config.retentionDays, 0);
  assert.equal(config.replyTimeoutMs, 300000);
  assert.equal(config.sendTimeoutMs, 20000);
  assert.equal(config.mediaSendTimeoutMs, 60000);
  assert.equal(config.groupChat, false);
  assert.equal(config.groupChatShared, false);
  assert.equal(config.notifyProgress, false);
  assert.equal(config.commandPermissions, true);
  assert.equal(config.autoLaunchBrowser, false);
  assert.equal(config.browserType, 'chrome');
  assert.deepEqual(config.browserFallbacks, []);
  assert.equal(config.browserProfileDirectory, '');
  assert.equal(config.browserLaunchTimeoutMs, 30000);
  assert.deepEqual(config.adminUsers, []);
});

test('automatic browser settings validate profile names and executable paths before startup', () => {
  const executable = require('node:path').resolve('browser with spaces');
  const config = normalizeConfig({ allowedUsers: ['alice'], autoLaunchBrowser: true, browserType: 'edge',
    browserProfileDirectory: ' Profile 1 ', browserExecutablePath: executable, browserLaunchTimeoutMs: 45000 }, '/tmp/bridge');
  assert.equal(config.autoLaunchBrowser, true);
  assert.equal(config.browserProfileDirectory, 'Profile 1');
  assert.equal(config.browserExecutablePath, executable);
  for (const bad of [{ autoLaunchBrowser: 'true' }, { browserType: 'firefox' },
    { browserProfileDirectory: '../Default' }, { browserProfileDirectory: '..' }, { browserProfileDirectory: '--headless' },
    { browserProfileDirectory: 'Profile\n1' }, { browserProfileDirectory: 1 }, { browserExecutablePath: 'chrome' },
    { browserExecutablePath: {} }, { browserExecutablePath: '/tmp/chrome\n--headless' },
    { browserLaunchTimeoutMs: 999 }, { browserLaunchTimeoutMs: 60001 }])
    assert.throws(() => normalizeConfig({ allowedUsers: ['alice'], ...bad }, '/tmp/bridge'));
});

test('browser fallback configuration has independent profiles and rejects duplicate or malformed candidates', () => {
  const config = normalizeConfig({ allowedUsers: ['alice'], browserProfileDirectory: 'Profile 2',
    browserExecutablePath: require('node:path').resolve('chrome'),
    browserFallbacks: [{ browserType: 'edge', browserProfileDirectory: ' Default ' }] }, '/tmp/bridge');
  assert.deepEqual(config.browserFallbacks, [{ browserType: 'edge', browserProfileDirectory: 'Default', browserExecutablePath: '' }]);
  assert.equal(normalizeConfig({ allowedUsers: ['alice'], browserType: 'edge', browserFallbacks: [{ browserType: 'chrome' }] }, '/tmp/bridge').browserFallbacks[0].browserType, 'chrome');
  for (const browserFallbacks of ['edge', [null], [[]], [{}], [{ browserType: 'firefox' }],
    [{ browserType: 'chrome' }], [{ browserType: 'edge' }, { browserType: 'edge' }],
    [{ browserType: 'edge', browserProfileDirectory: '../Default' }],
    [{ browserType: 'edge', browserExecutablePath: 'msedge.exe' }]])
    assert.throws(() => normalizeConfig({ allowedUsers: ['alice'], browserFallbacks }, '/tmp/bridge'));
});

test('group conversation sharing accepts explicit boolean settings', () => {
  for (const groupChatShared of [true, false])
    assert.equal(normalizeConfig({ allowedUsers: ['alice'], groupChatShared }, '/tmp/bridge').groupChatShared, groupChatShared);
});

test('command permissions require explicit management accounts and a boolean switch', () => {
  const config = normalizeConfig({ allowedUsers: ['*'], adminUsers: [' alice ', 'alice', 'bob'], commandPermissions: false }, '/tmp/bridge');
  assert.deepEqual(config.adminUsers, ['alice', 'bob']);
  assert.equal(config.commandPermissions, false);
  for (const bad of [{ adminUsers: '*' }, { adminUsers: ['*'] }, { adminUsers: [' * '] },
    { adminUsers: [1] }, { adminUsers: [''] }, { commandPermissions: 'false' }, { commandPermissions: 0 }])
    assert.throws(() => normalizeConfig({ allowedUsers: ['*'], ...bad }, '/tmp/bridge'));
});

test('media confirmation has a separate configurable budget and follows a longer text budget by default',()=>{
 assert.equal(normalizeConfig({allowedUsers:['*'],sendTimeoutMs:90000},'/tmp/bridge').mediaSendTimeoutMs,90000);
 assert.equal(normalizeConfig({allowedUsers:['*'],mediaSendTimeoutMs:100},'/tmp/bridge').mediaSendTimeoutMs,100);
});

test('obsolete pre-0.8 config keys are ignored without leaking into normalized runtime config', () => {
  const config = normalizeConfig({
    allowedUsers: ['alice'],
    groupChat: true,
    lmStudioBaseUrl: 'http://127.0.0.1:1234/v1',
    lmStudioModel: 'qwen3-8b',
    lmStudioApiKey: 'secret-token',
    lmStudioPresetsDir: '/tmp/presets',
    groupFriendGroups: ['group-1'],
    groupFriendProvider: 'lmstudio',
    helpBanner: true,
    unknownExtra: 'ignored',
  }, '/tmp/bridge');
  assert.equal(config.groupChat, true);
  for (const dropped of [
    'lmStudioBaseUrl', 'lmStudioModel', 'lmStudioApiKey', 'lmStudioPresetsDir',
    'groupFriendGroups', 'groupFriendProvider', 'helpBanner', 'unknownExtra',
  ]) {
    assert.equal(Object.hasOwn(config, dropped), false, dropped + ' must not leak into runtime config');
  }
});

test('malformed access, timing, port and retention settings fail immediately', () => {
  for (const bad of [{ allowedUsers: '*' }, { allowedUsers: [1] }, { allowedUsers: [''] },
    { groupChat: 'false' }, { groupChatShared: 'false' }, { groupChatShared: 1 }, { notifyProgress: 'false' }, { dataDir: {} }, { dataDir: '' },
    { skillsDir: {} }, { skillsDir: '' }, { skillsDir: 'bad\x00path' },
    { defaultWebProvider: 'lmstudio' }, { defaultWebProvider: 'unknown' }, { defaultWebProvider: 123 },
    { webBridgePort: -1 }, { webBridgePort: 65536 }, { webBridgePort: 1.5 },
    { sendTimeoutMs: 2147483648 }, { mediaSendTimeoutMs: 0 }, { mediaSendTimeoutMs: NaN },
    { mediaSendTimeoutMs: 2147483648 }, { replyTimeoutMs: Infinity }, { retentionDays: -1 },
    { retentionDays: 'invalid' }, { maxInputImages: 11 }]) {
    assert.throws(() => normalizeConfig({ allowedUsers: ['*'], ...bad }, '/tmp/bridge'));
  }
  assert.throws(
    () => normalizeConfig({ allowedUsers: ['*'], defaultWebProvider: 'lmstudio' }, '/tmp/bridge'),
    /defaultWebProvider 必须是/,
  );
});
