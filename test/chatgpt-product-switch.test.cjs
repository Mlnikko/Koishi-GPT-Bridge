'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { createDocument, el, img } = require('./helpers/dom.cjs');
const source = fs.readFileSync(path.join(__dirname, '../browser-extension/providers/chatgpt/page.js'), 'utf8');

function fixture() {
  const document = createDocument(), actions = [];
  const location = { pathname: '/', href: 'https://chatgpt.com/' };
  const trigger = el('button', { id: 'trigger', 'aria-label': '切换模式，当前模式：Codex',
    'aria-haspopup': 'menu', 'aria-expanded': 'false' });
  const editor = el('div', { contenteditable: 'true', role: 'textbox', 'data-codex-composer': '' });
  const body = el('div', { 'data-composer-body': '' }, [editor]);
  document.body.appendChild(el('header', {}, [trigger]));
  document.body.appendChild(el('main', {}, [body]));
  document.execCommand = command => actions.push(command);
  editor.focus = () => actions.push('focus-editor');
  const row = (name, description) => {
    const item = el('div', { role: 'menuitem' }, [
      el('div', {}, [el('span', {}, [el('span', {}, [name]), el('span', {}, [description])])]),
    ]);
    item.click = () => actions.push('click-' + name);
    return item;
  };
  // The text of each description is independent of the selectable title.
  const chat = row('ChatGPT', '发起对话'), codex = row('Codex', '在 ChatGPT 中处理代码');
  const menu = el('div', { role: 'menu', id: 'menuid', 'aria-labelledby': 'trigger' }, [codex, chat]);
  const expand = () => {
    trigger.setAttribute('aria-expanded', 'true');
    trigger.setAttribute('aria-controls', 'menuid');
    document.body.appendChild(menu);
  };
  class KeyboardEvent {
    constructor(type, options) { this.type = type; Object.assign(this, options); }
  }
  trigger.click = () => actions.push('click-trigger');
  trigger.dispatchEvent = event => {
    actions.push(event.type + '-' + event.key);
    if (event instanceof KeyboardEvent && event.type === 'keydown' && event.key === 'ArrowDown') expand();
    return true;
  };
  const sandbox = { document, location, KeyboardEvent };
  vm.runInNewContext(source, sandbox);
  const job = { phase: 'opening', mode: 'chat' };
  const step = (op, extra) => sandbox.chatgptPageStep(op, { ...job, ...extra });
  const act = productAction => step('switchProduct', { productAction });
  return { document, location, trigger, editor, body, menu, chat, row, expand, actions, job, step, act };
}

test('an empty Codex homepage opens the linked menu and selects only the ChatGPT title in separate steps', async () => {
  const f = fixture();
  const before = await f.step('inspect');
  assert.equal(before.product, 'codex');
  assert.equal(before.productAction, 'open');
  assert.deepEqual(f.actions, []);
  assert.equal((await f.act('open')).acted, true);
  const expanded = await f.step('inspect');
  assert.equal(expanded.product, 'codex');
  assert.equal(expanded.productAction, 'select');
  assert.deepEqual(f.actions, ['keydown-ArrowDown']);
  assert.equal((await f.act('select')).acted, true);
  assert.deepEqual(f.actions, ['keydown-ArrowDown', 'click-ChatGPT']);
  assert.equal(f.editor.innerText, '');
});

test('a stale request cannot open an expanded menu or select from a closed one', async () => {
  const f = fixture();
  assert.notEqual((await f.act('select')).acted, true);
  f.expand();
  assert.notEqual((await f.act('open')).acted, true);
  assert.deepEqual(f.actions, []);
});

