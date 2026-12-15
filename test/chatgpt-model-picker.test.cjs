'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { el, createDocument } = require('./helpers/dom.cjs');
const source = fs.readFileSync(path.join(__dirname, '../browser-extension/providers/chatgpt/page.js'), 'utf8');
const astra = 'GPT-6.3 Astra';
const labels = { instant: '即时', light: '轻度', medium: '中', high: '高', xhigh: '极高', max: '最高', pro: 'Pro' };
const thread = '11111111-2222-3333-4444-555555555555';

// Both panes stay mounted. The default radio stays selected even when the slider
// crosses from Sol to Astra, changing the model in the visible header.
function picker({ model = astra, index = 5, threadId = '', noInstant = false, english = false, closeBy = 'click' } = {}) {
  const document = createDocument(), changes = [], clicks = [], menuEvents = [];
  const product = el('button', { 'aria-label': '切换模式，当前模式：ChatGPT' });
  document.body.appendChild(product);
  const editor = el('div', { role: 'textbox', contenteditable: 'true' });
  const send = el('button', { 'aria-label': '发送' });
  const trigger = el('button', { id: 'picker', 'aria-label': '选择 ChatGPT 模型', 'aria-expanded': 'false',
    'aria-controls': 'picker-menu', 'data-composer-navigation-target': 'reasoning', 'data-selected-reasoning-effort': 'none' });
  document.body.appendChild(el('form', {}, [editor, trigger, send]));
  const toggle = el('div', { role: 'menuitem', 'aria-label': '选择模型', 'data-model-picker-view-toggle': 'true' });
  const status = el('span', { role: 'status', id: 'level' });
  const thumb = el('span', { role: 'slider', 'aria-hidden': 'true', 'aria-valuemin': '0', 'aria-valuemax': '5' });
  const slider = el('div', { role: 'menuitem', 'data-reasoning-slider': 'true', 'aria-describedby': 'level hint' }, [thumb]);
  const simple = el('div', {}, [toggle, status, el('span', { id: 'hint' }, ['使用左右方向键调整强度']), slider]);
  const advanced = el('div');
  const group = el('div', { role: 'group', 'data-merged-picker': 'true' }, [simple, advanced]);
  const menu = el('div', { role: 'menu', id: 'picker-menu', 'aria-labelledby': 'picker', hidden: '' }, [group]);
  document.body.appendChild(menu);
  const write = (node, text) => { node.childNodes = []; node.appendChild(text); };
  const open = view => {
    group.setAttribute('data-model-picker-view', view);
    for (const [pane, active] of [[simple, view === 'simple'], [advanced, view === 'advanced']]) {
      pane.setAttribute('aria-hidden', String(!active));
      if (active) delete pane.attrs.inert;
      else pane.attrs.inert = '';
    }
  };
  const render = () => {
    const levels = model === astra ? ['light', 'medium', 'high', 'xhigh', 'max', 'pro']
      : [noInstant ? 'light' : 'instant', 'medium', 'high', 'light', 'medium', 'pro'];
    const name = model === astra || index >= 3 ? '6.3 Astra' : '6.2 Sol';
    const label = english ? levels[index][0].toUpperCase() + levels[index].slice(1) : labels[levels[index]];
    for (const row of advanced.children) {
      row.setAttribute('aria-checked', String(row.innerText === model));
      if (row.innerText === model) row.setAttribute('data-model-selected', 'true');
      else delete row.attrs['data-model-selected'];
    }
    write(toggle, name + '\n' + label);
    write(status, english ? label + ', item ' + (index + 1) + ' of 6.' : label + '，第 ' + (index + 1) + ' 项，共 6 项。');
    thumb.setAttribute('aria-valuenow', String(index));
    write(trigger, trigger.getAttribute('aria-expanded') === 'true' ? '选择模型' : label);
  };
  const addRow = name => {
    const row = advanced.appendChild(el('div', { role: 'menuitemradio' }, [el('span', {}, [name])]));
    row.click = () => {
      clicks.push(name);
      if (row.closest('[inert], [hidden]') || row.getAttribute('aria-disabled') === 'true') return;
      if (name !== model) changes.push(name);
      model = name; open('simple'); render();
    };
    return row;
  };
  const auto = addRow(english ? 'Default' : '默认'), fixed = addRow(astra);
  toggle.click = () => open('advanced');
  const expand = opening => {
    menuEvents.push(opening ? 'open' : 'close');
    trigger.setAttribute('aria-expanded', String(opening));
    if (opening) { delete menu.attrs.hidden; open('simple'); product.setAttribute('aria-hidden', 'true'); }
    else { menu.attrs.hidden = ''; delete product.attrs['aria-hidden']; }
    render();
  };
  trigger.click = () => {
    if (trigger.getAttribute('aria-expanded') !== 'true') expand(true);
    else if (closeBy === 'click') expand(false);
  };
  menu.dispatchEvent = event => {
    if (event.type === 'keydown' && event.key === 'Escape' && event.bubbles && closeBy === 'escape') expand(false);
  };
  slider.focus = () => {};
  slider.dispatchEvent = event => {
    if (event.type !== 'keydown' || slider.closest('[hidden], [inert]')) return;
    index = Math.min(5, Math.max(0, index + (event.key === 'ArrowLeft' ? -1 : 1)));
    changes.push(index); render();
  };
  send.click = () => clicks.push('send');
  render();
  const pathname = threadId ? '/c/' + threadId : '/';
  // Advance the picker timeout without sleeping through each dismissal attempt.
  let now = 0;
  const sandbox = { document, Date: { now: () => now }, setTimeout: (done, ms) => { now += ms; queueMicrotask(done); },
    location: { pathname, href: 'https://chatgpt.com' + pathname },
    KeyboardEvent: class { constructor(type, options) { this.type = type; Object.assign(this, options); } } };
  vm.createContext(sandbox); vm.runInContext(source, sandbox);
  const run = async (settings, afterClose) => {
    const job = { mode: 'chat', threadId, ...settings };
    for (let i = 1; i <= 24; i++) {
      const result = await sandbox.chatgptPageStep('reasoning', { ...job, reasoningAttempts: i });
      if (result.applied) assert.equal(job.reasoningVerify, true);
      if (result.error || result.applied) return result;
      if (result.scanRight) job.reasoningScanRight = true;
      if (result.verify) {
        assert.equal(trigger.getAttribute('aria-expanded'), 'false');
        job.reasoningVerify = true;
        job.reasoningSelection = result.selection;
        afterClose?.();
      }
    }
    assert.fail('ChatGPT picker did not settle');
  };
  return { run, changes, clicks, menuEvents, trigger, auto, fixed, addRow,
    change: (name, position) => { model = name; index = position; render(); },
    send: (selection, settings = {}) => {
      write(editor, 'hello');
      return sandbox.chatgptPageStep('send', { mode: 'chat', threadId, reasoningEffort: 'instant',
        reasoningApplied: 'instant', reasoningVerify: true, reasoningSelection: selection, message: 'hello', ...settings });
    } };
}

