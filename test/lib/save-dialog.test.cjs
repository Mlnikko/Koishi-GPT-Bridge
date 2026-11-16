'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { chooseSaveFile } = require('../../src/lib/save-dialog.cjs');

test('macOS passes a suggested ZIP name as data and preserves the selected path', async () => {
  const filename = '扩展 `not code` $(not-code).zip';
  const selected = '/Users/测试/保存位置/扩展.zip';
  const result = await chooseSaveFile({ filename }, { platform: 'darwin', run: async (file, args, options) => {
    assert.equal(file, '/usr/bin/osascript');
    assert.equal(args.at(-1), filename);
    assert.ok(!args[3].includes(filename));
    assert.equal(options.shell, undefined);
    return { stdout: selected + '\n' };
  } });
  assert.equal(result, selected);
});

test('Windows passes Unicode names via the environment and reads Unicode paths without shell expansion', async () => {
  const filename = '中文 $literal.zip';
  const selected = 'C:\\Users\\测试用户\\Downloads\\浏览器扩展.zip';
  const result = await chooseSaveFile({ filename }, { platform: 'win32', run: async (file, args, options) => {
    assert.ok(file.endsWith('powershell.exe'));
    assert.ok(args.includes('-STA'));
    assert.equal(options.env.KOISHI_BRIDGE_ZIP_NAME, filename);
    assert.ok(!Buffer.from(args.at(-1), 'base64').toString('utf16le').includes(filename));
    assert.equal(options.shell, undefined);
    return { stdout: selected };
  } });
  assert.equal(result, selected);
});

for (const platform of ['darwin', 'win32'])
test(platform + ' treats native dialog cancellation as a cancellation', async () => {
  assert.equal(await chooseSaveFile({ filename: 'extension.zip' }, {
    platform, run: async () => ({ stdout: platform === 'darwin' ? '\n' : '' }),
  }), null);
});

test('native dialog process errors give an actionable browser fallback', async () => {
  await assert.rejects(chooseSaveFile({ filename: 'extension.zip' }, {
    platform: 'darwin', run: async () => { throw Error('native API failed'); },
  }), /无法打开系统保存窗口.*Chrome \/ Edge/);
});

test('native dialog receives the disposal signal and keeps cancellation errors intact', async () => {
  const controller = new AbortController();
  const abort = Object.assign(Error('aborted'), { name: 'AbortError' });
  await assert.rejects(chooseSaveFile({ filename: 'extension.zip', signal: controller.signal }, {
    platform: 'darwin', run: async (file, args, options) => {
      assert.equal(options.signal, controller.signal);
      controller.abort();
      throw abort;
    },
  }), error => error === abort);
});
