'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { unzipSync } = require('fflate');
const { extensionPackage } = require('../../src/lib/extension-package.cjs');
const { version } = require('../../package.json');

// Execute the complete entry with only its ESM imports/registration adapted
// for the VM. Click the rendered buttons rather than exposing setup internals.
const source = fs.readFileSync(path.join(__dirname, '../../client/index.js'), 'utf8')
  .replace(/^import \{([^}]+)\} from '([^']+)';$/gm, (_, names, module) => `const {${names}} = imports[${JSON.stringify(module)}];`)
  .replace(/^export default /m, 'globalThis.activate = ');
const textOf = node => !node ? '' : typeof node === 'string' ? node : Array.isArray(node)
  ? node.map(textOf).join(' ') : textOf(node.children);
const nodesOf = node => !node || typeof node !== 'object' ? [] : Array.isArray(node)
  ? node.flatMap(nodesOf) : [node, ...nodesOf(node.children)];

async function page({ pagePath = '/chatgpt-bridge/setup', desktop = false, send, saveError, userAgent = '', clipboardError, saveFilePicker } = {}) {
  let blob;
  const pages = new Map();
  const mounted = [], unmounted = [], anchors = [], delayed = [], revoked = [], copied = [], calls = [], requests = [];
  const h = (type, props, children) => {
    if (children === undefined) { children = props; props = {}; }
    if (typeof children?.default === 'function') children = children.default();
    return { type, props, children };
  };
  const sandbox = {
    imports: {
      vue: { h, ref: value => ({ value }), computed: fn => ({ get value() { return fn(); } }), resolveComponent: name => name,
        onMounted: callback => mounted.push(callback), onActivated() {}, onUnmounted: callback => unmounted.push(callback), onDeactivated() {} },
      '@koishijs/client': { send: async (type, ...args) => {
        calls.push(type);
        requests.push({ type, args });
        if (type === 'chatgpt-bridge/setup') return { version, browserOnline: false, bridgeUrl: 'http://127.0.0.1:5142' };
        return send?.(type, ...args);
      } },
    },
    window: { ...(desktop && { __KOI_SHELL__: { agent: desktop === true ? 'shellwin' : desktop } }), showSaveFilePicker: saveFilePicker },
    navigator: { userAgent, clipboard: { writeText: async value => {
      if (clipboardError) throw clipboardError;
      copied.push(value);
    } } },
    document: {
      body: { appendChild: link => { link.attached = true; } },
      createElement: () => {
        const link = { click() { if (saveError) throw saveError; this.clicked = true; }, remove() { this.attached = false; } };
        anchors.push(link); return link;
      },
    },
    Blob, Uint8Array, atob,
    URL: { createObjectURL: value => { blob = value; return 'blob:extension'; }, revokeObjectURL: url => revoked.push(url) },
    setTimeout: (callback, delay) => delayed.push({ callback, delay }),
    setInterval() {}, clearInterval() {},
  };
  vm.runInNewContext(source, sandbox, { filename: 'client/index.js' });
  sandbox.activate({ page: value => { pages.set(value.path, value); } });
  const options = pages.get(pagePath);
  assert.ok(options, 'missing console page: ' + pagePath);
  const render = options.component.setup();
  for (const start of mounted) start();
  await new Promise(resolve => setImmediate(resolve));
  const button = label => nodesOf(render()).find(node => node.type === 'button' && textOf(node).includes(label));
  const chooseBrowser = value => nodesOf(render()).find(node => node.type === 'select').props.onChange({ target: { value } });
  return { button, chooseBrowser, render, nodes: () => nodesOf(render()), text: () => textOf(render()), pages, calls, requests, anchors, delayed, revoked, copied,
    blob: () => blob, unmount: () => { for (const callback of unmounted) callback(); } };
}

const desktopResult = result => async type => type === 'chatgpt-bridge/save-extension' ? { saveId: 'native-save' } : result;

