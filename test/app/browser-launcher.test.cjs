'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { BrowserLauncher } = require('../../src/app/browser-launcher.cjs');
const { setTimeout: sleep } = require('node:timers/promises');

function fixture(t, options = {}, timings = {}) {
  const state = { online: false, lastSeen: 0 }, launches = [];
  const launcher = new BrowserLauncher({ enabled: true, timeoutMs: 1000, health: () => state,
    launch: async () => { launches.push('launch'); state.online = true; state.lastSeen++; }, ...options },
  { probeMs: 0, pollMs: 2, ...timings });
  t.after(() => launcher.close());
  return { launcher, state, launches };
}

test('disabled automatic startup never inspects the browser or opens a process', async t => {
  const { launcher } = fixture(t, { enabled: false, health: () => assert.fail(), launch: () => assert.fail() });
  await launcher.ensureConnected();
});

test('startup keeps an already connected browser untouched', async t => {
  const { launcher, state, launches } = fixture(t);
  Object.assign(state, { online: true, lastSeen: 1 });
  await launcher.ensureConnected({ fresh: false });
  assert.equal(launches.length, 0);
});

test('offline startup waits for the extension after launching', async t => {
  let connected = false, launches = 0;
  const { launcher } = fixture(t, {
    health: () => ({ online: connected, lastSeen: connected ? 1 : 0 }),
    launch: async () => { launches++; setTimeout(() => { connected = true; }, 15); },
  });
  await launcher.ensureConnected({ fresh: false });
  assert.equal(connected, true);
  assert.equal(launches, 1);
});

test('a fresh heartbeat during the probe avoids launching the browser', async t => {
  const { launcher, state, launches } = fixture(t, {}, { probeMs: 40 });
  Object.assign(state, { online: true, lastSeen: 1 });
  const waiting = launcher.ensureConnected();
  state.lastSeen++;
  await waiting;
  assert.equal(launches.length, 0);
});

test('a stale online heartbeat after browser exit cannot bypass automatic startup', async t => {
  const { launcher, state, launches } = fixture(t, {}, { probeMs: 8 });
  Object.assign(state, { online: true, lastSeen: 1 });
  await launcher.ensureConnected();
  assert.equal(launches.length, 1);
  assert.equal(state.lastSeen, 2);
});

test('startup and simultaneous task requests share one browser launch', async t => {
  let connected = false, launches = 0;
  const { launcher } = fixture(t, {
    health: () => ({ online: connected, lastSeen: connected ? 1 : 0 }),
    launch: async () => { launches++; await sleep(15); connected = true; },
  });
  await Promise.all([launcher.ensureConnected({ fresh: false }), launcher.ensureConnected(), launcher.ensureConnected()]);
  assert.equal(launches, 1);
});

test('cancellation during the probe never opens the browser later', async t => {
  const { launcher, launches } = fixture(t, {}, { probeMs: 40 });
  const controller = new AbortController(), reason = Error('cancelled by user');
  const waiting = launcher.ensureConnected({ signal: controller.signal });
  controller.abort(reason);
  await assert.rejects(waiting, error => error === reason);
  assert.equal(launches.length, 0);
});

test('cancellation from the progress callback cannot start an orphan browser attempt', async t => {
  const { launcher, launches } = fixture(t);
  const controller = new AbortController(), reason = Error('cancelled');
  await assert.rejects(launcher.ensureConnected({ signal: controller.signal,
    onProgress: () => controller.abort(reason) }), error => error === reason);
  assert.equal(launches.length, 0);
});

test('cancelling one waiter does not cancel another task sharing the same launch', async t => {
  let connected = false;
  const { launcher } = fixture(t, { health: () => ({ online: connected, lastSeen: connected ? 1 : 0 }),
    launch: async () => { await sleep(15); connected = true; } });
  const controller = new AbortController(), reason = Error('cancelled');
  const first = launcher.ensureConnected({ signal: controller.signal });
  const second = launcher.ensureConnected();
  controller.abort(reason);
  await assert.rejects(first, error => error === reason);
  await second;
});

