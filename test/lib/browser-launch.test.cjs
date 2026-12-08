'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { launchBrowser } = require('../../src/lib/browser-launch.cjs');

function processStub(inspect, error) {
  return (file, args, options) => {
    inspect(file, args, options);
    const child = new EventEmitter();
    child.unref = () => { child.detached = true; };
    queueMicrotask(() => child.emit(error ? 'error' : 'spawn', error));
    return child;
  };
}

test('macOS opens the installed Chrome profile directly without shell commands or a temporary profile', async () => {
  await launchBrowser({ browserType: 'chrome', browserProfileDirectory: 'Profile 2' }, {
    platform: 'darwin', home: '/Users/test', exists: file => file.startsWith('/Applications/'),
    spawnProcess: processStub((file, args, options) => {
      assert.equal(file, '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome');
      assert.deepEqual(args, ['--profile-directory=Profile 2', 'about:blank']);
      assert.deepEqual(options, { detached: true, stdio: 'ignore', shell: false, windowsHide: true });
    }),
  });
});

test('macOS also finds an Edge installation in the user Applications directory', async () => {
  await launchBrowser({ browserType: 'edge' }, {
    platform: 'darwin', home: '/Users/test', exists: file => file.startsWith('/Users/test/Applications/'),
    spawnProcess: processStub((file, args) => {
      assert.equal(file, '/Users/test/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge');
      assert.deepEqual(args, ['about:blank']);
    }),
  });
});

for (const browserType of ['chrome', 'edge'])
test('Windows opens the extension manager using the configured profile and per-user ' + browserType + ' installation', async () => {
  const root = 'C:\\Users\\测试 用户\\AppData\\Local';
  const suffix = browserType === 'edge' ? 'Microsoft\\Edge\\Application\\msedge.exe' : 'Google\\Chrome\\Application\\chrome.exe';
  await launchBrowser({ browserType, browserProfileDirectory: 'Profile 1' }, {
    platform: 'win32', env: { LOCALAPPDATA: root }, home: 'C:\\Users\\测试 用户', openExtensions: true,
    exists: file => file === root + '\\' + suffix,
    spawnProcess: processStub((file, args, options) => {
      assert.equal(file, root + '\\' + suffix);
      assert.deepEqual(args, ['--profile-directory=Profile 1', `${browserType}://extensions`]);
      assert.equal(options.shell, false);
    }),
  });
});

test('a configured executable is passed literally and the browser survives its parent process', async () => {
  const executable = '/Applications/测试 `name` $(literal)/Chrome';
  await launchBrowser({ browserType: 'chrome', browserExecutablePath: executable }, {
    platform: 'linux', exists: file => file === executable,
    spawnProcess: processStub((file, args, options) => {
      assert.equal(file, executable);
      assert.equal(options.detached, true);
      assert.equal(options.shell, false);
    }),
  });
});

test('a missing installation fails with instructions and never spawns a process', async () => {
  await assert.rejects(launchBrowser({ browserType: 'edge' }, {
    platform: 'win32', exists: () => false,
    spawnProcess: () => assert.fail('must not spawn'),
  }), error => error.code === 'browser_launch' && /browserExecutablePath/.test(error.message));
});

test('launch errors remain actionable and do not become unhandled process events', async () => {
  await assert.rejects(launchBrowser({ browserType: 'chrome' }, {
    platform: 'darwin', exists: () => true, spawnProcess: processStub(() => {}, Error('EACCES')),
  }), error => error.code === 'browser_launch' && /无法启动/.test(error.message));
});

test('other systems require an explicit executable instead of guessing a shell command', async () => {
  await assert.rejects(launchBrowser({ browserType: 'chrome' }, { platform: 'linux' }), /browserExecutablePath/);
});
