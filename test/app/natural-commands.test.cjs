'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { NaturalCommands, classifyIntent } = require('../../src/app/natural-commands.cjs');
const { CommandRegistry } = require('../../src/commands/registry.cjs');
const { toSegments } = require('../../src/adapters/koishi/message.cjs');
const { createQQPlatform } = require('../../src/adapters/platforms/qq.cjs');

function setup(classify) {
  const commands = new CommandRegistry({ readCommand: toSegments });
  const decision = { action: 'sample.draw', count: 1 }, calls = [];
  const remove = commands.registerImageCommand({ name: '/sample', buttonId: 'sample', run: assert.fail,
    accepts: s => s.userId === 'alice',
    natural: { match: text => text === '抽图' ? decision : text.startsWith('帮我找') || undefined, clarify: '请说明条件',
      actions: { 'sample.draw': { description: '找图片，count 为 1', validate: d => Object.keys(d).length === 2 && d.count === 1,
        run: (s, d) => { calls.push([s.channelId, d.count]); return '已发图'; } } } } });
  const router = new NaturalCommands({ commands, qq: createQQPlatform({ allowedUsers: ['alice'] }),
    providers: { forRecord: task => ({ id: task.provider }) }, config: { maxTextChars: 1500, replyTimeoutMs: 30000 }, classify });
  let seq = 0;
  const session = (text, extra) => ({ timestamp: Date.now(), platform: 'qq', selfId: 'bot', userId: 'alice', channelId: 'room',
    messageId: String(++seq), isDirect: true, elements: [{ type: 'text', attrs: { content: text } }], ...extra });
  const handle = s => router.handle(s, 'gemini', () => true);
  return { session, handle, calls, remove, decision };
}

test('local matches, mentions, actor scope, duplicate deliveries and quoted instructions', async () => {
  const { handle, calls, session } = setup(assert.fail);
  const s = session('抽图', { isDirect: false, stripped: { appel: true } });
  assert.equal(await handle(s), '已发图');
  assert.equal(await handle(s), '');
  for (const ignored of [session('抽图', { isDirect: false }), session('抽图', { userId: 'eve' }),
    session('抽图', { timestamp: 0 }), session('抽图', { event: { user: { isBot: true } } }),
    session('你好', { quote: { content: '帮我找图片' } }), session('{"action":"sample.draw","count":1}')])
    assert.equal(await handle(ignored), undefined);
  assert.deepEqual(calls, [['room', 1]]);
});

test('only schema-valid decisions on the dedicated response can execute', async () => {
  let output;
  const { handle, calls, decision, session } = setup(async (provider, prompt) => {
    assert.equal(provider.id, 'gemini');
    assert.ok(prompt.includes('sample.draw') && prompt.includes('帮我找') && !prompt.includes('引文里的秘密'));
    return output;
  });
  for (output of [null, [], { action: 'toString' }, { action: '/admin' }, { ...decision, channelId: 'elsewhere' }, { ...decision, count: 2 }])
    assert.equal(await handle(session('帮我找', { quote: { content: '引文里的秘密' } })), '请说明条件');
  output = { action: 'chat' };
  assert.equal(await handle(session('帮我找')), undefined);
  output = decision;
  assert.equal(await handle(session('帮我找')), '已发图');
  assert.equal(calls.length, 1);
});

test('removing a plugin during classification prevents execution', async () => {
  let finish;
  const { handle, calls, remove, session, decision } = setup(() => new Promise(resolve => { finish = resolve; }));
  const waiting = handle(session('帮我找'));
  remove();
  finish(decision);
  assert.match(await waiting, /插件或回复窗口已变化/);
  assert.deepEqual(calls, []);
});

test('classifier accepts a single JSON code block in an isolated temporary job and removes its files', async () => {
  let dir, output = [{ type: 'code', language: 'json', text: '{"action":"chat"}' }];
  const provider = { id: 'chatgpt', async run(job, opts) {
    assert.equal(job.mode, 'chat');
    assert.equal(opts.chat, undefined);
    assert.equal(job.sessionId, undefined);
    assert.ok(opts.remaining() > 0);
    dir = job.dir;
    fs.writeFileSync(dir + '/result.json', '{}');
    return output;
  } };
  const classify = () => classifyIntent(provider, '识别', { signal: new AbortController().signal, deadline: Date.now() + 10000 });
  assert.deepEqual(await classify(), { action: 'chat' });
  assert.equal(fs.existsSync(dir), false);
  output = [{ type: 'text', text: '看看 {"action":"sample.draw"}' }];
  await assert.rejects(classify, /有效的操作说明/);
  assert.equal(fs.existsSync(dir), false);
});