test('connection failure has a deadline and repeated requests do not keep opening windows', async t => {
  let launches = 0;
  const { launcher } = fixture(t, { timeoutMs: 25, launch: async () => { launches++; } });
  await assert.rejects(launcher.ensureConnected(), error => error.code === 'browser_connect_timeout');
  // The service may outlive the caller's shorter deadline by a few milliseconds.
  await sleep(10);
  await assert.rejects(launcher.ensureConnected(), error => error.code === 'browser_connect_timeout');
  assert.equal(launches, 1);
});

test('the caller deadline bounds startup without releasing a cancelled task to submit later', async t => {
  let connected = false;
  const { launcher } = fixture(t, { health: () => ({ online: connected, lastSeen: connected ? 1 : 0 }),
    launch: async () => { await sleep(25); connected = true; } });
  await assert.rejects(launcher.ensureConnected({ timeoutMs: 5 }), error => error.code === 'browser_connect_timeout');
  await launcher.ensureConnected();
});

test('plugin disposal stops all waiters and never terminates the browser process', async t => {
  let launches = 0;
  const { launcher } = fixture(t, { launch: async () => { launches++; } });
  const waiting = launcher.ensureConnected();
  await sleep(5);
  launcher.close();
  await assert.rejects(waiting, error => error.code === 'interrupted');
  await assert.rejects(launcher.ensureConnected(), error => error.code === 'interrupted');
  assert.equal(launches, 1);
});

test('an extension that reconnects during the failure cooldown can serve requests immediately', async t => {
  const { launcher, state } = fixture(t, { launch: async () => { throw Error('missing browser'); } }, { probeMs: 15 });
  await assert.rejects(launcher.ensureConnected(), /missing browser/);
  const retry = launcher.ensureConnected();
  Object.assign(state, { online: true, lastSeen: 1 });
  await retry;
});

test('a fresh connection clears the previous failure before a subsequent disconnect', async t => {
  let attempts = 0;
  const { launcher, state } = fixture(t, { launch: async () => {
    if (++attempts === 1) throw Error('temporarily offline');
    state.online = true; state.lastSeen++;
  } }, { probeMs: 12 });
  await assert.rejects(launcher.ensureConnected(), /temporarily offline/);
  const recovery = launcher.ensureConnected();
  Object.assign(state, { online: true, lastSeen: 1 });
  await recovery;
  state.online = false;
  await launcher.ensureConnected();
  assert.equal(attempts, 2);
});

const targets = [{ browserType: 'chrome', browserProfileDirectory: 'Profile 2', browserExecutablePath: '/chrome' },
  { browserType: 'edge', browserProfileDirectory: 'Default', browserExecutablePath: '/edge' }];

test('an unavailable preferred browser falls through to the independently configured fallback', async t => {
  const selected = [], launched = [];
  const { launcher, state } = fixture(t, { targets, selectBrowser: type => selected.push(type),
    launch: async target => {
      launched.push(target);
      if (target.browserType === 'chrome') throw Object.assign(Error('Chrome not installed'), { code: 'browser_launch' });
      state.online = true; state.lastSeen++;
    } });
  await launcher.ensureConnected();
  assert.deepEqual(selected, ['chrome', 'edge']);
  assert.deepEqual(launched, targets);
});

test('a preferred browser that opens without connecting its extension times out and tries the fallback', async t => {
  const launched = [], progress = [];
  const { launcher, state } = fixture(t, { targets, timeoutMs: 25, launch: async target => {
    launched.push(target.browserType);
    if (target.browserType === 'edge') { state.online = true; state.lastSeen++; }
  } });
  await launcher.ensureConnected({ onProgress: value => progress.push(value) });
  assert.deepEqual(launched, ['chrome', 'edge']);
  assert.ok(progress.some(value => /首选浏览器不可用.*Edge/.test(value)));
});

