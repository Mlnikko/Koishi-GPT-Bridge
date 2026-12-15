'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const source = require('node:fs').readFileSync(require.resolve('../browser-extension/library/downloads.js'), 'utf8');

function signal() {
 const listeners = new Set();
 return {
  addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn),
  emit: value => listeners.forEach(fn => fn(value)), size: () => listeners.size,
 };
}

const item = (id, state = 'complete') => ({ id, state, exists: true, url: 'https://chatgpt.com/file#batch-' + id });
const tick = () => new Promise(setImmediate);

function fixture(search, autoAdvance = false) {
 const onChanged = signal(), onCreated = signal(), timers = new Set();
 let calls = 0, now = 0;
 const env = vm.createContext({
  URL, Date: { now: () => now },
  chrome: { downloads: { onChanged, onCreated, search: query => search(++calls, query, now) } },
  setTimeout(fn, delay) {
   timers.add(fn);
   if (autoAdvance) queueMicrotask(() => {
    if (timers.delete(fn)) { now += delay; fn(); }
   });
   return fn;
  },
  clearTimeout: fn => timers.delete(fn),
 });
 vm.runInContext(source, env);
 return {
  onChanged, onCreated, calls: () => calls, elapsed: () => now,
  run: progress => env.completedLibraryDownloads('batch', 2, progress),
  verify: (...args) => env.verifiedLibraryDownloads(...args),
  assertClean() { assert.equal(onChanged.size() + onCreated.size() + timers.size, 0); },
 };
}

test('missing download records without active transfers time out quickly and never count as saved', async () => {
 for (const records of [[], [item(0)]]) {
  const run = fixture(() => records, true);
  const progress = [];
  assert.equal(await run.run(value => progress.push({ ...value })), null);
  assert.equal(run.elapsed(), 10000);
  assert.ok(run.calls() <= 15);
  assert.deepEqual(progress, [{ saved:records.length, active:0, missing:2-records.length }]);
  run.assertClean();
 }
});

test('slow downloads keep their time budget and late records can still complete the batch', async () => {
 const run = fixture((_i, _query, ms) => {
  if (ms < 135000) return [{ ...item(0,'in_progress'), bytesReceived:ms }];
  return ms < 144000 ? [item(0)] : [item(1),item(0)];
 }, true);
 const progress = [];
 assert.deepEqual(Array.from(await run.run(value => progress.push({ ...value }))), [0,1]);
 assert.equal(run.elapsed(), 144000);
 assert.deepEqual(progress, [{ saved:0, active:1, missing:1 }, { saved:1, active:0, missing:1 }]);
 run.assertClean();
});

test('a stalled transfer is not mistaken for a missing record', async () => {
 const run = fixture(() => [item(0,'in_progress')], true);
 assert.equal(await run.run(), null);
 assert.equal(run.elapsed(), 120000);
 run.assertClean();
});

test('fast download events wake verification before polling, but only a complete search result succeeds', async () => {
 const run = fixture(i => [[], [item(1),item(0,'in_progress')], [item(1),item(0)]][i - 1]);
 const result = run.run();
 await tick();
 run.onCreated.emit({url:'https://example.org/other'});
 await tick();
 assert.equal(run.calls(), 1);
 run.onCreated.emit(item(0));
 await tick();
 assert.equal(run.calls(), 2);
 run.onChanged.emit({id:99,state:{current:'complete'}});
 await tick();
 assert.equal(run.calls(), 2);
 run.onChanged.emit({id:0,state:{current:'complete'}});
 run.onChanged.emit({id:0,exists:{current:true}});
 assert.deepEqual(Array.from(await result), [0,1]);
 assert.equal(run.calls(), 3);
 run.assertClean();
});

const files = [{ id:'libfile_one', name:'same.png' }, { id:'libfile_two', name:'same.png' }];

test('recovery checks every persisted download ID, including legacy batches without markers', async () => {
 const ids = [19, 3], requests = [];
 const run = fixture((_n, query) => {
  requests.push({ ...query });
  return [{ ...item(ids.indexOf(query.id)), id:query.id }];
 });
 const batch = { files, downloadIds:ids };
 assert.deepEqual(Array.from(await run.verify(batch)), ids);
 assert.deepEqual(requests, [{ id:19 }, { id:3 }]);
 assert.deepEqual(Array.from(await run.verify({ ...batch, marker:'batch' })), ids);
 assert.equal(await run.verify({ ...batch, marker:'other' }), null);
 assert.equal(await run.verify({ files, marker:'batch', downloadIds:[3,19] }), null);
 run.assertClean();
});

test('missing or invalid download evidence cannot authorize recovery by name', async () => {
 const run = fixture(() => [item(0), item(1)]);
 for (const batch of [{ files }, { files:[], marker:'batch' }, { files, marker:'batch.*' },
  ...[[], [0], [0,0], [0,-1], [0,'1'], [0,1,2]].map(downloadIds => ({ files, downloadIds, marker:'batch' }))]) {
  assert.equal(await run.verify(batch), null);
 }
 assert.equal(run.calls(), 0);
 run.assertClean();
});

test('recovery rejects missing, ambiguous, stale and incomplete ID lookups without falling back', async () => {
 for (const result of [[], [item(0)], [item(1),item(1)], [item(1,'in_progress')], [item(1,'interrupted')],
  [{ ...item(1), exists:false }], [{ ...item(1), error:'FILE_FAILED' }], [{ ...item(1), url:'bad url' }], null]) {
  const run = fixture((_n, query) => {
   if (query.id === 0) return [item(0)];
   if (result === null) throw Error('permission revoked');
   return result;
  });
  assert.equal(await run.verify({ files, marker:'batch', downloadIds:[0,1] }), null);
  assert.equal(run.calls(), 2);
  run.assertClean();
 }
});

