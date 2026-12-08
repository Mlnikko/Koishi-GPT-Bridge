'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { createWikiRoster, parseRoster, wikiSources } = require('../wiki-rosters.cjs');

const rows = (count, prefix = '角色') => Array.from({ length: count }, (_, i) =>
  `<div data-zh="${prefix}${i}" data-profession="辅助" data-rarity="5"></div>`).join('\n');

test('parsers accept complete rosters with variants and reject incomplete output', () => {
  const pages = {
    '东方 Project': index => `<a href="/词条${index}" title="角色${index}" class="chara-cnname">角色${index}</a>`,
    明日方舟: index => `<div data-zh="干员${index}" data-profession="术师" data-rarity="4">`,
    碧蓝航线: index => `<span class="jntj-4"><a href="/blhx/example" title="舰船">舰船${index}.改<br />别名</a></span>`,
    碧蓝档案: index => `<span class="roster-name-text">学生${index}(礼服)</span>`,
    原神: index => `<tr data-param1="5星"><td><a href="/ys/example" title="人物${index}/冰">`,
    绝区零: index => `<div class="role-box divsort"><a href="/zzz/example" title="角色${index}&amp;搭档">`,
  };
  for (const [work, source] of wikiSources) {
    const html = Array.from({ length: source.minimum }, (_, i) => pages[work](i)).join('\n');
    const names = parseRoster(work, html);
    assert.equal(names.length, source.minimum);
    assert.throws(() => parseRoster(work, pages[work](0)), /不完整/);
    if (work === '碧蓝航线') assert.equal(names[0], '舰船0.改');
    if (work === '绝区零') assert.equal(names[0], '角色0&搭档');
    if (work === '东方 Project') assert.deepEqual(parseRoster(work, html + pages[work](0)), names);
    if (work === '碧蓝档案') assert.throws(() => parseRoster(work, '200<!-- --> / <!-- -->201' + html), /不完整/);
  }
});

test('shares cold loads, persists a roster, and keeps it during a failed refresh', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-coser-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const warnings = [];
  const logger = { warn: message => warnings.push(message) };
  let calls = 0, time = 1000;
  const load = createWikiRoster(root, logger, {
    now: () => time,
    request: async () => { calls++; return new Response(rows(350)); },
  });
  const [first, second] = await Promise.all([load('明日方舟'), load('明日方舟')]);
  assert.deepEqual(first, second);
  assert.equal(calls, 1);

  const reloaded = createWikiRoster(root, logger, {
    now: () => time,
    request: async () => { calls++; return new Response(null, { status: 429 }); },
  });
  assert.deepEqual(await reloaded('明日方舟'), first);
  assert.equal(calls, 1);
  time += 86400000;
  assert.deepEqual(await reloaded('明日方舟'), first);
  await new Promise(setImmediate);
  assert.equal(calls, 2);
  assert.deepEqual(await reloaded('明日方舟'), first);
  assert.equal(calls, 2);
  assert.equal(warnings.length, 1);
});

test('rejects oversized wiki HTML responses and cancels response streams cleanly', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wiki-coser-limit-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  let cancelledOversize = false, cancelledHttp = false, pulledChunks = 0;
  const warnings = [];
  const logger = { warn: msg => warnings.push(msg) };
  const oversized = createWikiRoster(root, logger, {
    request: async () => new Response(new ReadableStream({
      pull(controller) {
        if (++pulledChunks > 14) controller.close();
        else controller.enqueue(new Uint8Array(1024 * 1024));
      },
      cancel() { cancelledOversize = true; },
    })),
  });
  await assert.rejects(oversized('明日方舟'), /暂时不可用/);
  assert.equal(cancelledOversize, true);
  assert.ok(pulledChunks <= 12, `expected early abort, pulled ${pulledChunks} MiB chunks`);

  const nonOk = createWikiRoster(root, logger, {
    request: async () => ({
      ok: false, status: 502,
      body: { cancel: async () => { cancelledHttp = true; } },
    }),
  });
  await assert.rejects(nonOk('明日方舟'), /暂时不可用/);
  assert.equal(cancelledHttp, true);
  assert.equal(warnings.length, 2);
});