test('quick setup generates a folder without a ZIP and copies its path before opening the selected browser', async () => {
  const outputDir = 'C:\\Koishi 实例\\data\\browser-extension';
  const ui = await page({ desktop: true, send: async (type, browser) => {
    if (type === 'chatgpt-bridge/export-extension') return { outputDir };
    assert.equal(type, 'chatgpt-bridge/open-extension-manager');
    assert.equal(browser, 'edge');
    assert.deepEqual(ui.copied, [outputDir]);
    return true;
  } });
  assert.ok(!ui.button('复制路径并打开扩展管理页'));
  await ui.button('生成配对扩展文件夹').props.onClick();
  assert.ok(ui.text().includes(outputDir));
  ui.chooseBrowser('Edge');
  await ui.button('复制路径并打开扩展管理页').props.onClick();
  assert.deepEqual(ui.calls, ['chatgpt-bridge/setup', 'chatgpt-bridge/export-extension', 'chatgpt-bridge/open-extension-manager']);
  assert.equal(ui.anchors.length, 0);
  assert.ok(!ui.nodes().some(node => node.props.role === 'alert'));
});

test('quick setup preserves the folder and provides manual steps when opening the browser or copying fails', async () => {
  const outputDir = '/Users/测试/Koishi data/browser-extension';
  const ui = await page({ clipboardError: Error('clipboard unavailable'), send: async type => {
    if (type === 'chatgpt-bridge/export-extension') return { outputDir };
    throw Error('未找到 Google Chrome');
  } });
  await ui.button('生成配对扩展文件夹').props.onClick();
  await ui.button('复制路径并打开扩展管理页').props.onClick();
  assert.match(ui.text(), /请手动复制扩展文件夹路径.*未找到 Google Chrome.*chrome:\/\/extensions/);
  assert.ok(ui.text().includes(outputDir));
  assert.equal(ui.button('复制路径并打开扩展管理页').props.disabled, false);
  assert.ok(ui.button('下载 Chrome / Edge 扩展 ZIP'));
});

for (const agent of ['shellwin', 'shellmac'])
test(agent + ' saves a ZIP on the Koishi machine without relying on WebView downloads', async () => {
  const outputFile = agent === 'shellwin'
    ? 'C:\\Users\\测试用户\\Koishi 实例\\data\\downloads\\chatgpt-bridge.zip'
    : '/Users/测试用户/Koishi 实例/data/downloads/chatgpt-bridge.zip';
  const ui = await page({ desktop: agent, send: desktopResult({ outputFile }) });
  await ui.button('保存 Chrome / Edge 扩展 ZIP 到本机').props.onClick();
  assert.deepEqual(ui.calls, ['chatgpt-bridge/setup', 'chatgpt-bridge/save-extension', 'chatgpt-bridge/extension-save-status']);
  assert.equal(ui.requests[1].args[0].choosePath, true);
  assert.equal(ui.requests[2].args[0], 'native-save');
  assert.match(ui.text(), /选择 ZIP 保存位置/);
  assert.match(ui.text(), /ZIP 已保存到运行 Koishi 的电脑/);
  assert.ok(ui.text().includes(outputFile));
  assert.ok(!ui.text().includes('下载已开始'));
  assert.equal(ui.anchors.length, 0, 'a WebView can silently ignore a download without throwing');
  assert.equal(ui.blob(), undefined);
  await ui.button('复制 ZIP 路径').props.onClick();
  assert.deepEqual(ui.copied, [outputFile]);
});

test('Desktop can retry saving a ZIP after a save failure', async () => {
  const outputFile = 'C:\\Users\\测试用户\\Koishi 实例\\data\\downloads\\extension.zip';
  let attempts = 0;
  const ui = await page({ desktop: true, send: async type => {
    if (type === 'chatgpt-bridge/save-extension') return { saveId: 'native-save' };
    if (++attempts === 1) throw Error('EACCES: cannot save ZIP');
    return { outputFile };
  } });
  await ui.button('保存 Chrome / Edge 扩展 ZIP 到本机').props.onClick();
  assert.match(ui.text(), /保存扩展 ZIP失败：EACCES/);
  assert.ok(!ui.text().includes('ZIP 已保存'));
  assert.ok(!ui.text().includes('下载已开始'));
  assert.equal(ui.anchors.length, 0);
  assert.equal(ui.button('保存 Chrome / Edge 扩展 ZIP 到本机').props.disabled, false);
  await ui.button('保存 Chrome / Edge 扩展 ZIP 到本机').props.onClick();
  assert.match(ui.text(), /ZIP 已保存到运行 Koishi 的电脑/);
  assert.ok(ui.text().includes(outputFile));
  assert.ok(!ui.text().includes('EACCES'));
  await ui.button('复制 ZIP 路径').props.onClick();
  assert.deepEqual(ui.copied, [outputFile]);
  assert.equal(ui.anchors.length, 0);
});