for (const [reason, change] of [
  ['a description alone says ChatGPT', f => { f.menu.childNodes = [f.row('Codex', '编写代码'), f.row('Other', 'ChatGPT')]; }],
  ['a title only begins with ChatGPT', f => { f.menu.childNodes = [f.row('Codex', '编写代码'), f.row('ChatGPT Pro', '聊天')]; }],
  ['two choices share the ChatGPT title', f => f.menu.appendChild(f.row('ChatGPT', '另一项'))],
  ['the choice is disabled', f => f.chat.setAttribute('aria-disabled', 'true')],
  ['the choice is hidden', f => f.chat.setAttribute('hidden', '')],
  ['the menu is hidden', f => f.menu.setAttribute('aria-hidden', 'true')],
  ['the trigger controls another menu', f => f.trigger.setAttribute('aria-controls', 'other-menu')],
  ['the menu belongs to another trigger', f => f.menu.setAttribute('aria-labelledby', 'other-trigger')],
]) test('does not select ChatGPT when ' + reason, async () => {
  const f = fixture();
  f.expand();
  change(f);
  assert.notEqual((await f.step('inspect')).productAction, 'select');
  assert.notEqual((await f.act('select')).acted, true);
  assert.deepEqual(f.actions, []);
});

for (const [reason, change] of [
  ['a draft', f => f.editor.appendChild('未发送的草稿')],
  ['an attachment', f => f.body.appendChild(img('blob:fixture'))],
  ['an upload', f => f.body.appendChild(el('div', { role: 'progressbar' }))],
  ['an active response', f => f.body.appendChild(el('button', { 'aria-label': 'Stop generating' }))],
  ['a second editor', f => f.body.appendChild(el('div', { role: 'textbox', contenteditable: 'true' }))],
  ['a hidden editor', f => f.editor.setAttribute('hidden', '')],
  ['a missing composer marker', f => { delete f.editor.attrs['data-codex-composer']; }],
  ['a hidden switcher', f => f.trigger.setAttribute('hidden', '')],
  ['a disabled switcher', f => f.trigger.setAttribute('aria-disabled', 'true')],
  ['an ambiguous switcher', f => f.document.body.appendChild(el('button', { ...f.trigger.attrs, id: 'another' }))],
  ['an unknown product', f => f.trigger.setAttribute('aria-label', '切换模式')],
  ['a changed product', f => f.trigger.setAttribute('aria-label', '切换模式，当前模式：ChatGPT')],
  ['a historical turn', f => f.body.parentElement.appendChild(el('div', { 'data-message-author-role': 'user' }))],
  ['a conversation route', f => { f.location.pathname = '/c/11111111-2222-3333-4444-555555555555'; }],
  ['a retired task mode', f => { f.job.mode = 'work'; }],
  ['a later task phase', f => { f.job.phase = 'filled'; }],
]) test('rechecks both switch actions after detecting ' + reason, async () => {
  for (const action of ['open', 'select']) {
    const f = fixture();
    if (action === 'select') f.expand();
    change(f);
    assert.notEqual((await f.step('inspect')).productAction, action);
    assert.notEqual((await f.act(action)).acted, true);
    assert.deepEqual(f.actions, []);
  }
});

test('a ChatGPT header cannot authorize writing to a lingering Codex editor', async () => {
  const f = fixture();
  f.trigger.setAttribute('aria-label', '切换模式，当前模式：ChatGPT');
  const send = el('button', { 'aria-label': '发送' });
  send.click = () => f.actions.push('send');
  f.body.appendChild(send);
  const message = '普通对话';
  assert.notEqual((await f.step('prepare', { message })).prepared, true);
  assert.notEqual((await f.step('submit', { message })).filled, true);
  f.editor.appendChild(message);
  assert.notEqual((await f.step('send', { message, draft: message })).clicked, true);
  assert.deepEqual(f.actions, []);
});

test('after selection the product stays unconfirmed until the ChatGPT form replaces the Codex editor', async () => {
  const f = fixture();
  f.job.productSwitch = 'select';
  f.trigger.setAttribute('aria-label', '切换模式，当前模式：ChatGPT');
  f.body.childNodes = [];
  assert.equal((await f.step('inspect')).product, 'unknown');
  const editor = el('div', { role: 'textbox', contenteditable: 'true', 'aria-label': '询问 ChatGPT' });
  f.body.appendChild(el('form', {}, [editor]));
  f.trigger.setAttribute('aria-expanded', 'true');
  assert.equal((await f.step('inspect')).product, 'unknown');
  f.trigger.setAttribute('aria-expanded', 'false');
  const verified = await f.step('inspect');
  assert.equal(verified.product, 'chatgpt');
  assert.equal(verified.editor, true);
  assert.deepEqual(f.actions, []);
});
