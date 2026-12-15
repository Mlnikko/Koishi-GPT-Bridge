const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Conversations } = require('../../src/core/conversations.cjs');

test('skills are owned per conversation, inherited explicitly and published only after persistence succeeds', () => {
  const c = new Conversations(path.join(temp(), 'sessions.json'));
  const s = c.ensure('alice', 'qq:a');
  c.setSkill(s.id, 'alice', 'qq:a', 'summarize-text');
  assert.equal(c.ensure('bob', 'qq:a').contexts.chat.skill, undefined);
  assert.equal(c.ensure('alice', 'qq:b').contexts.chat.skill, undefined);
  assert.throws(() => c.setSkill(s.id, 'bob', 'qq:a', 'other'), /未找到/);
  assert.throws(() => c.setSkill(s.id, 'alice', 'qq:b', 'other'), /未找到/);
  assert.equal(new Conversations(c.file).get(s.id, 'alice', 'qq:a').contexts.chat.skill, 'summarize-text');
  const next = c.create('alice', 'qq:a', 'new', { skill: s.contexts.chat.skill });
  assert.equal(next.contexts.chat.skill, 'summarize-text');
  const save = c.save.bind(c); c.save = () => { throw Error('disk full'); };
  assert.throws(() => c.setSkill(s.id, 'alice', 'qq:a', undefined), /disk full/);
  assert.equal(s.contexts.chat.skill, 'summarize-text'); c.save = save;
  c.setSkill(s.id, 'alice', 'qq:a', undefined);
  assert.equal(s.contexts.chat.skill, undefined); assert.equal(next.contexts.chat.skill, 'summarize-text');
});
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'drawing-conversations-'));
const THREAD = '11111111-2222-3333-4444-555555555555';
test('short IDs retry collisions with open and closed topics across all scopes', t => {
  const root = temp(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const c = new Conversations(path.join(root, 'sessions.json'));
  const available = 'cafebabe', candidates = ['00000001', '00000002', '00000001', '00000002', available];
  t.mock.method(require('node:crypto'), 'randomUUID', () => {
    assert.ok(candidates.length);
    return candidates.shift() + '-1234-4abc-8abc-123456789abc';
  });
  const closed = c.create('alice', 'qq:a', 'closed'), open = c.create('bob', 'qq:b', 'open');
  c.close(closed.id, closed.owner, closed.chat);
  const fresh = c.create('alice', 'qq:a', 'new');
  assert.equal(fresh.id, available);
  assert.equal(c.rename(fresh.id, fresh.owner, fresh.chat, 'changed'), fresh);
  assert.equal(open.name, 'open');
  const restored = new Conversations(c.file);
  assert.deepEqual(restored.data.items.map(item => item.name), ['closed', 'open', 'changed']);
});

test('new topics preserve existing conversations and require explicit closure at the session limit', () => {
  const c = new Conversations(path.join(temp(), 'sessions.json'));
  for (let i = 0; i < 20; i++) c.create('alice', 'qq:a', 'topic');
  const previous = c.current('alice', 'qq:a');
  const save = c.save.bind(c);
  c.save = () => { throw Error('disk full'); };
  assert.throws(() => c.create('alice', 'qq:a', 'new'), /最多保留/);
  assert.throws(() => c.close(previous.id, 'alice', 'qq:a'), /disk full/);
  assert.equal(c.current('alice', 'qq:a'), previous);
  assert.equal(c.list('alice', 'qq:a').length, 20);
  c.save = save;
  c.close(previous.id, 'alice', 'qq:a');
  const next = c.create('alice', 'qq:a', 'new');
  assert.equal(previous.closed, true);
  assert.equal(c.list('alice', 'qq:a').length, 20);
  assert.equal(new Conversations(c.file).current('alice', 'qq:a').id, next.id);
});

test('conversation lookups preserve scope, list order and live references after publication and restart', t => {
  const root = temp(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const c = new Conversations(path.join(root, 'sessions.json'));
  const first = c.create('alice', 'qq:a', 'first'), second = c.create('alice', 'qq:a', 'second');
  const other = c.create('bob', 'qq:a', 'other'), room = c.create('alice', 'qq:b', 'room');
  c.rename(first.id, 'alice', 'qq:a', 'renamed');
  assert.equal(c.get(first.id, 'alice', 'qq:a'), first);
  assert.equal(first.name, 'renamed');
  assert.equal(c.get(other.id, 'alice', 'qq:a'), undefined);
  assert.equal(c.get(room.id, 'alice', 'qq:a'), undefined);
  const list = c.list('alice', 'qq:a'); list.reverse(); list.length = 0;
  assert.deepEqual(c.list('alice', 'qq:a'), [first, second]);
  c.close(second.id, 'alice', 'qq:a');
  assert.equal(c.get(second.id, 'alice', 'qq:a'), undefined);
  assert.equal(c.current('alice', 'qq:a'), undefined);
  const restored = new Conversations(c.file);
  assert.deepEqual(restored.list('alice', 'qq:a'), [first]);
  assert.equal(restored.current('bob', 'qq:a').id, other.id);
  assert.equal(restored.current('alice', 'qq:b').id, room.id);
});
test('failed state publication leaves selection, names, closure and thread binding unchanged', () => {
  const c = new Conversations(path.join(temp(), 'sessions.json'));
  const a = c.create('alice', 'qq:a', 'original');
  const b = c.create('alice', 'qq:a', 'selected');
  const save = c.save.bind(c);
  c.save = () => { throw Error('disk full'); };
  assert.throws(() => c.create('alice', 'qq:a', 'failed'), /disk full/);
  assert.equal(c.list('alice', 'qq:a').length, 2);
  assert.equal(c.current('alice', 'qq:a').id, b.id);
  assert.throws(() => c.select(a.id, 'alice', 'qq:a'), /disk full/);
  assert.equal(c.current('alice', 'qq:a').id, b.id);
  assert.throws(() => c.rename(a.id, 'alice', 'qq:a', 'failed'), /disk full/);
  assert.equal(a.name, 'original');
  assert.throws(() => c.close(b.id, 'alice', 'qq:a'), /disk full/);
  assert.equal(c.current('alice', 'qq:a').id, b.id);
  assert.throws(() => c.bindProvider(a, 'chatgpt', THREAD), /disk full/);
  assert.equal(a.contexts.chat.webThreadId, undefined);
  c.save = save;
  c.bindProvider(a, 'chatgpt', THREAD);
  c.save = () => { throw Error('disk full'); };
  assert.throws(() => c.unbindProvider(a, 'chatgpt'), /disk full/);
  assert.equal(a.contexts.chat.webThreadId, THREAD);
  const recovered = new Conversations(c.file);
  assert.equal(recovered.current('alice', 'qq:a').id, b.id);
});
test('conversation selection persists; foreign users/chats cannot select, rename or close', () => {
  const file = path.join(temp(), 'sessions.json'), c = new Conversations(file);
  const a = c.create('alice', 'qq:a', '猫咪');
  c.bindProvider(a, 'chatgpt', THREAD);
  const b = c.create('alice', 'qq:a', '花园');
  assert.equal(c.current('alice', 'qq:a').id, b.id);
  c.select(a.id, 'alice', 'qq:a');
  for (const [owner, chat] of [['bob', 'qq:a'], ['alice', 'qq:b']]) {
    assert.deepEqual(c.list(owner, chat), []);
    assert.throws(() => c.select(a.id, owner, chat));
    assert.throws(() => c.rename(a.id, owner, chat, 'bad'));
    assert.throws(() => c.close(a.id, owner, chat));
  }
  const recovered = new Conversations(file);
  assert.equal(recovered.current('alice', 'qq:a').contexts.chat.webThreadId, a.contexts.chat.webThreadId);
  recovered.rename(a.id, 'alice', 'qq:a', '橘猫');
  recovered.close(a.id, 'alice', 'qq:a');
  assert.equal(recovered.current('alice', 'qq:a'), undefined);
  assert.throws(() => recovered.select(a.id, 'alice', 'qq:a'));
  assert.equal(recovered.list('alice', 'qq:a').length, 1);
});
test('every (user, chat) keeps one persistent conversation, created on first use', () => {
  const c = new Conversations(path.join(temp(), 'sessions.json'));
  assert.equal(c.current('alice', 'qq:a'), undefined);
  const first = c.ensure('alice', 'qq:a');
  assert.equal(first.name, '默认会话');
  // 同一个用户继续发消息：还是同一个会话，不会每条消息新建一个。
  assert.equal(c.ensure('alice', 'qq:a').id, first.id);
  assert.equal(c.list('alice', 'qq:a').length, 1);
  // 另一个用户、另一个聊天各自独立，互不共用网页会话。
  assert.notEqual(c.ensure('bob', 'qq:a').id, first.id);
  assert.notEqual(c.ensure('alice', 'qq:b').id, first.id);
  // 手动切到别的会话后，ensure 必须尊重这个选择，而不是抢回默认会话。
  const named = c.create('alice', 'qq:a', '猫咪');
  assert.equal(c.ensure('alice', 'qq:a').id, named.id);
  // 当前会话被关掉之后，下一条消息重新建一个，而不是永远停在「没有会话」。
  c.close(named.id, 'alice', 'qq:a');
  const again = c.ensure('alice', 'qq:a');
  assert.notEqual(again.id, named.id);
  assert.equal(c.ensure('alice', 'qq:a').id, again.id);
});
test('a ChatGPT session id is validated and cannot silently change under a conversation', () => {
  const c = new Conversations(path.join(temp(), 'sessions.json'));
  const s = c.create('alice', 'qq:a', '猫咪');
  assert.throws(() => c.bindProvider(s, 'chatgpt', 'not-a-thread'));
  c.bindProvider(s, 'chatgpt', THREAD);
  assert.equal(s.contexts.chat.webThreadId, THREAD);
  assert.doesNotThrow(() => c.bindProvider(s, 'chatgpt', THREAD));
  assert.throws(() => c.bindProvider(s, 'chatgpt', '99999999-2222-3333-4444-555555555555'), /发生变化/);
});
test('an unusable ChatGPT session is unbound so the next message can start a new one', () => {
  const file = path.join(temp(), 'sessions.json'), c = new Conversations(file);
  const s = c.ensure('alice', 'qq:a');
  assert.doesNotThrow(() => c.unbindProvider(s, 'chatgpt'), '没有绑定过时解绑不该报错');
  c.bindProvider(s, 'chatgpt', THREAD);
  c.unbindProvider(s, 'chatgpt');
  assert.equal(s.contexts.chat.webThreadId, undefined);
  assert.equal(new Conversations(file).current('alice', 'qq:a').contexts.chat.webThreadId, undefined);
  // 解绑之后可以绑定一个全新的会话编号，否则用户会被永久卡在失效编号上。
  assert.doesNotThrow(() => c.bindProvider(s, 'chatgpt', '99999999-2222-3333-4444-555555555555'));
});
test('reasoning settings persist per owned conversation and failed writes do not publish changes', () => {
  const c = new Conversations(path.join(temp(), 'sessions.json'));
  const first = c.create('alice', 'qq:a', 'first');
  c.setReasoning(first.id, 'alice', 'qq:a', '超高');
  c.create('alice', 'qq:a', 'second');
  assert.equal(c.current('alice', 'qq:a').contexts.chat.reasoningEffort, undefined);
  c.select(first.id, 'alice', 'qq:a');
  assert.equal(new Conversations(c.file).current('alice', 'qq:a').contexts.chat.reasoningEffort, 'xhigh');
  for (const [owner, chat] of [['bob', 'qq:a'], ['alice', 'qq:b']])
    assert.throws(() => c.setReasoning(first.id, owner, chat, 'high'), /未找到/);
  assert.throws(() => c.setReasoning(first.id, 'alice', 'qq:a', 'unknown'), /用法/);
  const save = c.save.bind(c);
  c.save = () => { throw Error('disk full'); };
  assert.throws(() => c.setReasoning(first.id, 'alice', 'qq:a', 'medium'), /disk full/);
  assert.equal(first.contexts.chat.reasoningEffort, 'xhigh');
  c.save = save;
  c.setReasoning(first.id, 'alice', 'qq:a', 'default');
  assert.equal(new Conversations(c.file).current('alice', 'qq:a').contexts.chat.reasoningEffort, 'default');
});

test('unsupported or legacy conversation schema versions are rejected without overwriting disk', () => {
  const file = path.join(temp(), 'sessions.json');
  for (const unsupported of [
    { items: [], current: {} },
    { version: 1, items: [], current: {} },
    { version: 4, items: [], current: {} },
  ]) {
    const raw = JSON.stringify(unsupported);
    fs.writeFileSync(file, raw);
    assert.throws(() => new Conversations(file), /版本不受支持|更新版本/);
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
  }
});

test('enabling a skill preserves the current ChatGPT thread and model, a new topic inherits settings alone', t => {
  const root = temp(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const c = new Conversations(path.join(root, 'sessions.json')), s = c.ensure('alice', 'qq:a');
  c.setReasoning(s.id, s.owner, s.chat, 'high'); c.bindProvider(s, 'chatgpt', THREAD);
  c.setWebModel(s.id, s.owner, s.chat, 'Example model');
  c.setSkill(s.id, s.owner, s.chat, 'summarize-text');
  assert.deepEqual(s.contexts, { chat: {
    webThreadId: THREAD, reasoningEffort: 'high', webModel: 'Example model', skill: 'summarize-text',
  } });
  const next = c.create('alice', 'qq:a', 'new', { from: s });
  assert.equal(next.mode, 'chat');
  assert.deepEqual(next.contexts, { chat: { reasoningEffort: 'high', webModel: 'Example model', skill: 'summarize-text' } });
  assert.notEqual(next.id, s.id);
  c.setSkill(s.id, s.owner, s.chat, undefined);
  const reloaded = new Conversations(c.file);
  assert.equal(reloaded.get(s.id, s.owner, s.chat).contexts.chat.webThreadId, THREAD);
  assert.equal(reloaded.get(s.id, s.owner, s.chat).contexts.chat.skill, undefined);
  assert.equal(reloaded.current(s.owner, s.chat).contexts.chat.skill, 'summarize-text');
});

const WORK_THREAD = '99999999-2222-3333-4444-555555555555';
for (const mode of ['chat', 'work']) test('v2 ' + mode + ' stays selected and its sibling becomes a separate scoped topic', t => {
  const root = temp(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'sessions.json');
  const contexts = {
    chat: { webThreadId: THREAD, reasoningEffort: 'high', provider: 'gemini',
      providers: { gemini: { threadId: '0123456789abcdef' }, deepseek: { threadId: THREAD } } },
    work: { webThreadId: WORK_THREAD, skill: 'summarize-text', reasoningEffort: 'tier-4' },
  };
  const original = { id: 'aaaa0001', owner: 'alice', chat: 'qq:a', name: '历史', createdAt: 1, mode, contexts };
  const data = { version: 2, items: [
    original,
    { ...original, id: 'bbbb0002', closed: true },
    { ...original, id: 'cccc0003', owner: 'bob', mode: 'chat', contexts: { chat: {}, work: {} } },
  ], current: { '["alice","qq:a"]': original.id, '["bob","qq:a"]': 'cccc0003' } };
  const raw = JSON.stringify(data); fs.writeFileSync(file, raw);
  const c = new Conversations(file);
  assert.equal(fs.readFileSync(file, 'utf8'), raw);
  const [active, other] = c.list('alice', 'qq:a');
  assert.equal(c.list('alice', 'qq:a').length, 2);
  assert.equal(c.current('alice', 'qq:a'), active);
  assert.equal(active.id, original.id);
  assert.equal(active.mode, 'chat');
  assert.deepEqual(active.contexts, { chat: contexts[mode] });
  assert.match(other.id, /^[0-9a-f]{8}$/);
  assert.match(other.name, mode === 'chat' ? /旧工作/ : /旧聊天/);
  assert.deepEqual(other.contexts, { chat: contexts[mode === 'chat' ? 'work' : 'chat'] });
  assert.equal(c.list('bob', 'qq:a').length, 1);
  assert.equal(c.get(other.id, 'bob', 'qq:a'), undefined);
  assert.equal(c.data.items.filter(item => item.closed).length, 2);
  assert.equal(new Set(c.data.items.map(item => item.id)).size, 5);
  assert.deepEqual(new Conversations(file).data, c.data);
  const save = c.save; c.save = () => { throw Error('disk full'); };
  assert.throws(() => c.select(other.id, 'alice', 'qq:a'), /disk full/);
  assert.equal(c.current('alice', 'qq:a'), active);
  assert.equal(fs.readFileSync(file, 'utf8'), raw);
  c.save = save;
  c.select(other.id, 'alice', 'qq:a');
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).version, 3);
  const reloaded = new Conversations(file);
  assert.deepEqual(reloaded.data, c.data);
  assert.deepEqual(reloaded.current('alice', 'qq:a'), other);
  const legacy = { owner: 'alice', conversation: 'qq:a', sessionId: original.id, mode: mode === 'chat' ? 'work' : 'chat' };
  for (const change of [{ owner: 'bob' }, { conversation: 'qq:b' }, { mode }, { topicVersion: 3 }]) {
    const job = { ...legacy, ...change };
    reloaded.migrateJobTopic(job);
    assert.equal(job.sessionId, original.id);
  }
  reloaded.migrateJobTopic(legacy);
  assert.equal(legacy.sessionId, other.id);
  const work = mode === 'work' ? active : other;
  reloaded.setReasoning(work.id, 'alice', 'qq:a', 'medium');
  assert.equal(reloaded.get(work.id, 'alice', 'qq:a').contexts.chat.reasoningEffort, 'medium');
  assert.equal(reloaded.get(work.id, 'alice', 'qq:a').contexts.chat.webThreadId, WORK_THREAD);
});

test('old Work with no explicit effort keeps following the webpage without inventing an empty second topic', t => {
  const root = temp(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'sessions.json');
  fs.writeFileSync(file, JSON.stringify({ version: 2, items: [
    { id: 'aaaa0001', owner: 'alice', chat: 'qq:a', name: '旧话题', mode: 'work',
      contexts: { chat: {}, work: { webThreadId: WORK_THREAD } } },
  ], current: { '["alice","qq:a"]': 'aaaa0001' } }));
  const c = new Conversations(file);
  assert.equal(c.list('alice', 'qq:a').length, 1);
  assert.deepEqual(c.current('alice', 'qq:a').contexts, { chat: { webThreadId: WORK_THREAD, reasoningEffort: 'default' } });
});

test('v2 migration reserves occupied IDs and keeps old topics even if the split exceeds the creation limit', t => {
  const root = temp(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'sessions.json');
  const items = Array.from({ length: 20 }, (_, n) => ({
    id: n.toString(16).padStart(8, '0'), owner: 'alice', chat: 'qq:a', name: '历史', mode: 'chat',
    contexts: { chat: {}, work: n === 0 ? { webThreadId: WORK_THREAD } : {} },
  }));
  const write = () => fs.writeFileSync(file, JSON.stringify({ version: 2, items, current: {} }));
  write();
  const occupied = new Conversations(file).list('alice', 'qq:a')[1].id;
  items.push({ id: occupied, owner: 'bob', chat: 'qq:a', closed: true, contexts: { chat: {} } });
  write();
  const c = new Conversations(file);
  const split = c.list('alice', 'qq:a');
  assert.equal(split.length, 21);
  assert.notEqual(split[1].id, occupied);
  assert.equal(split[1].contexts.chat.webThreadId, WORK_THREAD);
  assert.throws(() => c.create('alice', 'qq:a'), /最多保留/);
  c.select(split[1].id, 'alice', 'qq:a');
  assert.deepEqual(new Conversations(file).current('alice', 'qq:a'), split[1]);
});

test('new topics cannot target Work or attach ChatGPT skills on another provider', t => {
  const root = temp(); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'sessions.json');
  const c = new Conversations(file, { defaultWebProvider: 'gemini' });
  assert.throws(() => c.create('alice', 'qq:a', 'old', { mode: 'work' }), /不支持/);
  assert.throws(() => c.create('alice', 'qq:a', 'new', { skill: 'summarize-text' }), /ChatGPT/);
  assert.equal(fs.existsSync(file), false);
  const s = c.create('alice', 'qq:a', 'new');
  c.setProvider(s, 'chatgpt');
  c.setSkill(s.id, s.owner, s.chat, 'summarize-text');
  c.setProvider(s, 'gemini');
  assert.throws(() => c.setSkill(s.id, s.owner, s.chat, undefined), /ChatGPT/);
  c.setProvider(s, 'chatgpt');
  assert.equal(s.contexts.chat.skill, 'summarize-text');
});

