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
  assert.equal(config.groupChatShared, false);
  assert.equal(config.notifyProgress, false);
  assert.equal(config.commandPermissions, true);
  assert.equal(config.autoLaunchBrowser, false);
  assert.equal(config.browserType, 'chrome');
  assert.deepEqual(config.browserFallbacks, []);
  assert.equal(config.browserProfileDirectory, '');
  assert.equal(config.browserLaunchTimeoutMs, 30000);
  assert.deepEqual(config.adminUsers, []);
  assert.deepEqual(config.groupFriendGroups, []);
  assert.equal(config.groupFriendProbability, 0.02);
  assert.equal(config.groupFriendContextChars, 10000);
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

test('group friend configuration requires explicit groups and admins and bounded policy values', () => {
  const base = { allowedUsers: ['alice'] };
  const normalized = normalizeConfig({ ...base, groupFriendGroups: [' g ', 'g'], defaultWebProvider: 'deepseek' }, '/tmp/bridge');
  assert.deepEqual(normalized.groupFriendGroups, ['g']);
  assert.equal(normalized.groupFriendProvider, 'deepseek');
  for (const bad of [{ groupFriendGroups: '*' }, { groupFriendGroups: ['*'] }, { groupFriendGroups: [''] },
    { groupFriendAdmins: [' * '] }, { groupFriendAdmins: [1] }, { groupFriendProbability: -1 },
    { groupFriendProbability: 1.1 }, { groupFriendProbability: NaN }, { groupFriendHourlyLimit: -1 },
    { groupFriendCooldownMs: -1 }, { groupFriendHistoryMessages: 0 }, { groupFriendHistoryHours: 0 },
    { groupFriendContextChars: 999 }, { groupFriendProvider: 'unknown' }])
    assert.throws(() => normalizeConfig({ ...base, ...bad }, '/tmp/bridge'));
});

test('media confirmation has a separate configurable budget and follows a longer text budget by default',()=>{
 assert.equal(normalizeConfig({allowedUsers:['*'],sendTimeoutMs:90000},'/tmp/bridge').mediaSendTimeoutMs,90000);
 assert.equal(normalizeConfig({allowedUsers:['*'],mediaSendTimeoutMs:100},'/tmp/bridge').mediaSendTimeoutMs,100);
});

test('malformed access, timing, port and retention settings fail immediately', () => {
  for (const bad of [{ allowedUsers: '*' }, { allowedUsers: [1] }, { allowedUsers: [''] },
    { groupChat: 'false' }, { groupChatShared: 'false' }, { groupChatShared: 1 }, { notifyProgress: 'false' }, { dataDir: {} }, { dataDir: '' },
    { skillsDir: {} }, { skillsDir: '' }, { skillsDir: 'bad\x00path' },
    { webBridgePort: -1 }, { webBridgePort: 65536 }, { webBridgePort: 1.5 },
    { sendTimeoutMs: 2147483648 }, { mediaSendTimeoutMs: 0 }, { mediaSendTimeoutMs: NaN },
    { mediaSendTimeoutMs: 2147483648 }, { replyTimeoutMs: Infinity }, { retentionDays: -1 },
    { retentionDays: 'invalid' }, { maxInputImages: 11 }]) {
    assert.throws(() => normalizeConfig({ allowedUsers: ['*'], ...bad }, '/tmp/bridge'));
  }
});

test('LM Studio settings validate local endpoints, credentials and context limits', () => {
  const defaults = normalizeConfig({ allowedUsers: ['*'] }, '/tmp/bridge');
  assert.equal(defaults.lmStudioBaseUrl, 'http://127.0.0.1:1234/v1');
  assert.equal(defaults.lmStudioMaxTokens, 2048);
  assert.equal(defaults.lmStudioHistoryImages, 4);
  assert.equal(defaults.lmStudioHistoryImageBytes, 20 * 1024 * 1024);
  const large = normalizeConfig({ allowedUsers: ['*'], maxInputImages: 6 }, '/tmp/bridge');
  assert.equal(large.lmStudioHistoryImages, 6);
  assert.equal(large.lmStudioHistoryImageBytes, 60 * 1024 * 1024);
  assert.equal(normalizeConfig({ allowedUsers: ['*'], lmStudioBaseUrl: 'http://localhost:5678/v1/' }, '/tmp/bridge').lmStudioBaseUrl, 'http://localhost:5678/v1');
  for (const bad of [{ lmStudioBaseUrl: 'http://example.com/v1' }, { lmStudioBaseUrl: 'http://127.0.0.1:1234' },
    { lmStudioBaseUrl: 'http://user:secret@localhost:1234/v1' }, { lmStudioBaseUrl: 'http://localhost:1234/v1?key=secret' },
    { lmStudioApiKey: 'secret\nheader' }, { lmStudioModel: {} }, { lmStudioMaxTokens: 0 },
    { lmStudioHistoryTurns: 101 }, { lmStudioHistoryChars: -1 }, { lmStudioHistoryImages: 1 },
    { lmStudioHistoryImages: 101 }, { lmStudioHistoryImageBytes: 1 }])
    assert.throws(() => normalizeConfig({ allowedUsers: ['*'], ...bad }, '/tmp/bridge'));
});
