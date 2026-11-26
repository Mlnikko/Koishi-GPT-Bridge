'use strict';
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { drawCoser } = require('../coser.cjs');

async function draw(works, choices, loadRoster) {
  const limits = [];
  let submitted;
  const bridge = {
    findImageJob: () => undefined,
    submitImage(_session, request) { submitted = request; return 'job'; },
  };
  await drawCoser(bridge, { messageId: 'message', channelId: 'group', userId: 'person' }, works, limit => {
    const choice = choices[limits.length];
    limits.push(limit);
    assert.ok(Number.isInteger(choice) && choice >= 0 && choice < limit);
    return choice;
  }, loadRoster);
  return { ...submitted, limits };
}

test('chooses works uniformly before picking a role from that work', async () => {
  const works = [{ work: '《航海王》' }, { work: '星际牛仔' }];
  const first = await draw(works, [0, 1, 0]);
  assert.deepEqual(first.limits, [2, 2, 3]);
  assert.equal(first.caption, '妮可·罗宾 · 《ONE PIECE 航海王》');
  const second = await draw(works, [1, 0, 0]);
  assert.deepEqual(second.limits, [2, 1, 3]);
  assert.equal(second.caption, '菲·瓦伦坦 · 《星际牛仔》');
  assert.equal((await draw([], [0, 0, 0])).limits[0], 9);
});

test('uses specified characters, supports custom works and merges repeated rows of the same work', async () => {
  const works = [
    { work: '海贼王', characters: ' 妮可·罗宾 ，妮可·罗宾' },
    { work: 'ONE PIECE', characters: '妮可·罗宾' },
    { work: '测试作品', characters: '甲、乙' },
  ];
  const known = await draw(works, [0, 0, 0]);
  assert.deepEqual(known.limits, [2, 1, 3]);
  assert.match(known.prompt, /妮可·罗宾.*\n.*古文字拓片/);
  const custom = await draw(works, [1, 1, 0]);
  assert.equal(custom.caption, '乙 · 《测试作品》');
  assert.match(custom.prompt, /扮演《测试作品》中的「乙」/);
  await assert.rejects(draw([{ work: '测试作品' }], []), /为《测试作品》填写角色/);
});

test('loads only the drawn Wiki roster and honors a manual override', async () => {
  const works = [{ work: '原神' }, { work: '蔚蓝档案' }];
  const selected = await draw(works, [1, 1, 0], work => {
    assert.equal(work, '碧蓝档案');
    return ['甲', '乙'];
  });
  assert.deepEqual(selected.limits, [2, 2, 3]);
  assert.equal(selected.caption, '乙 · 《碧蓝档案》');
  assert.match(selected.prompt, /成年女性 Coser.*原创/s);
  const manual = await draw([{ work: '原神', characters: '甲' }], [0, 0, 0], () => assert.fail('manual override queried Wiki'));
  assert.equal(manual.caption, '甲 · 《原神》');
});

test('Touhou uses the Wiki roster for an existing unspaced work name', async () => {
  const selected = await draw([{ work: '东方Project' }], [0, 1, 0], work => {
    assert.equal(work, '东方 Project');
    return ['茨木华扇', '博丽灵梦'];
  });
  assert.equal(selected.caption, '博丽灵梦 · 《东方 Project》');
  const manual = await draw([{ work: '東方Project', characters: '绵月丰姬' }], [0, 0, 0], () => assert.fail('manual override queried Wiki'));
  assert.equal(manual.caption, '绵月丰姬 · 《东方 Project》');
});

test('redelivery while a Wiki request is pending submits one job', async () => {
  let submitted = 0, finish;
  const waiting = new Promise(resolve => { finish = resolve; });
  const bridge = {
    findImageJob: () => submitted ? 'test-job' : undefined,
    submitImage() { submitted++; return 'test-job'; },
  };
  const session = { messageId: 'message', userId: 'person', channelId: 'group' };
  const invoke = () => drawCoser(bridge, session, [{ work: '原神' }], () => 0, () => waiting);
  const first = invoke(), second = invoke();
  finish(['甲']);
  assert.match(await first, /test-job/);
  assert.equal(await second, undefined);
  assert.equal(submitted, 1);
});