test('unsupported modes fail closed without touching disk, and new topics inherit only active mode contexts', t => {
  const root = temp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, 'sessions.json');
  const unsupported = JSON.stringify({
    version: 2,
    items: [{ id: 'legacy01', owner: 'alice', chat: 'qq:a', name: '旧本地', createdAt: 1,
      mode: 'local', contexts: { chat: {}, work: {}, local: { model: 'qwen' } } }],
    current: { '["alice","qq:a"]': 'legacy01' },
  });
  fs.writeFileSync(file, unsupported);
  assert.throws(() => new Conversations(file), /conversations\.json.*未知的会话模式.*local/);
  assert.equal(fs.readFileSync(file, 'utf8'), unsupported);

  const web = { id: 'web00001', owner: 'alice', chat: 'qq:a', name: '网页话题', createdAt: 1,
    mode: 'chat', contexts: { chat: { reasoningEffort: 'high', webThreadId: THREAD }, work: { skill: 'summarize-text' }, local: { model: 'qwen' } } };
  fs.writeFileSync(file, JSON.stringify({ version: 2, items: [web], current: { '["alice","qq:a"]': web.id } }));
  const loaded = new Conversations(file);
  const next = loaded.create('alice', 'qq:a', '新网页话题', { from: loaded.current('alice', 'qq:a') });
  assert.deepEqual(Object.keys(next.contexts), ['chat']);
  assert.equal(next.contexts.chat.reasoningEffort, 'high');
  assert.equal(next.contexts.chat.webThreadId, undefined);
  assert.equal(next.contexts.chat.skill, undefined);
  assert.equal(loaded.list('alice', 'qq:a')[1].contexts.chat.skill, 'summarize-text');
});

test('failed provider persistence and malformed or future data cannot replace an existing state', () => {
  const file = path.join(temp(), 'sessions.json'), c = new Conversations(file), s = c.ensure('alice', 'qq:a');
  const original = fs.readFileSync(file, 'utf8'); c.save = () => { throw Error('disk full'); };
  assert.throws(() => c.setProvider(s, 'gemini'), /disk full/);
  assert.equal(s.contexts.chat.provider, undefined);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  for (const bad of [ { version: 4, items: [], current: {} },
    { version: 2, items: [{ mode: 'work', contexts: { chat: {}, work: [] } }], current: {} },
    { version: 3, items: [{ mode: 'work', contexts: { work: {} } }], current: {} }, { version: 2, items: [], current: [] },
    { version: 2, items: [{ mode: 'unknown', contexts: {} }], current: {} }, { version: 2, items: [{ contexts: [] }], current: {} } ]) {
    fs.writeFileSync(file, JSON.stringify(bad));
    assert.throws(() => new Conversations(file), /更新版本|格式无效|未知/);
    assert.deepEqual(JSON.parse(fs.readFileSync(file)), bad);
  }
});