test('one progress update is emitted per candidate during a shared launch', async t => {
  const first = [], second = [];
  const { launcher, state } = fixture(t, { targets, launch: async target => {
    await sleep(5);
    if (target.browserType === 'chrome') throw Error('missing');
    state.online = true; state.lastSeen++;
  } });
  await Promise.all([launcher.ensureConnected({ onProgress: msg => first.push(msg) }),
    launcher.ensureConnected({ onProgress: msg => second.push(msg) })]);
  for (const events of [first, second]) {
    assert.equal(events.length, 2);
    assert.match(events[0], /Chrome/); assert.match(events[1], /Edge/);
  }
});

test('a connected preferred browser ends the sequence without starting another browser', async t => {
  const launched = [];
  const { launcher, state } = fixture(t, { targets, launch: async target => {
    launched.push(target.browserType); state.online = true; state.lastSeen++;
  } });
  await launcher.ensureConnected();
  assert.deepEqual(launched, ['chrome']);
});

test('failure reasons include both candidates and the cooldown does not relaunch either', async t => {
  const launched = [];
  const { launcher } = fixture(t, { targets, launch: async target => {
    launched.push(target.browserType);
    throw Object.assign(Error(target.browserType + ' missing'), { code: 'browser_launch' });
  } });
  await assert.rejects(launcher.ensureConnected(), error => error.code === 'browser_launch'
    && /Chrome.*chrome missing.*Edge.*edge missing/.test(error.message));
  await assert.rejects(launcher.ensureConnected(), /浏览器均不可用/);
  assert.deepEqual(launched, ['chrome', 'edge']);
});

test('when the last waiter cancels a pending native launch, no fallback opens afterwards', async t => {
  const launched = [];
  let finish;
  const { launcher } = fixture(t, { targets, launch: async target => {
    launched.push(target.browserType); await new Promise(resolve => { finish = resolve; });
  } });
  const controller = new AbortController(), reason = Error('user cancelled');
  const pending = launcher.ensureConnected({ signal: controller.signal });
  while (!finish) await sleep(1);
  controller.abort(reason);
  await assert.rejects(pending, error => error === reason);
  finish(); await sleep(5);
  assert.deepEqual(launched, ['chrome']);
});

test('cancelling one waiter retains the fallback for the remaining waiter', async t => {
  const launched = [];
  let started;
  const starting = new Promise(resolve => { started = resolve; });
  const { launcher, state } = fixture(t, { targets, timeoutMs: 30, launch: async target => {
    launched.push(target.browserType);
    if (target.browserType === 'chrome') started();
    else { state.online = true; state.lastSeen++; }
  } });
  const controller = new AbortController();
  const first = launcher.ensureConnected({ signal: controller.signal });
  const second = launcher.ensureConnected();
  await starting; controller.abort();
  await assert.rejects(first, { name: 'AbortError' });
  await second;
  assert.deepEqual(launched, ['chrome', 'edge']);
});

test('a short task budget reserves time for the fallback and never waits a full per-browser timeout', async t => {
  const launched = [];
  const { launcher, state } = fixture(t, { targets, timeoutMs: 1000, launch: async target => {
    launched.push(target.browserType);
    if (target.browserType === 'edge') { state.online = true; state.lastSeen++; }
  } });
  await launcher.ensureConnected({ timeoutMs: 200 });
  assert.deepEqual(launched, ['chrome', 'edge']);
});

test('cancellation at the fallback progress notification prevents its native launch', async t => {
  const launched = [], controller = new AbortController();
  const { launcher } = fixture(t, { targets, launch: async target => {
    launched.push(target.browserType); throw Error('not installed');
  } });
  await assert.rejects(launcher.ensureConnected({ signal: controller.signal,
    onProgress: value => { if (/尝试 Edge/.test(value)) controller.abort(); } }), { name: 'AbortError' });
  assert.deepEqual(launched, ['chrome']);
});
