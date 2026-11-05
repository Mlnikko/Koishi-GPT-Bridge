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

async function page({ desktop = false, send, saveError, userAgent = '', clipboardError } = {}) {
  let options, blob;
  const mounted = [], anchors = [], delayed = [], revoked = [], copied = [], calls = [];
  const h = (type, props, children) => {
    if (children === undefined) { children = props; props = {}; }
    if (typeof children?.default === 'function') children = children.default();
    return { type, props, children };
  };
  const sandbox = {
    imports: {
      vue: { h, ref: value => ({ value }), resolveComponent: name => name,
        onMounted: callback => mounted.push(callback), onActivated() {}, onUnmounted() {}, onDeactivated() {} },
      '@koishijs/client': { send: async type => {
        calls.push(type);
        if (type === 'chatgpt-bridge/setup') return { version, browserOnline: false, bridgeUrl: 'http://127.0.0.1:5142' };
        return send?.(type);
      } },
    },
    window: desktop ? { __KOI_SHELL__: { agent: 'shellwin' } } : {},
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
  sandbox.activate({ page: value => { options = value; } });
  const render = options.component.setup();
  for (const start of mounted) start();
  await new Promise(resolve => setImmediate(resolve));
  const button = label => nodesOf(render()).find(node => node.type === 'button' && textOf(node).includes(label));
  const chooseBrowser = value => nodesOf(render()).find(node => node.type === 'select').props.onChange({ target: { value } });
  return { button, chooseBrowser, text: () => textOf(render()), calls, anchors, delayed, revoked, copied, blob: () => blob };
}

test('Windows Desktop can export and copy a folder when its download cannot be saved', async () => {
  const outputDir = 'C:\\Users\\测试用户\\Koishi 实例\\data\\custom\\browser-extension';
  const ui = await page({ desktop: true, saveError: Error('WebView download unavailable'), send: async type =>
    type.endsWith('/export-extension') ? { outputDir } : { filename: 'extension.zip', base64: 'UEs=' } });
  assert.ok(ui.button('在本机生成扩展文件夹').props.class.includes('el-button--primary'));
  await ui.button('下载 Chrome / Edge 扩展 ZIP').props.onClick();
  assert.match(ui.text(), /保存扩展 ZIP失败：WebView download unavailable/);
  assert.ok(!ui.text().includes('下载已开始'));
  assert.equal(ui.anchors[0].attached, false);
  assert.equal(ui.delayed.length, 1, 'a failed click must still release the Blob URL');
  await ui.button('在本机生成扩展文件夹').props.onClick();
  assert.match(ui.text(), /扩展文件夹已生成，无需解压/);
  assert.ok(ui.text().includes(outputDir));
  assert.ok(!ui.text().includes('WebView download unavailable'));
  await ui.button('复制文件夹路径').props.onClick();
  assert.deepEqual(ui.copied, [outputDir]);
  assert.equal(ui.anchors.length, 1, 'folder export never starts another browser download');
});

test('the shared Chrome / Edge ZIP download preserves the paired archive bytes and delays URL cleanup', async () => {
  const archive = extensionPackage({ packageRoot: path.join(__dirname, '../..'), version, port: 5142, token: 'a'.repeat(64) });
  const ui = await page({ send: async () => ({ filename: archive.filename, base64: archive.bytes.toString('base64') }) });
  await ui.button('下载 Chrome / Edge 扩展 ZIP').props.onClick();
  assert.equal(ui.anchors[0].clicked, true);
  assert.equal(ui.anchors[0].download, archive.filename);
  assert.deepEqual(Buffer.from(await ui.blob().arrayBuffer()), archive.bytes);
  const files = unzipSync(new Uint8Array(await ui.blob().arrayBuffer()));
  assert.equal(JSON.parse(Buffer.from(files['manifest.json'])).version, version);
  assert.match(ui.text(), /下载已开始/);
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
test('folder export explains the console failure: ' + failure, async () => {
  const ui = await page({ desktop: true, send: async () => { throw failure; } });
  await ui.button('在本机生成扩展文件夹').props.onClick();
  assert.match(ui.text(), expected);
  assert.ok(!ui.text().includes('扩展文件夹已生成'));
  assert.equal(ui.button('在本机生成扩展文件夹').props.disabled, false);
});

test('a disconnected console response never reports a download or export as successful', async () => {
  const ui = await page();
  for (const label of ['下载 Chrome / Edge 扩展 ZIP', '在本机生成扩展文件夹']) {
    await ui.button(label).props.onClick();
    assert.match(ui.text(), /控制台连接未就绪/);
  }
  assert.equal(ui.anchors.length, 0);
  assert.ok(!ui.text().includes('下载已开始'));
  assert.ok(!ui.text().includes('扩展文件夹已生成'));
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

test('Desktop can select Edge and load the same generated extension folder', async () => {
  const outputDir = 'C:\\Koishi\\data\\browser-extension';
  const ui = await page({ desktop: true, send: async () => ({ outputDir }) });
  assert.match(ui.text(), /在 Chrome 中加载/);
  ui.chooseBrowser('Edge');
  await ui.button('在本机生成扩展文件夹').props.onClick();
  assert.match(ui.text(), /请在 Edge 加载以下路径/);
  assert.ok(ui.text().includes(outputDir));
  await ui.button('复制文件夹路径').props.onClick();
  await ui.button('复制扩展管理地址').props.onClick();
  assert.deepEqual(ui.copied, [outputDir, 'edge://extensions']);
  assert.match(ui.text(), /先停用原浏览器中的此扩展/);
});

test('an Edge clipboard failure gives the correct address for manual installation', async () => {
  const ui = await page({ clipboardError: Error('clipboard unavailable') });
  ui.chooseBrowser('Edge');
  await ui.button('复制扩展管理地址').props.onClick();
  assert.match(ui.text(), /请手动复制 edge:\/\/extensions 并粘贴到 Edge 地址栏/);
  assert.ok(!ui.button('地址已复制'));
});
