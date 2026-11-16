'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { Conversations } = require('../../src/core/conversations.cjs');
const { Providers, providerOf, providerContextOf } = require('../../src/core/providers.cjs');
const { createWebProvider } = require('../../src/adapters/providers/web.cjs');
const { normalizeConfig } = require('../../src/core/config.cjs');
const THREAD = '7164b4f1-7b14-4c92-8208-4c596f4cd9f0';
const NEXT = '60da92fc-3d5c-4446-97c1-5ed01c9da0fe';
function setup(t, options) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'deepseek-context-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return new Conversations(path.join(root, 'chats.json'), options);
}
test('DeepSeek persists isolated history across ChatGPT, Gemini, Work and restart', t => {
  const chats = setup(t), chat = chats.create('u', 'r');
  chats.bindWeb(chat, THREAD); chats.setReasoning(chat.id, 'u', 'r', 'high');
  chats.setProvider(chat, 'gemini'); chats.bindProvider(chat, 'gemini', '0123456789abcdef');
  chats.setProvider(chat, 'deepseek'); chats.bindProvider(chat, 'deepseek', NEXT);
  assert.equal(providerContextOf(chat).threadId, NEXT);
  assert.equal(providerContextOf(chat).reasoningEffort, undefined);
  assert.throws(() => chats.setReasoning(chat.id, 'u', 'r', 'high'), /DeepSeek.*不支持/);
  chats.setMode(chat, 'work'); assert.equal(providerOf(chat), 'chatgpt');
  chats.setProvider(chat, 'chatgpt'); assert.equal(providerContextOf(chat).webThreadId, THREAD);
  chats.setProvider(chat, 'gemini'); assert.equal(providerContextOf(chat).threadId, '0123456789abcdef');
  chats.setProvider(chat, 'deepseek');
  const reloaded = new Conversations(chats.file), saved = reloaded.current('u', 'r');
  assert.equal(providerOf(saved), 'deepseek'); assert.equal(providerContextOf(saved).threadId, NEXT);
  const fresh = reloaded.create('u', 'r', 'new', { from: saved });
  assert.equal(providerOf(fresh), 'deepseek'); assert.equal(providerContextOf(fresh).threadId, undefined);
  assert.equal(fresh.contexts.chat.providers.gemini.threadId, undefined);
  assert.equal(fresh.contexts.chat.webThreadId, undefined);
});
test('DeepSeek default is accepted and applies only to new conversations', t => {
  assert.equal(normalizeConfig({ allowedUsers: ['u'], defaultWebProvider: 'deepseek' }, os.tmpdir()).defaultWebProvider, 'deepseek');
  const chats = setup(t, { defaultWebProvider: 'deepseek' }), chat = chats.create('u', 'r');
  assert.equal(providerOf(chat), 'deepseek'); chats.setProvider(chat, 'chatgpt');
  const reloaded = new Conversations(chats.file, { defaultWebProvider: 'deepseek' });
  assert.equal(providerOf(reloaded.current('u', 'r')), 'chatgpt');
  assert.equal(providerOf(reloaded.create('v', 'r')), 'deepseek');
  assert.throws(() => chats.bindProvider(chat, 'deepseek', '0123456789abcdef'), /无效/);
});
test('DeepSeek accepts template text but refuses Work, native skills and ChatGPT reasoning settings', () => {
  const providers = new Providers([createWebProvider('deepseek', {})]);
  assert.equal(providers.forTask({ provider: 'deepseek', mode: 'chat', imagePrompt: { text: '画星星' },
    input: [{ type: 'text', text: '画星星' }] }).id, 'deepseek');
  for (const extra of [{ mode: 'work' }, { skill: {} }, { reasoningEffort: 'high' }])
    assert.throws(() => providers.forTask({ provider: 'deepseek', mode: 'chat', ...extra }), /不支持/);
});
for (const confirmed of [true, false]) test('DeepSeek missing conversation recovery requires unsubmitted evidence: ' + confirmed, async t => {
  const chats = setup(t), chat = chats.create('u', 'r'); chats.setProvider(chat, 'deepseek'); chats.bindProvider(chat, 'deepseek', THREAD);
  const calls = [], provider = createWebProvider('deepseek', { chats, web: { run: async (job, options) => {
    calls.push(options);
    if (calls.length === 1) throw Object.assign(Error('missing'), { code: 'thread_gone', beforeSubmission: confirmed });
    options.onThread(NEXT); return [{ type: 'text', text: 'ok' }];
  } } });
  const result = provider.run({ id: 'j' }, { chat, remaining: () => 10000, onThread() {}, onProgress() {} });
  if (!confirmed) { await assert.rejects(result, /missing/); assert.equal(calls.length, 1); }
  else { await result; assert.equal(calls.length, 2); assert.equal(calls[1].requestId, 'j-recovery'); assert.equal(calls[1].threadId, undefined); assert.equal(providerContextOf(chat).threadId, NEXT); }
});
test('DeepSeek never repeats a busy or uncertain request', async t => {
  const chats = setup(t), chat = chats.create('u', 'r'); chats.setProvider(chat, 'deepseek');
  let calls = 0;
  const provider = createWebProvider('deepseek', { chats, web: { run: async () => { calls++; throw Error('服务器繁忙'); } } });
  await assert.rejects(provider.run({ id: 'j' }, { chat, remaining: () => 10000 }), /服务器繁忙/);
  assert.equal(calls, 1);
});