test('cancelling the Desktop save dialog leaves the single ZIP action ready to retry', async () => {
  const ui = await page({ desktop: true, send: desktopResult({ cancelled: true }) });
  await ui.button('保存 Chrome / Edge 扩展 ZIP 到本机').props.onClick();
  assert.ok(!ui.text().includes('ZIP 已保存'));
  assert.ok(!ui.text().includes('失败'));
  assert.ok(!ui.button('复制 ZIP 路径'));
  assert.equal(ui.button('保存 Chrome / Edge 扩展 ZIP 到本机').props.disabled, false);
  assert.equal(ui.anchors.length, 0);
  await ui.button('保存 Chrome / Edge 扩展 ZIP 到本机').props.onClick();
  assert.equal(ui.calls.filter(type => type === 'chatgpt-bridge/save-extension').length, 2);
});

test('Desktop waits for a native selection across short status requests and prevents duplicate dialogs', async () => {
  let checks = 0;
  const ui = await page({ desktop: true, send: async type => {
    if (type === 'chatgpt-bridge/save-extension') return { saveId: 'native-save' };
    return ++checks === 1 ? { pending: true } : { outputFile: '/Users/测试/Downloads/我的扩展.zip' };
  } });
  const click = ui.button('保存 Chrome / Edge 扩展 ZIP 到本机').props.onClick;
  const saving = click();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(ui.button('等待选择保存位置').props.disabled, true);
  await click();
  assert.equal(ui.calls.filter(type => type === 'chatgpt-bridge/save-extension').length, 1);
  assert.equal(ui.delayed[0].delay, 1000);
  ui.delayed[0].callback();
  await saving;
  assert.equal(checks, 2);
  assert.match(ui.text(), /我的扩展\.zip/);
});

test('destroying the setup page stops native-save status polling', async () => {
  let checks = 0;
  const ui = await page({ desktop: true, send: async type => {
    if (type === 'chatgpt-bridge/save-extension') return { saveId: 'native-save' };
    if (++checks > 1) throw Error('polled after page destruction');
    return { pending: true };
  } });
  const saving = ui.button('保存 Chrome / Edge 扩展 ZIP 到本机').props.onClick();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(checks, 1);
  ui.unmount(); ui.delayed[0].callback();
  await saving;
  assert.equal(checks, 1);
  assert.ok(!ui.text().includes('失败'));
});

for (const desktop of [false, true])
test('a download response arriving after page destruction does not start more work: Desktop=' + desktop, async () => {
  let finish;
  const ui = await page({ desktop, send: () => new Promise(resolve => { finish = resolve; }) });
  const saving = ui.button(desktop ? '保存 Chrome / Edge 扩展 ZIP 到本机' : '下载 Chrome / Edge 扩展 ZIP').props.onClick();
  ui.unmount();
  finish(desktop ? { saveId: 'native-save' } : { filename: 'extension.zip', base64: 'UEs=' });
  await saving;
  assert.equal(ui.calls.length, 2);
  assert.equal(ui.anchors.length, 0);
  assert.equal(ui.delayed.length, 0);
  assert.ok(!ui.text().includes('失败'));
});

test('Desktop never reports a missing ZIP save response as success', async () => {
  const ui = await page({ desktop: true });
  await ui.button('保存 Chrome / Edge 扩展 ZIP 到本机').props.onClick();
  assert.match(ui.text(), /控制台连接未就绪/);
  assert.ok(!ui.text().includes('ZIP 已保存'));
  assert.equal(ui.anchors.length, 0);
});

test('the shared Chrome / Edge ZIP download preserves the paired archive bytes and delays URL cleanup', async () => {
  const archive = extensionPackage({ packageRoot: path.join(__dirname, '../..'), version, port: 5142, token: 'a'.repeat(64) });
  const ui = await page({
    send: async () => ({ filename: archive.filename, base64: archive.bytes.toString('base64') }),
    saveFilePicker: () => { throw Error('Chrome / Edge should use the normal browser download'); },
  });
  await ui.button('下载 Chrome / Edge 扩展 ZIP').props.onClick();
  assert.equal(ui.anchors[0].clicked, true);
  assert.equal(ui.anchors[0].download, archive.filename);
  assert.deepEqual(ui.calls, ['chatgpt-bridge/setup', 'chatgpt-bridge/download-extension']);
  assert.deepEqual(Buffer.from(await ui.blob().arrayBuffer()), archive.bytes);
  const files = unzipSync(new Uint8Array(await ui.blob().arrayBuffer()));
  assert.equal(JSON.parse(Buffer.from(files['manifest.json'])).version, version);
  assert.match(ui.text(), /已请求浏览器下载/);
  assert.deepEqual(ui.revoked, []);
  assert.ok(ui.delayed[0].delay >= 60000, 'leave time for an embedded download handler to read the URL');
  ui.delayed[0].callback();
  assert.deepEqual(ui.revoked, ['blob:extension']);
});