for (const threadId of ['', thread]) test('Instant resets a pinned Astra chat and crosses Light before confirming: ' + (threadId || 'new'), async () => {
  const p = picker({ threadId });
  const result = await p.run({ reasoningEffort: 'instant' });
  assert.equal(result.applied, true, result.error);
  const { kind, model, label, effort } = result.selection;
  assert.deepEqual({ kind, model, label, effort }, { kind: 'chat-model', model: 'auto', label: '默认', effort: 'instant' });
  assert.deepEqual(p.changes, ['默认', 4, 3, 2, 1, 0]);
  assert.equal(p.trigger.innerText, '即时');
  assert.equal((await p.send(result.selection)).clicked, true);
});

test('ChatGPT rechecks the deadline in the same turn as the send click', async () => {
  const p = picker({ model: '默认', index: 0 });
  const result = await p.run({ reasoningEffort: 'instant' });
  assert.match((await p.send(result.selection, { deadlineAt: 0 })).error, /已过期/);
  assert.deepEqual(p.clicks, []);
});

test('English Default and Instant are read from the picker and the live composer', async () => {
  const p = picker({ english: true, index: 0 });
  const result = await p.run({ reasoningEffort: 'instant' });
  assert.equal(result.applied, true, result.error);
  assert.equal(result.selection.label, 'Default');
  assert.equal(p.trigger.innerText, 'Instant');
  assert.equal((await p.send(result.selection)).clicked, true);
});