test('a marker alone recovers exactly one complete snapshot in file order without polling', async () => {
 for (const result of [[item(1),item(0)], [], [item(0)], [item(1,'in_progress'),item(0)],
  [item(0),item(0)], [item(0),{ ...item(1), id:0 }], [item(0),{ ...item(1), url:'https://chatgpt.com/file#batch-01' }]]) {
  let query;
  const run = fixture((_n, q) => { query = { ...q }; return result; });
  const ids = await run.verify({ files, marker:'batch' });
  if (result[0]?.id === 1 && result[0].state === 'complete') assert.deepEqual(Array.from(ids), [0,1]);
  else assert.equal(ids, null);
  assert.deepEqual(query, { urlRegex:'#batch-[0-9]+$', limit:0 });
  assert.equal(run.calls(), 1);
  run.assertClean();
 }
});

test('recovery bounds concurrent ID queries and preserves the original order across groups', async () => {
 let active = 0, peak = 0;
 const run = fixture(async (_n, { id }) => {
  peak = Math.max(peak, ++active);
  await tick();
  active--;
  return [item(id)];
 });
 const ids = Array.from({ length:25 }, (_, i) => i);
 assert.deepEqual(Array.from(await run.verify({ files:ids.map(id => ({ id })), marker:'batch', downloadIds:ids })), ids);
 assert.ok(peak > 1 && peak <= 8);
 run.assertClean();
});

test('recovery flags an active transfer even if another file has gone missing', async () => {
 for (const evidence of [{ marker:'batch' }, { downloadIds:[0,1] }, { marker:'batch', downloadIds:[0,1] }]) {
  const run = fixture((_n, query) => query.id === 0 ? [] : [item(1,'in_progress')]);
  const events = [];
  const result = await run.verify({ files, ...evidence }, () => events.push('active'), () => events.push('unknown'));
  assert.equal(result, null);
  assert.deepEqual(events, ['active']);
  run.assertClean();
 }
});

test('unrelated transfers do not count as active downloads for this batch', async () => {
 for (const downloadIds of [undefined, [0,1]]) {
  const run = fixture(() => [{ ...item(1,'in_progress'), url:'https://chatgpt.com/file#other-1' }]);
  const events = [];
  const result = await run.verify({ files, marker:'batch', downloadIds }, () => events.push('active'), () => events.push('unknown'));
  assert.equal(result, null);
  assert.deepEqual(events, []);
  run.assertClean();
 }
});

test('a failed history search reports unknown rather than missing or active downloads', async () => {
 for (const evidence of [{ marker:'batch' }, { downloadIds:[0,1] }]) {
  const run = fixture(async () => { throw Error('permission revoked'); });
  const events = [];
  const result = await run.verify({ files, ...evidence }, () => events.push('active'), () => events.push('unknown'));
  assert.equal(result, null);
  assert.deepEqual(events, ['unknown']);
  run.assertClean();
 }
});

test('events during a search are remembered, and failed or ambiguous downloads never authorize cleanup', async () => {
 for (const bad of [item(0,'interrupted'), {...item(0),exists:false}, {...item(0),id:1}]) {
  const run = fixture(async i => {
   if (i === 1) {
    run.onChanged.emit({id:0,state:{current:'complete'}});
    return [item(0,'in_progress'),item(1)];
   }
   return [bad,item(1)];
  });
  assert.equal(await run.run(), null);
  assert.equal(run.calls(), 2);
  run.assertClean();
 }
});

test('download verification removes listeners and timers when search rejects', async () => {
 const run = fixture(async i => {
  if (i === 1) return [item(0,'in_progress')];
  throw Error('permission revoked');
 });
 const result = run.run();
 await tick();
 run.onChanged.emit({id:0,error:{current:'USER_CANCELED'}});
 await assert.rejects(result,/permission revoked/);
 run.assertClean();
});

test('a duplicate created during a successful search invalidates the older snapshot', async () => {
 const duplicate = {...item(0),id:2};
 const run = fixture(async i => {
  if (i === 1) {
   run.onCreated.emit(duplicate);
   return [item(0),item(1)];
  }
  return [item(0),item(1),duplicate];
 });
 assert.equal(await run.run(), null);
 assert.equal(run.calls(), 2);
 run.assertClean();
});

test('empty downloads, archives and error pages cannot confirm an image',async()=>{
 for(const invalid of [{fileSize:0},{bytesReceived:0},{mime:'text/html; charset=utf-8'},{mime:'application/json'},{mime:'application/zip'}]){
  const run=fixture(()=>[item(0),{...item(1),...invalid}]);
  assert.equal(await run.run(),null);
  assert.equal(await run.verify({files,marker:'batch'}),null);
  run.assertClean();
 }
});

test('late existence or erased events veto a stale search snapshot before trash',async()=>{
 for(const mode of ['exists','erased','permission','unchanged']){
  const onChanged=signal(),onErased=signal(),onRemoved=signal();
  const env=vm.createContext({URL,chrome:{permissions:{onRemoved,contains:async()=>true},
   downloads:{onChanged,onErased,search:async()=>[item(0),item(1)]}}});
  vm.runInContext(source,env);
  const checked=await env.withTrashVerification(new Map([[{files,marker:'batch'},[0,1]]]),async verify=>{
   assert.equal(await verify(),true);
   if(mode==='exists')onChanged.emit({id:1,exists:{current:false}});
   if(mode==='erased')onErased.emit(0);
   if(mode==='permission')onRemoved.emit({permissions:['downloads']});
   onChanged.emit({id:2,exists:{current:false}});
   return verify();
  });
  assert.equal(checked,mode==='unchanged');
  assert.equal(onChanged.size()+onErased.size()+onRemoved.size(),0);
 }
});
