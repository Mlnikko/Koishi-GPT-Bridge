'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { DailyPear, PEAR_ODDS } = require('../daily-pear.cjs');

function directory(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-pear-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}
const enqueue = { findJob: () => undefined, submit: () => '0123456789ab' };
const unexpected = () => { throw Error('unexpected submission or roll'); };

test('every rarity occupies exactly its advertised share of the 100 tickets', t => {
  const root = directory(t);
  const counts = new Map();
  for (let ticket = 0; ticket < 100; ticket++) {
    const store = new DailyPear(root, { roll: maximum => maximum === 100 ? ticket : 0 });
    const { card } = store.draw('user-' + ticket, enqueue);
    assert.ok(card.prompt.includes(card.name) && card.prompt.includes('东北冻梨'));
    counts.set(card.rarity, (counts.get(card.rarity) || 0) + 1);
  }
  assert.deepEqual([...counts], [['普通', 60], ['稀有', 28], ['史诗', 10], ['传说', 2]]);
  assert.equal(PEAR_ODDS, [...counts].map(([tier, count]) => tier + ' ' + count + '%').join(' · '));
});

test('the quota resets at Beijing midnight; rejections, restarts and overlapping callers preserve the card', t => {
  const root = directory(t);
  let time = Date.parse('2026-11-23T15:59:59Z');
  const options = { now: () => time, roll: maximum => maximum - 1 };
  const store = new DailyPear(root, options);
  let original, originalKey;
  assert.throws(() => store.draw('qq/a', { ...enqueue, submit(card, key) {
    original = card; originalKey = key; throw Error('队列已满');
  } }), /队列已满/);
  assert.equal(original.day, '2026-11-23');
  assert.equal(original.probability, 2);
  assert.match(originalKey, /^daily-pear:2026-11-23:[a-f0-9]{64}$/);

  const reopened = new DailyPear(root, { ...options, roll: unexpected });
  const accepted = reopened.draw('qq/a', { ...enqueue, submit(card, key) {
    assert.throws(() => store.draw('qq/a', { findJob: unexpected, submit: unexpected }), /正在抽取/);
    assert.deepEqual(card, original);
    assert.equal(key, originalKey);
    return '0123456789ab';
  } });
  assert.equal(accepted.duplicate, false);
  assert.deepEqual(store.draw('qq/a', { findJob: unexpected, submit: unexpected }), { ...accepted, duplicate: true });
  time += 1000;
  const tomorrow = store.draw('qq/a', enqueue);
  assert.equal(tomorrow.card.day, '2026-11-24');
  assert.equal(tomorrow.duplicate, false);
});

test('a process dying between queue commit and receipt does not create a second generation', t => {
  const root = directory(t);
  const now = Date.parse('2026-11-23T04:00:00Z');
  const file = path.join(root, 'queue.json');
  const script = `
    const fs = require('node:fs');
    const { DailyPear } = require(process.argv[1]);
    const [root, file, now] = process.argv.slice(2);
    new DailyPear(root, { now: () => Number(now) }).draw('player', {
      findJob: () => undefined,
      submit(card, key) {
        fs.writeFileSync(file, JSON.stringify({ key, card, jobId: 'fedcba987654' }));
        process.exit(27);
      }
    });`;
  const child = spawnSync(process.execPath, ['-e', script, require.resolve('../daily-pear.cjs'), root, file, String(now)]);
  assert.equal(child.status, 27, String(child.stderr));
  const queued = JSON.parse(fs.readFileSync(file, 'utf8'));
  const store = new DailyPear(root, { now: () => now, roll: unexpected });
  const recovered = store.draw('player', { findJob: key => key === queued.key && queued.jobId, submit: unexpected });
  assert.deepEqual(recovered, { card: queued.card, jobId: queued.jobId, duplicate: true });
  assert.deepEqual(store.draw('player', { findJob: unexpected, submit: unexpected }), recovered);
});

test('a retry recovers the queued replacement after a lost receipt write and keeps the original card', t => {
  const root = directory(t);
  const store = new DailyPear(root);
  const original = store.draw('player', enqueue);
  const reopened = new DailyPear(root, { roll: unexpected });
  const jobs = new Map();
  const queue = {
    requestId: 'click-2',
    findJob: key => jobs.get(key),
    canRetry: id => id === original.jobId,
    submit(card, key) {
      assert.deepEqual(card, original.card);
      assert.ok(key.endsWith(':retry:' + original.jobId));
      jobs.set(key, 'replacement');
      throw Error('interrupted before receipt write');
    },
  };
  assert.throws(() => reopened.draw('player', queue), /before receipt write/);
  const recovered = reopened.draw('player', { ...queue, requestId: 'click-3', submit: unexpected });
  assert.deepEqual(recovered, { card: original.card, jobId: 'replacement', duplicate: true });
  assert.deepEqual(reopened.draw('player', { ...queue, findJob: unexpected, submit: unexpected }), recovered);
});