test('Instant cannot use a locked default or a lowest Light position', async () => {
  const locked = picker();
  locked.auto.setAttribute('aria-disabled', 'true');
  assert.ok((await locked.run({ reasoningEffort: 'instant' })).error);
  assert.deepEqual(locked.clicks, []);
  const missing = picker({ noInstant: true, index: 0 });
  assert.ok((await missing.run({ reasoningEffort: 'instant' })).error);
});

test('Instant rechecks the composer immediately before clicking send', async () => {
  const p = picker({ model: '默认', index: 0 });
  const result = await p.run({ reasoningEffort: 'instant' });
  assert.equal(result.applied, true, result.error);
  assert.ok((await p.send({ ...result.selection, model: astra })).error);
  p.change(astra, 0);
  assert.ok((await p.send(result.selection)).error);
  assert.ok(!p.clicks.includes('send'));
});

for (const webModel of [undefined, astra]) test('High rechecks the live composer before clicking send with ' + (webModel || 'no model'), async () => {
  const p = picker({ model: astra, index: 2 });
  const settings = { webModel, reasoningEffort: 'high', reasoningApplied: 'high' };
  const result = await p.run(settings);
  assert.equal(result.applied, true, result.error);
  assert.ok((await p.send(result.selection, settings)).error);
  settings.sendCheck = result;
  p.change(astra, 0);
  assert.ok((await p.send(result.selection, settings)).error);
  assert.deepEqual(p.clicks, []);
  p.change(astra, 2);
  assert.equal((await p.send(result.selection, settings)).clicked, true);
});

test('A background picker ignoring trigger clicks must close via Escape on both reads before sending', async () => {
  const p = picker({ model: '默认', index: 0, closeBy: 'escape' });
  const result = await p.run({ reasoningEffort: 'instant' });
  assert.equal(result.applied, true, result.error);
  assert.deepEqual(p.menuEvents, ['open', 'close', 'open', 'close']);
  assert.equal((await p.send(result.selection)).clicked, true);
  assert.deepEqual(p.clicks, ['send']);
});

test('An unclosable picker cannot start verification, report success or permit a send', async () => {
  const p = picker({ model: '默认', index: 0, closeBy: 'never' });
  const result = await p.run({ reasoningEffort: 'instant' });
  assert.ok(result.error);
  assert.ok(!result.verify && !result.applied);
  assert.deepEqual(p.menuEvents, ['open']);
  assert.ok((await p.send({ kind: 'chat-model', model: 'auto', effort: 'instant' })).error);
  assert.deepEqual(p.clicks, []);
});

test('A lingering menu title is only valid next to Instant on a closed picker', async () => {
  const p = picker({ model: '默认', index: 0, closeBy: 'escape' });
  const { selection } = await p.run({ reasoningEffort: 'instant' });
  const label = text => { p.trigger.childNodes = []; p.trigger.appendChild(text); };
  label('选择模型\n即时');
  assert.ok((await p.send(selection)).error);
  p.trigger.setAttribute('data-state', 'closed');
  label('选择模型\n即时\n轻度');
  assert.ok((await p.send(selection)).error);
  label('选择模型\n即时');
  p.trigger.setAttribute('aria-expanded', 'true');
  assert.ok((await p.send(selection)).error);
  p.trigger.setAttribute('aria-expanded', 'false');
  assert.equal((await p.send(selection)).clicked, true);
  assert.deepEqual(p.clicks, ['send']);
});