test('download surfaces RPC errors supplied as a string instead of hiding them', async () => {
  const ui = await page({ send: async () => { throw 'Error: ENOENT: missing popup.js\n    at private stack'; } });
  await ui.button('下载 Chrome / Edge 扩展 ZIP').props.onClick();
  assert.match(ui.text(), /生成扩展 ZIP失败：Error: ENOENT: missing popup.js/);
  assert.ok(!ui.text().includes('private stack'));
  assert.equal(ui.anchors.length, 0);
});

for (const [failure, expected] of [['unauthorized', /需要管理员权限/], ['timeout', /请求超时/], ['not implemented', /请重启 Koishi/]])
test('ZIP saving explains the console failure: ' + failure, async () => {
  const ui = await page({ desktop: true, send: async () => { throw failure; } });
  await ui.button('保存 Chrome / Edge 扩展 ZIP 到本机').props.onClick();
  assert.match(ui.text(), expected);
  assert.ok(!ui.text().includes('ZIP 已保存'));
  assert.equal(ui.button('保存 Chrome / Edge 扩展 ZIP 到本机').props.disabled, false);
});

test('a disconnected console response never reports a download as successful', async () => {
  const ui = await page();
  await ui.button('下载 Chrome / Edge 扩展 ZIP').props.onClick();
  assert.match(ui.text(), /控制台连接未就绪/);
  assert.equal(ui.anchors.length, 0);
  assert.ok(!ui.text().includes('下载已开始'));
});

test('Edge opens the correct installation instructions and copies its own extensions address', async () => {
  const ui = await page({ userAgent: 'Mozilla/5.0 Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0' });
  assert.match(ui.text(), /在 Edge 中加载/);
  assert.match(ui.text(), /开启“开发人员模式” → 点击“加载解压缩的扩展”/);
  assert.match(ui.text(), /edge:\/\/extensions/);
  assert.ok(!ui.text().includes('chrome://extensions'));
  await ui.button('复制扩展管理地址').props.onClick();
  assert.deepEqual(ui.copied, ['edge://extensions']);
  assert.ok(ui.button('地址已复制'));
  ui.chooseBrowser('Chrome');
  assert.ok(ui.button('复制扩展管理地址'), 'changing browser resets the copied state');
  assert.match(ui.text(), /在 Chrome 中加载/);
  assert.match(ui.text(), /开启“开发者模式” → 点击“加载未打包的扩展程序”/);
  await ui.button('复制扩展管理地址').props.onClick();
  assert.deepEqual(ui.copied, ['edge://extensions', 'chrome://extensions']);
});

test('Desktop can select Edge and save the same paired ZIP', async () => {
  const outputFile = 'C:\\Koishi\\data\\downloads\\extension.zip';
  const ui = await page({ desktop: true, send: desktopResult({ outputFile }) });
  assert.match(ui.text(), /在 Chrome 中加载/);
  ui.chooseBrowser('Edge');
  await ui.button('保存 Chrome / Edge 扩展 ZIP 到本机').props.onClick();
  assert.match(ui.text(), /在 Edge 中加载/);
  assert.ok(ui.text().includes(outputFile));
  await ui.button('复制 ZIP 路径').props.onClick();
  await ui.button('复制扩展管理地址').props.onClick();
  assert.deepEqual(ui.copied, [outputFile, 'edge://extensions']);
  assert.match(ui.text(), /先停用原浏览器中的此扩展/);
});

test('an Edge clipboard failure gives the correct address for manual installation', async () => {
  const ui = await page({ clipboardError: Error('clipboard unavailable') });
  ui.chooseBrowser('Edge');
  await ui.button('复制扩展管理地址').props.onClick();
  assert.match(ui.text(), /请手动复制 edge:\/\/extensions 并粘贴到 Edge 地址栏/);
  assert.ok(!ui.button('地址已复制'));
});