for (const reasoningEffort of [undefined, 'light', 'max']) test('Chat selects an explicit model with effort ' + (reasoningEffort || 'unchanged'), async () => {
  const p = picker({ model: '默认', index: 1 });
  const result = await p.run({ webModel: astra, reasoningEffort });
  assert.equal(result.applied, true, result.error);
  assert.equal(result.selection.model, astra);
  assert.equal(result.level, reasoningEffort);
  assert.equal(p.trigger.innerText, labels[reasoningEffort || 'medium']);
  if (!reasoningEffort) assert.deepEqual(p.changes, [astra]);
});

test('The final model-only read rejects another radio even with identical closed effort text', async () => {
  const p = picker({ model: astra, index: 1 });
  const initial = await p.run({ webModel: astra });
  p.change('默认', 1);
  assert.equal(p.trigger.innerText, '中');
  const final = await p.run({ webModel: astra, reasoningVerify: true, reasoningSelection: initial.selection });
  assert.match(final.error, /模型.*发生变化/);
  assert.deepEqual(p.changes, []);
  assert.deepEqual(p.clicks, []);
});

test('Default model can reach High from Pro across repeated Medium labels', async () => {
  const p = picker();
  const result = await p.run({ webModel: 'auto', reasoningEffort: 'high' });
  assert.equal(result.applied, true, result.error);
  assert.equal(result.selection.model, 'auto');
  assert.equal(p.trigger.innerText, '高');
});

test('An unavailable named strength stops after a bounded scan and cannot send', async () => {
  const p = picker({ model: '默认', index: 4 });
  const result = await p.run({ reasoningEffort: 'max' });
  assert.match(result.error, /不支持推理程度 max/);
  assert.deepEqual(p.changes, [3, 2, 1, 0, 1, 2, 3, 4, 5]);
  assert.deepEqual(p.clicks, []);
});

test('A disabled, ambiguous or absent model is never clicked', async () => {
  for (const condition of ['disabled', 'ambiguous', 'absent']) {
    const p = picker({ model: '默认' });
    if (condition === 'disabled') p.fixed.setAttribute('aria-disabled', 'true');
    if (condition === 'ambiguous') p.addRow(astra).setAttribute('aria-checked', 'false');
    const result = await p.run({ webModel: condition === 'absent' ? 'Unknown' : astra });
    assert.ok(result.error, condition);
    assert.deepEqual(p.clicks, []);
  }
});

test('Model or effort drift after closing the menu fails without selecting again', async () => {
  for (const [model, index] of [['默认', 1], [astra, 2]]) {
    const p = picker({ index: 1 });
    const result = await p.run({ webModel: astra, reasoningEffort: 'medium' }, () => p.change(model, index));
    assert.ok(result.error);
    assert.deepEqual(p.changes, []);
  }
});

test('The same default radio and Medium label cannot hide a change from Sol to Astra', async () => {
  const p = picker({ model: '默认', index: 1 });
  const result = await p.run({ webModel: 'auto', reasoningEffort: 'medium' }, () => p.change('默认', 4));
  assert.ok(result.error);
  assert.deepEqual(p.changes, []);
});

test('a native skill request uses the same merged model menu as a plain message', async () => {
  const p = picker({ closeBy: 'escape' });
  const selected = await p.run({ mode: 'chat', skill: { name: 'fixture' }, reasoningEffort: 'instant' });
  assert.equal(selected.applied, true);
  assert.equal(selected.selection.effort, 'instant');
  assert.equal(selected.selection.model, 'auto');
});
