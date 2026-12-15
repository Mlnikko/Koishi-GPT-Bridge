const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { createHash } = require('node:crypto');
const plugin = require('../src/index.cjs');
const { visionPng } = require('../scripts/vision-fixture.cjs');
const { animatedGif } = require('./helpers/media.cjs');

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-test-'));
const wait = () => new Promise(resolve => setImmediate(resolve));
// A minimal but structurally valid PNG: the downloader only sniffs magic bytes,
// while the reply validator parses the IHDR header, so both need to be satisfied.
const pngBytes = (size = 300, width = 8, height = 8) => {
  const bytes = Buffer.alloc(size);
  Buffer.from('89504e470d0a1a0a', 'hex').copy(bytes, 0);
  bytes.writeUInt32BE(13, 8);
  Buffer.from('IHDR', 'latin1').copy(bytes, 12);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
};
const png = (size = 300) => `data:image/png;base64,${pngBytes(size).toString('base64')}`;
const THREAD = '11111111-2222-3333-4444-555555555555';

const CHAT_CAPS = 'provider-chatgpt-unified-v1,reasoning,chatgpt-model-picker-v1,native-skills';
const chatHeaders = token => ({ 'x-bridge-token': token, 'x-bridge-capabilities': CHAT_CAPS, 'Content-Type': 'application/json' });
const apps = [];

// A minimal stand-in for the parts of the Koishi context this plugin uses. It
// models the two behaviours the wiring actually depends on: registration order
// (slash-command router first, then the catch-all forwarder) and Koishi's
// `next(fallback)` semantics, where the remaining stages run first and the
// fallback only fires when nothing downstream produced a result.
function harness() {
  const stages = [], intervals = [], disposes = [], timers = [], events = new Map();
  let beforeParse;
  const scope = filter => ({
    filter,
    before: (event, callback) => { if (event === 'parse') beforeParse = callback; },
    command: definition => {
      const stage = { kind: 'command', name: definition.split(' ')[0], aliases: [], handler: null, filter };
      const chain = {
        alias: (...list) => { stage.aliases.push(...list.map(a => a.toLowerCase())); return chain; },
        action: handler => { stage.handler = handler; stages.push(stage); return chain; },
      };
      return chain;
    },
    middleware: callback => { stages.push({ kind: 'middleware', callback, filter }); },
  });
  const ctx = {
    intersect: filter => scope(filter),
    filter: () => true,
    middleware: scope().middleware,
    set(name, service) { this[name] = service; },
    inject(names, bind) { if (names.every(name => this[name])) bind(this); },
    emit: (session, event, data) => events.get(event)?.call(session, data),
    setInterval: (fn, ms) => { intervals.push(ms); timers.push({ fn, ms }); },
    on: (event, fn) => { if (event === 'dispose') disposes.push(fn); else events.set(event, fn); },
    logger: () => ({ info: () => {}, warn: () => {} }),
  };
  return { ctx, stages, intervals, disposes, timers, events, parse: (raw, s) => beforeParse?.(raw, s) };
}
function session({ userId = 'alice', isDirect = true, channelId = 'alice', messageId = 'm1', elements = [], sent = [], stripped } = {}) {
  return { platform: 'qq', userId, channelId, isDirect, messageId, elements, sent, timestamp: Date.now(), stripped,
    send: async content => { sent.push(content); return ['msg-id']; } };
}
async function dispatch({ stages, parse }, s, text) {
  const previous = s.stripped;
  if (text !== undefined) s.stripped = { ...previous, content: text };
  const raw = String(text !== undefined ? text
    : (s.stripped?.content ?? (s.elements || []).filter(e => e.type === 'text').map(e => e.attrs?.content || '').join(''))).trim();
  const first = raw.split(/\s+/, 1)[0].toLowerCase();
  // Apply the bridge's before-parse hook and the namespace's /bridge alias.
  const name = parse(raw, s)?.tokens[0]?.content.toLowerCase() ?? first.replace(/^\/(?=bridge\.)/, '');
  const run = async index => {
    if (index >= stages.length) return { handled: false };
    const stage = stages[index];
    if (stage.filter && !stage.filter(s)) return run(index + 1);
    if (stage.kind === 'command') {
      const matches = first && (name === stage.name.toLowerCase() || stage.aliases.includes(first));
      if (!matches) return run(index + 1);
      let passedNext = false;
      const value = await stage.handler({
        session: s,
        next: async () => { passedNext = true; return run(index + 1); },
      }, raw.slice(first.length).trim());
      return passedNext ? value : { handled: true, value };
    }
    const next = async fallback => {
      const rest = await run(index + 1);
      if (rest.handled) return rest;
      return typeof fallback === 'function' ? { handled: true, value: await fallback() } : rest;
    };
    const result = await stage.callback(s, next);
    return result && typeof result === 'object' && 'handled' in result ? result : { handled: true, value: result };
  };
  try {
    const outcome = await run(0);
    return outcome.handled ? outcome.value : undefined;
  } finally { s.stripped = previous; }
}
const apply = (config = {}) => {
  const root = config.dataDir || temp();
  const built = harness();
  // Existing feature scenarios exercise the explicit legacy mode. Permission
  // scenarios opt in below; production defaults are verified separately.
  plugin.apply(built.ctx, { allowedUsers: ['*'], commandPermissions: false, dataDir: root, webBridgePort: 0, ...config });
  apps.push(built);
  return { ...built, root };
};
// The bridge is a real HTTP server, so every harness it built has to be disposed
// or the test process would never exit.
after(() => { for (const app of apps) for (const dispose of app.disposes) { try { dispose(); } catch {} } });

const jobFiles = root => {
  const dir = path.join(root, 'jobs');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).map(id => JSON.parse(fs.readFileSync(path.join(dir, id, 'job.json'), 'utf8')));
};

const settle = async (root, timeout = 4000) => {
  const started = Date.now();
  for (;;) {
    const jobs = jobFiles(root);
    // A terminal job is saved before its async QQ delivery hook completes.
    // Wait for the receipt too, rather than relying on router microtask count.
    if (jobs.length && jobs.every(j => !['queued', 'running'].includes(j.status)
      && (j.status !== 'failed' || j.feedbackDelivery)
      && (j.status !== 'ready' || ['sent', 'failed'].includes(j.delivery)))) return jobs;
    if (Date.now() - started > timeout) throw new Error('任务未在预期时间内结束');
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};
// The bridge picks its own port when asked for 0; it records the real one on disk.
const bridgeOf = async root => {
  const file = path.join(root, 'web-bridge-port');
  for (let attempt = 0; attempt < 300; attempt++) {
    if (fs.existsSync(file)) return {
      port: Number(fs.readFileSync(file, 'utf8')),
      token: fs.readFileSync(path.join(root, 'web-bridge-token'), 'utf8').trim(),
    };
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('桥接端口未就绪');
};

test('automatic browser startup and a web task share the authenticated extension connection', async t => {
  const root = temp();
  const app = apply({ dataDir: root, autoLaunchBrowser: true, browserLaunchTimeoutMs: 1000,
    browserExecutablePath: path.join(root, 'missing-browser'), notifyProgress: false });
  t.after(() => { for (const dispose of app.disposes) dispose(); fs.rmSync(root, { recursive: true, force: true }); });
  const { port, token } = await bridgeOf(root);
  const headers = chatHeaders(token);
  const poll = async () => (await fetch(`http://127.0.0.1:${port}/state`, { headers })).json();
  await poll();
  const s = session({ elements: [{ type: 'text', attrs: { content: '自动连接后的消息' } }] });
  await dispatch(app, s);
  let remote;
  for (let attempt = 0; attempt < 100; attempt++) {
    remote = await poll();
    if (remote.job) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(remote.job, 'the task must wait for a fresh extension heartbeat before submission');
  assert.equal(remote.job.reasoningEffort, 'instant');
  const result = await fetch(`http://127.0.0.1:${port}/result`, { method: 'POST', headers,
    body: JSON.stringify({ id: remote.job.id, provider: 'chatgpt', threadId: THREAD, segments: [{ type: 'text', text: '连接后正常回复' }] }) });
  assert.equal(result.status, 200);
  const [job] = await settle(root);
  assert.equal(job.status, 'ready');
  assert.deepEqual(s.sent, ['连接后正常回复']);
});

test('automatic browser launch errors reach the task without submitting a web request', async t => {
  const root = temp();
  const app = apply({ dataDir: root, autoLaunchBrowser: true, browserLaunchTimeoutMs: 1000,
    browserExecutablePath: path.join(root, 'missing-browser'), notifyProgress: false });
  t.after(() => { for (const dispose of app.disposes) dispose(); fs.rmSync(root, { recursive: true, force: true }); });
  const s = session({ elements: [{ type: 'text', attrs: { content: '浏览器未安装' } }] });
  await dispatch(app, s);
  const [job] = await settle(root);
  assert.equal(job.status, 'failed');
  assert.equal(job.errorCode, 'browser_launch');
  assert.match(s.sent.join('\n'), /未找到.*browserExecutablePath/);
  const { port, token } = await bridgeOf(root);
  const remote = await (await fetch(`http://127.0.0.1:${port}/state`, { headers: { 'x-bridge-token': token } })).json();
  assert.equal(remote.job, null);
});

test('all conversation creation routes default to the username', async () => {
  for (const command of ['/chat new', '/admin reasoning high', '/skill summarize-text', undefined]) {
    const app = apply();
    const s = Object.assign(session({ elements: [{ type: 'text', attrs: { content: '你好' } }] }), { username: ' 小明 ' });
    await dispatch(app, s, command);
    const data = JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json')));
    assert.equal(data.items[0].name, '小明', command);
  }
});

test('default names fall back safely and explicit names take priority', async () => {
  const app = apply();
  for (const [fields, expected] of [
    [{ username: '   ', event: { user: { name: '平台昵称' } } }, '平台昵称'],
    [{}, 'alice'],
    [{ username: '长'.repeat(60) }, '长'.repeat(40)],
  ]) {
    const s = Object.assign(session(), fields);
    await dispatch(app, s, '/chat new');
    const data = JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json')));
    assert.equal(data.items.at(-1).name, expected);
  }
  assert.match(await dispatch(app, Object.assign(session(), { username: '小明' }), '/chat new 自定义 名称'), /已开启：自定义 名称/);
});

test('a private message is forwarded as-is and persisted as a job', async () => {
  const app = apply({ notifyProgress: true });
  const s = session({ elements: [{ type: 'img', attrs: { src: png() } }, { type: 'text', attrs: { content: '把背景改成夜晚' } }] });
  await dispatch(app, s, undefined);
  const jobs = jobFiles(app.root);
  assert.equal(jobs.length, 1);
  assert.equal(s.sent[0], `已接收 ${jobs[0].id}。`);
  assert.equal(jobs[0].version, 2);
  assert.equal(jobs[0].reasoningEffort, 'instant');
  assert.deepEqual(jobs[0].input, [
    { type: 'image', file: 'input-0.png', mime: 'image/png', size: 300 },
    { type: 'text', text: '把背景改成夜晚' },
  ]);
  assert.equal(fs.existsSync(path.join(app.root, 'jobs', jobs[0].id, 'input-0.png')), true);
});

test('a message that matches no command is forwarded, not dropped', async () => {
  const app = apply();
  const s = session({ elements: [{ type: 'text', attrs: { content: '帮我看看这段代码' } }] });
  await dispatch(app, s, '帮我看看这段代码');
  const jobs = jobFiles(app.root);
  assert.equal(jobs.length, 1);
  assert.deepEqual(jobs[0].input, [{ type: 'text', text: '帮我看看这段代码' }]);
});

test('a pure image message is accepted with no text at all', async () => {
  const app = apply();
  const s = session({ elements: [{ type: 'img', attrs: { src: png() } }] });
  await dispatch(app, s, undefined);
  await wait();
  const jobs = jobFiles(app.root);
  assert.equal(jobs.length, 1);
  assert.deepEqual(jobs[0].input, [{ type: 'image', file: 'input-0.png', mime: 'image/png', size: 300 }]);
});

test('a picture that cannot be downloaded is reported and never enqueued', async () => {
  const app = apply();
  const s = session({ elements: [{ type: 'img', attrs: { src: 'file:///etc/passwd' } }] });
  const reply = await dispatch(app, s, undefined);
  assert.match(reply, /仅支持下载 http/);
  assert.deepEqual(jobFiles(app.root), []);
  assert.equal(s.sent.length, 0);
});

test('management commands are answered locally and never forwarded', async () => {
  const app = apply();
  const s = session();
  const created = await dispatch(app, s, '/chat new 月夜');
  assert.match(created, /已开启：月夜/);
  assert.match(await dispatch(app, s, '/chat'), /月夜/);
  assert.match(await dispatch(app, s, '/task'), /当前会话暂无任务/);
  assert.deepEqual(jobFiles(app.root), [], '命令不该变成发给 ChatGPT 的消息');
});

test('every message from one user stays in the same persistent conversation', async () => {
  const app = apply();
  const s = session({ elements: [{ type: 'text', attrs: { content: '画一只猫' } }], messageId: 'm1' });
  await dispatch(app, s, undefined);
  assert.match(await dispatch(app, s, '/chat'), /当前：alice（\S{8}）/, '第一次发消息就该自动进入alice，不需要任何命令');
  await settle(app.root);
  s.messageId = 'm2';
  s.elements = [{ type: 'text', attrs: { content: '把它改成橘色的' } }];
  await dispatch(app, s, undefined);
  await settle(app.root);
  const jobs = jobFiles(app.root).sort((a, b) => a.createdAt - b.createdAt);
  assert.equal(jobs.length, 2);
  assert.ok(jobs[0].sessionId, '任务必须绑定会话，否则续聊无从谈起');
  assert.equal(jobs[0].sessionId, jobs[1].sessionId, '两条消息必须落在同一个会话里');
  const list = await dispatch(app, s, '/chat');
  assert.match(list, /当前：alice（\S{8}）/);
  assert.match(list, /alice \[当前\]/);
  // 另一个用户不共享这个会话。
  const other = session({ userId: 'bob', channelId: 'bob', elements: [{ type: 'text', attrs: { content: '你好' } }] });
  assert.match(await dispatch(app, other, '/chat'), /当前：暂无/);
});

test('/chat new starts a fresh context and preserves the previous conversation for switching', async () => {
  const app = apply();
  const s = session({ elements: [{ type: 'text', attrs: { content: '第一句' } }] });
  await dispatch(app, s, undefined);
  await settle(app.root);
  const [first] = jobFiles(app.root);
  assert.match(await dispatch(app, s, '/chat new 新话题'), /已开启：新话题/);
  s.messageId = 'm2';
  s.elements = [{ type: 'text', attrs: { content: '第二句' } }];
  await dispatch(app, s, undefined);
  await settle(app.root);
  const second = jobFiles(app.root).find(job => job.id !== first.id);
  assert.notEqual(second.sessionId, first.sessionId, '重开会话之后必须换一个网页会话');
  const list = await dispatch(app, s, '/chat');
  assert.match(list, /当前：新话题（\S{8}）/);
  assert.match(list, /新话题 \[当前\]/);
  assert.match(list, /alice/, '旧会话保留，仍可切回');
  assert.match(await dispatch(app, s, `/chat ${first.sessionId}`), /已切换：alice/);
});

test('a deleted ChatGPT thread after submission is unbound without resending the message', async () => {
  const app = apply();
  const { port, token } = await bridgeOf(app.root);
  const beat = () => fetch(`http://127.0.0.1:${port}/state`, { headers: chatHeaders(token) });
  await beat();
  const post = (route, body) => fetch(`http://127.0.0.1:${port}${route}`,
    { method: 'POST', headers: { 'x-bridge-token': token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const s = session({ elements: [{ type: 'text', attrs: { content: '再改一版' } }] });
  await dispatch(app, s, undefined);
  let job;
  for (let attempt = 0; attempt < 300 && !job; attempt++) {
    job = (await (await beat()).json()).job;
    if (!job) await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(job, '桥接应当已经挂起这个任务');
  // 扩展先上报会话编号（绑定），再报告这个会话在网页侧已经打不开。
  await post('/progress', { id: job.id, provider: 'chatgpt', threadId: THREAD, phase: 'submitted' });
  await post('/failure', { id: job.id, provider: 'chatgpt', message: 'ChatGPT 网页会话已不存在或无法打开', beforeSubmission: true });
  const [failed] = await settle(app.root);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.errorCode, 'thread_gone');
  const saved = JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json'), 'utf8'));
  assert.equal(saved.items[0].contexts.chat.webThreadId, undefined, '失效的网页会话必须解绑，否则这个用户会被永久卡死');
  assert.ok(saved.items[0].id);
});

for (const scenario of ['plain', 'skill']) test(scenario + ' automatically recovers an unopened thread and returns the original message result', async () => {
  const app = apply({ notifyProgress: false });
  const { port, token } = await bridgeOf(app.root);
  const headers = { ...chatHeaders(token), 'x-bridge-capabilities': CHAT_CAPS };
  const call = (route, body) => fetch(`http://127.0.0.1:${port}${route}`, {
    method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined,
  });
  const activeJob = async previousId => {
    for (let attempt = 0; attempt < 300; attempt++) {
      const { job } = await (await call('/state')).json();
      if (job && job.id !== previousId) return job;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    throw Error('桥接未发布预期的网页请求');
  };
  const otherThread = '99999999-2222-3333-4444-555555555555';
  const newThread = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  await call('/state');
  // Recovery must leave the previous topic's history untouched.
  for (const [selected, threadId] of [['other', otherThread], ['active', THREAD]]) {
    await slash(app, '/chat new ' + selected);
    const seed = session({ messageId: 'seed-' + selected, elements: [{ type: 'text', attrs: { content: '建立上下文' } }] });
    await dispatch(app, seed);
    const job = await activeJob();
    assert.equal(job.reasoningEffort, 'instant');
    await call('/result', { id: job.id, provider: 'chatgpt', threadId, segments: [{ type: 'text', text: '已建立' }] });
    await settle(app.root);
  }
  const reasoning = scenario === 'skill' ? 'light' : 'high';
  await slash(app, '/admin reasoning ' + reasoning);
  if (scenario === 'skill') await slash(app, '/skill summarize-text');
  const original = session({ messageId: 'recover', elements: [
    { type: 'text', attrs: { content: '继续处理这张图' } }, { type: 'img', attrs: { src: png() } },
  ] });
  await dispatch(app, original);
  const first = await activeJob();
  assert.equal(first.threadId, THREAD);
  assert.equal((await call('/failure', { id: first.id, provider: 'chatgpt', message: 'ChatGPT 网页会话已不存在或无法打开', beforeSubmission: true })).status, 200);
  const retry = await activeJob(first.id);
  assert.equal(retry.threadId, ''); assert.equal(retry.text, first.text);
  assert.equal(retry.mode, 'chat'); assert.equal(retry.reasoningEffort, reasoning);
  assert.deepEqual(retry.images, first.images); assert.deepEqual(retry.skill, first.skill);
  if (scenario === 'skill') assert.equal(retry.skill.name, 'summarize-text');
  const running = jobFiles(app.root).find(job => job.id === first.id);
  assert.equal(running.status, 'running'); assert.equal(running.threadId, undefined);
  assert.deepEqual(original.sent, [], '恢复过程中不应向 QQ 报告任务失败');
  assert.match(await slash(app, '/task'), new RegExp(first.id));
  const image = await call(`/input?id=${retry.id}&i=0`);
  assert.equal(image.status, 200);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), pngBytes());
  assert.equal((await call(`/input?id=${first.id}&i=0`)).status, 409);
  // A lost acknowledgement may make the old worker resend its failure. Its
  // transport ID cannot fail, bind or complete the replacement attempt.
  assert.equal((await call('/failure', { id: first.id, provider: 'chatgpt', message: 'conversation not found', beforeSubmission: true })).status, 409);
  assert.equal((await call('/progress', { id: first.id, provider: 'chatgpt', threadId: first.threadId, phase: 'submitted' })).status, 409);
  assert.equal((await call('/result', { id: first.id, provider: 'chatgpt', threadId: first.threadId, segments: [{ type: 'text', text: '旧回复' }] })).status, 409);
  assert.equal((await fetch(`http://127.0.0.1:${port}/result-asset?id=${first.id}&i=0`, {
    method: 'POST', headers, body: pngBytes(),
  })).status, 409);
  const result = { id: retry.id, provider: 'chatgpt', threadId: newThread, segments: [{ type: 'text', text: '自动恢复成功' }] };
  assert.equal((await call('/result', result)).status, 200);
  assert.equal((await call('/result', result)).status, 200, '恢复后的结果确认仍应支持网络重试');
  const jobs = await settle(app.root), finished = jobs.find(job => job.id === first.id);
  assert.equal(jobs.length, 3, '恢复应继续原任务，不能创建重复的用户任务');
  assert.equal(finished.status, 'ready'); assert.equal(finished.threadId, newThread);
  assert.deepEqual(original.sent, ['自动恢复成功']);
  const dir = path.join(app.root, 'jobs', first.id);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'result.json'))).id, first.id);
  assert.equal(fs.existsSync(path.join(dir, 'failure.json')), false);
  const [other, saved] = JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json'))).items;
  assert.equal(saved.contexts.chat.webThreadId, newThread);
  assert.equal(other.contexts.chat.webThreadId, otherThread);
  assert.equal(saved.contexts.chat.reasoningEffort, reasoning);
});

test('while one message is still running, the same conversation refuses a second one', async () => {
  const app = apply();
  const { port, token } = await bridgeOf(app.root);
  const beat = () => fetch(`http://127.0.0.1:${port}/state`, { headers: chatHeaders(token) });
  await beat();
  const s = session({ elements: [{ type: 'text', attrs: { content: '第一条' } }] });
  await dispatch(app, s, undefined);
  let job;
  for (let attempt = 0; attempt < 300 && !job; attempt++) {
    job = (await (await beat()).json()).job;
    if (!job) await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(job, '桥接应当已经挂起这个任务');
  s.messageId = 'm2';
  s.elements = [{ type: 'text', attrs: { content: '第二条' } }];
  assert.match(await dispatch(app, s, undefined), /仍在处理上一条消息/);
  // 收尾：让挂起的任务结束，否则测试进程会留着这个假上下文。
  await fetch(`http://127.0.0.1:${port}/result`, {
    method: 'POST', headers: { 'x-bridge-token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: job.id, provider: 'chatgpt', threadId: THREAD, segments: [{ type: 'text', text: '好' }] }),
  });
  await settle(app.root);
});

test('the open-conversation limit is reported to the user, not thrown into the middleware', async () => {
  // ensure() 在转发路径上运行，它抛错必须变成一条回复，否则会变成中间件里的未处理拒绝。
  const root = temp();
  const items = Array.from({ length: 20 }, (_, index) =>
    ({ id: `aaaaaaa${index}`, owner: 'alice', chat: 'qq:alice', name: `会话${index}`, createdAt: Date.now(), mode: 'chat', contexts: { chat: {}, work: {} } }));
  fs.writeFileSync(path.join(root, 'conversations.json'), JSON.stringify({ version: 2, items, current: {} }));
  const built = harness();
  plugin.apply(built.ctx, { allowedUsers: ['*'], dataDir: root, webBridgePort: 0 });
  apps.push(built);
  const s = session({ elements: [{ type: 'text', attrs: { content: '你好' } }] });
  assert.match(await dispatch(built, s, undefined), /最多保留 20 个打开的会话/);
  assert.deepEqual(jobFiles(root), []);
});

test('unauthorized sessions never reach the forwarder or the downloader', async () => {
  const app = apply({ allowedUsers: ['someone-else'] });
  const outsider = session({ userId: 'mallory', elements: [{ type: 'text', attrs: { content: '你好' } }] });
  assert.equal(await dispatch(app, outsider, '你好'), undefined);
  const withImage = session({ userId: 'mallory', elements: [{ type: 'img', attrs: { src: 'http://example.invalid/a.png' } }] });
  assert.equal(await dispatch(app, withImage, undefined), undefined);
  assert.deepEqual(jobFiles(app.root), []);
  // A mention alone is not enough: group chat stays off unless `groupChat` is set.
  const group = session({ isDirect: false, channelId: 'group-1', stripped: { atSelf: true, appel: true, content: '你好' },
    elements: [{ type: 'text', attrs: { content: '你好' } }] });
  assert.equal(await dispatch(app, group, undefined), undefined);
  assert.deepEqual(jobFiles(app.root), []);
});

test('a group message is inert unless the bot is mentioned', async () => {
  const app = apply({ groupChat: true });
  const silent = session({ isDirect: false, channelId: 'group-1', stripped: { appel: false, content: '帮我写首诗' },
    elements: [{ type: 'text', attrs: { content: '帮我写首诗' } }] });
  assert.equal(await dispatch(app, silent, undefined), undefined);
  assert.deepEqual(jobFiles(app.root), []);
});

test('a mentioned group message lands in the group conversation', async () => {
  const app = apply({ groupChat: true, notifyProgress: true });
  const s = session({ isDirect: false, channelId: 'group-1', stripped: { atSelf: true, appel: true, content: '帮我写首诗' },
    elements: [{ type: 'at', attrs: { id: 'bot' } }, { type: 'text', attrs: { content: '帮我写首诗' } }] });
  await dispatch(app, s, undefined);
  const jobs = jobFiles(app.root);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].owner, 'alice');
  assert.equal(jobs[0].conversation, 'qq:group-1');
  // The bot mention is stripped, so no QQ openid is forwarded to the web page.
  assert.deepEqual(jobs[0].input, [{ type: 'text', text: '帮我写首诗' }]);
  assert.equal(s.sent[0], `已接收 ${jobs[0].id}。`);
});

test('the reply is delivered in order, with images in their original position', async () => {
  const app = apply();
  const { port, token } = await bridgeOf(app.root);
  const beat = () => fetch(`http://127.0.0.1:${port}/state`, { headers: chatHeaders(token) });
  // The bridge refuses to hand a task to a browser it has not heard from, so the
  // extension heartbeat has to exist before the job is enqueued.
  await beat();
  const s = session({ elements: [{ type: 'text', attrs: { content: '给我两个方案' } }] });
  await dispatch(app, s, undefined);
  const running = settle(app.root);
  let job;
  for (let attempt = 0; attempt < 300 && !job; attempt++) {
    job = (await (await beat()).json()).job;
    if (!job) await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(job, '桥接应当已经挂起这个任务');
  const asset = await fetch(`http://127.0.0.1:${port}/result-asset?id=${job.id}&i=0`,
    { method: 'POST', headers: { 'x-bridge-token': token, 'x-bridge-provider': 'chatgpt', 'Content-Type': 'image/png' }, body: pngBytes(512) });
  assert.equal(asset.status, 200);
  const result = await fetch(`http://127.0.0.1:${port}/result`, {
    method: 'POST', headers: { 'x-bridge-token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: job.id, provider: 'chatgpt', threadId: '11111111-2222-3333-4444-555555555555', segments: [
      { type: 'text', text: '方案一：' },
      { type: 'image', asset: 0, mime: 'image/png' },
      { type: 'code', language: 'python', text: 'print(1)' },
    ] }),
  });
  assert.equal(result.status, 200);
  await running;
  const [finished] = await settle(app.root);
  assert.equal(finished.status, 'ready');
  assert.equal(finished.delivery, 'sent');
  assert.equal(s.sent.length, 3);
  assert.equal(s.sent[0], '方案一：');
  assert.match(s.sent[1], /^<img src="data:image\/png;base64,/);
  assert.match(s.sent[2], /```python\nprint\(1\)\n```/);
});

test('QQ receives original GIF and PNG bytes and retries unfinished delivery from persisted media',async()=>{
 const app=apply({notifyProgress:false});
 const {port,token}=await bridgeOf(app.root),headers=chatHeaders(token);
 const beat=()=>fetch(`http://127.0.0.1:${port}/state`,{headers});await beat();
 const s=session({elements:[{type:'text',attrs:{content:'create animation'}}]});
 s.send=async content=>{if(content.includes('data:image/gif;'))throw Error('QQ temporarily unavailable');s.sent.push(content);return ['ok'];};
 await dispatch(app,s);
 let job;
 for(let attempt=0;attempt<300&&!job;attempt++){
  job=(await(await beat()).json()).job;if(!job)await new Promise(resolve=>setTimeout(resolve,10));
 }
 assert.ok(job);
 const gif=animatedGif(),png=pngBytes(128);
 for(const [index,bytes]of [gif,png].entries())assert.equal((await fetch(`http://127.0.0.1:${port}/result-asset?id=${job.id}&i=${index}`,
  {method:'POST',headers:{'x-bridge-token':token,'x-bridge-provider':'chatgpt'},body:bytes})).status,200);
 const segments=[{type:'text',text:'两种格式：'},{type:'image',asset:0},{type:'image',asset:1}];
 assert.equal((await fetch(`http://127.0.0.1:${port}/result`,{method:'POST',headers,
  body: JSON.stringify({ id: job.id, provider: 'chatgpt', threadId: THREAD,segments})})).status,200);
 const [failed]=await settle(app.root);assert.equal(failed.delivery,'failed');assert.equal(failed.deliveryCursor,1);
 // Dispose and recreate the plugin; /retry must use saved GIF data, with no model call.
 for(const dispose of app.disposes)dispose();
 const restarted=apply({dataDir:app.root,notifyProgress:false});
 const retry=session({messageId:'gif-retry'});await dispatch(restarted,retry,`/task retry ${job.id}`);
 assert.deepEqual(retry.sent,[`<img src="data:image/gif;base64,${gif.toString('base64')}"/>`,
  `<img src="data:image/png;base64,${png.toString('base64')}"/>`]);
 assert.equal(jobFiles(app.root)[0].delivery,'sent');
});

test('a job handed to the bridge fails cleanly while no browser is connected', async () => {
  const app = apply();
  const s = session({ elements: [{ type: 'text', attrs: { content: '你好' } }] });
  await dispatch(app, s, undefined);
  const [job] = await settle(app.root);
  assert.equal(job.status, 'failed');
  assert.equal(job.errorCode, 'browser_offline');
  // The failure reason is user-facing QQ text and must not leak the old CLI story.
  assert.ok(!/codex/i.test(job.error), job.error);
  assert.ok(s.sent.some(message => /失败/.test(message)));
});

test('the plugin refuses to load without an allowedUsers list', () => {
  const built = harness();
  assert.throws(() => plugin.apply(built.ctx, { dataDir: temp(), webBridgePort: 0 }), /allowedUsers/);
  assert.throws(() => plugin.apply(built.ctx, { allowedUsers: [], dataDir: temp(), webBridgePort: 0 }), /allowedUsers/);
});

const slash = (app, text, options = {}) => dispatch(app, session({ ...options, elements: [{ type: 'text', attrs: { content: text } }] }), text);

test('canonical chat operations share conversation state and ownership checks', async () => {
  const app = apply({ commandPermissions: true });
  assert.match(await slash(app, '/CHAT\tNEW 话题 一'), /已开启：话题 一/);
  const file = path.join(app.root, 'conversations.json'), read = () => JSON.parse(fs.readFileSync(file));
  const first = read().items[0];
  assert.match(await slash(app, '/chat new 第二个'), /已开启：第二个/);
  const second = read().items[1];
  assert.match(await slash(app, '/chat ' + first.id), /已切换：话题 一/);
  assert.match(await slash(app, '/chat'), /话题 一 \[当前\]/);
  assert.match(await slash(app, '/chat ' + first.id, { userId: 'bob' }), /未找到你的会话/);
  assert.match(await slash(app, '/chat close ' + second.id, { userId: 'bob' }), /未找到你的会话/);
  assert.match(await slash(app, '/chat close ' + second.id), /已关闭：第二个/);
  assert.match(await slash(app, '/chat close'), /已关闭：话题 一/);
  assert.deepEqual(jobFiles(app.root), []);
});

test('canonical task commands inspect and replay saved results without generating again', async () => {
  const app = apply({ commandPermissions: true, notifyProgress: false });
  assert.equal(await slash(app, '/task'), '当前会话暂无任务');
  const { port, token } = await bridgeOf(app.root);
  const headers = chatHeaders(token);
  const call = async (route, body) => (await fetch(`http://127.0.0.1:${port}${route}`, {
    headers, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
  })).json();
  await call('/state');
  const s = session({ elements: [{ type: 'text', attrs: { content: '测试任务入口' } }] });
  await dispatch(app, s);
  let pending;
  for (let i = 0; i < 100 && !pending; i++) { pending = (await call('/state')).job; if (!pending) await wait(); }
  assert.ok(pending);
  await call('/result', { id: pending.id, provider: 'chatgpt', threadId: THREAD, segments: [{ type: 'text', text: '网页回答 测试任务入口' }] });
  const [job] = await settle(app.root);
  for (const command of ['/task', '/task ' + job.id])
    assert.match(await slash(app, command), /回复已取回/);
  const retry = session(); await dispatch(app, retry, '/task retry ' + job.id);
  assert.equal(retry.sent.at(-1), '网页回答 测试任务入口');
  assert.equal(jobFiles(app.root).length, 1);
  assert.match(await slash(app, '/task stop ' + job.id), /任务已结束/);
  for (const action of ['', 'stop ', 'retry '])
    assert.equal(await slash(app, '/task ' + action + job.id, { userId: 'bob' }), '未找到你的任务');
});

test('help separates detailed categories and hides compatibility aliases', async () => {
  const app = apply({ commandPermissions: true, adminUsers: ['manager'], groupChat: true });
  const help = await slash(app, '/help 全部');
  assert.equal(help, await slash(app, '/help all'));
  assert.doesNotMatch(help, /\/(?:new|rename|close|status|stop|retry|logs|backend|provider|model|reasoning|admin|groupfriend|preset)\b/);
  const chats = await slash(app, '/help 会话');
  assert.equal(chats, await slash(app, '/help session'));
  for (const action of ['new', 'close']) assert.ok(chats.includes('/chat ' + action));
  assert.doesNotMatch(chats, /\/mode/); assert.match(chats, /\/skill/);
  const tasks = await slash(app, '/help task');
  assert.match(tasks, /\/task stop/); assert.match(tasks, /\/task retry/);
  const management = await slash(app, '/admin', { userId: 'manager' });
  assert.equal(management, await slash(app, '/help 管理', { userId: 'manager' }));
  for (const action of ['provider', 'webmodel', 'reasoning']) assert.ok(management.includes('/admin ' + action));
  assert.doesNotMatch(management, /\/backend/);
  assert.deepEqual(jobFiles(app.root), []);
});

const groupSession = (id, text, fields = {}) => Object.assign(session({ isDirect: false, channelId: 'friend-group', messageId: id,
  elements: [{ type: 'text', attrs: { content: text } }], ...fields }), { selfId: fields.selfId || 'friend-bot', username: fields.username || fields.userId || 'alice',
  ...(fields.event ? { event: fields.event } : {}) });

test('group conversation sharing defaults to independent member conversations', async () => {
  for (const options of [{}, { groupChatShared: false }]) {
    const app = apply({ groupChat: true, ...options });
    const alice = groupSession('a', '', { stripped: { atSelf: true, appel: true } });
    const bob = groupSession('b', '', { userId: 'bob', stripped: { atSelf: true, appel: true } });
    await dispatch(app, alice, '/chat new 甲的话题');
    assert.doesNotMatch(await dispatch(app, bob, '/chat'), /甲的话题/);
    await dispatch(app, bob, '/chat new 乙的话题');
    assert.doesNotMatch(await dispatch(app, alice, '/chat'), /乙的话题/);
    const { items } = JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json')));
    assert.deepEqual(items.map(item => item.owner), ['alice', 'bob']);
    assert.match(await dispatch(app, bob, '/chat ' + items[0].id), /未找到你的会话/);
  }
});

test('group sharing does not enable group access or bypass private permissions', async () => {
  const app = apply({ allowedUsers: ['alice'], groupChatShared: true });
  const group = groupSession('group', '', { userId: 'bob', stripped: { atSelf: true, appel: true } });
  assert.equal(await dispatch(app, group, '/chat new'), undefined);
  assert.equal(await slash(app, '/chat new', { userId: 'bob' }), undefined);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
});

test('shared groups synchronize topic management and isolate other groups, bots and private chats', async () => {
  const app = apply({ groupChat: true, groupChatShared: true });
  const alice = groupSession('a', '', { stripped: { atSelf: true, appel: true }, event: { channel: { name: ' 测试群 ' } } });
  const bob = groupSession('b', '', { userId: 'bob', stripped: { atSelf: true, appel: true } });
  assert.match(await dispatch(app, alice, '/chat new'), /已开启：测试群/);
  const first = JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json'))).items[0];
  assert.match(await dispatch(app, bob, '/chat'), /测试群/);
  for (const fields of [{ channelId: 'other-group' }, { selfId: 'other-bot' }, { isDirect: true }]) {
    const outsider = groupSession('outside', '', { stripped: { atSelf: true, appel: true }, ...fields });
    assert.doesNotMatch(await dispatch(app, outsider, '/chat'), /测试群/);
    assert.match(await dispatch(app, outsider, '/chat ' + first.id), /未找到你的会话/);
  }
  await dispatch(app, bob, '/chat new 第二个话题');
  assert.match(await dispatch(app, alice, '/chat'), /当前：第二个话题/);
  await dispatch(app, alice, '/chat ' + first.id);
  assert.match(await dispatch(app, bob, '/chat'), /当前：测试群/);
  await dispatch(app, bob, '/chat close');
  assert.doesNotMatch(await dispatch(app, alice, '/chat'), /测试群/);
});

test('switching group sharing preserves separate personal and shared topics across restarts', async () => {
  const alice = groupSession('a', '', { stripped: { atSelf: true, appel: true } });
  const bob = groupSession('b', '', { userId: 'bob', stripped: { atSelf: true, appel: true } });
  let app = apply({ groupChat: true });
  await dispatch(app, alice, '/chat new 甲的个人话题');
  await dispatch(app, bob, '/chat new 乙的个人话题');
  const root = app.root;
  const restart = groupChatShared => {
    for (const dispose of app.disposes) dispose();
    app = apply({ dataDir: root, groupChat: true, groupChatShared });
  };
  restart(true);
  assert.match(await dispatch(app, alice, '/chat'), /暂无/);
  await dispatch(app, bob, '/chat new 公共话题');
  const shared = JSON.parse(fs.readFileSync(path.join(root, 'conversations.json'))).items.at(-1);
  restart(true);
  assert.match(await dispatch(app, alice, '/chat'), /当前：公共话题/);
  restart(false);
  assert.match(await dispatch(app, alice, '/chat'), /当前：甲的个人话题/);
  assert.match(await dispatch(app, bob, '/chat'), /当前：乙的个人话题/);
  assert.match(await dispatch(app, alice, '/chat ' + shared.id), /未找到你的会话/);
  restart(true);
  assert.match(await dispatch(app, bob, '/chat'), /当前：公共话题/);
});

test('shared group web task controls work across members and restart', async () => {
  const config = { groupChat: true, groupChatShared: true, notifyProgress: false };
  let app = apply(config);
  const { port, token } = await bridgeOf(app.root);
  const headers = chatHeaders(token);
  const call = async (route, body) => (await fetch(`http://127.0.0.1:${port}${route}`, {
    headers, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
  })).json();
  await call('/state');
  const alice = groupSession('web-share-a', '甲提出的计划', { stripped: { atSelf: true, appel: true } });
  const bob = groupSession('web-share-b', '', { userId: 'bob', stripped: { atSelf: true, appel: true } });
  await dispatch(app, alice);
  let pending;
  for (let i = 0; i < 100 && !pending; i++) { pending = (await call('/state')).job; if (!pending) await wait(); }
  await call('/result', { id: pending.id, provider: 'chatgpt', threadId: THREAD, segments: [{ type: 'text', text: '共享回答' }] });
  const [first] = await settle(app.root);
  assert.match(await dispatch(app, bob, '/task ' + first.id), /回复已取回/);
  await dispatch(app, bob, '/task retry ' + first.id);
  assert.equal(bob.sent.at(-1), '共享回答');
  const outsider = groupSession('outside', '', { channelId: 'other-group', stripped: { atSelf: true, appel: true } });
  assert.match(await dispatch(app, outsider, '/task ' + first.id), /未找到你的任务/);
  for (const dispose of app.disposes) dispose();
  fs.rmSync(path.join(app.root, 'web-bridge-port'));
  app = apply({ ...config, dataDir: app.root });
  assert.match(await dispatch(app, bob, '/task ' + first.id), /回复已取回/);
  await dispatch(app, bob, '/task retry ' + first.id);
  assert.equal(bob.sent.at(-1), '共享回答');
});

test('shared group members can stop the same running web task', async () => {
  const app = apply({ groupChat: true, groupChatShared: true, notifyProgress: false });
  const { port, token } = await bridgeOf(app.root);
  const headers = chatHeaders(token);
  const call = async (route, body) => (await fetch(`http://127.0.0.1:${port}${route}`, {
    headers, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
  })).json();
  await call('/state');
  const alice = groupSession('slow', '慢请求', { stripped: { atSelf: true, appel: true } });
  const bob = groupSession('stop', '', { userId: 'bob', stripped: { atSelf: true, appel: true } });
  await dispatch(app, alice);
  let running;
  for (let i = 0; i < 100 && !running; i++) { running = (await call('/state')).job; if (!running) await wait(); }
  assert.ok(running);
  assert.match(await dispatch(app, bob, '/task'), /网页处理中/);
  assert.match(await dispatch(app, bob, '/task stop'), /已请求停止/);
  await call('/failure', { id: running.id, provider: 'chatgpt', message: '任务已取消' });
  const [job] = await settle(app.root);
  assert.equal(job.status, 'cancelled');
});

test('shared group web turns continue the same thread across members', async () => {
  for (const provider of ['chatgpt', 'gemini', 'deepseek']) {
    const app = apply({ groupChat: true, groupChatShared: true, defaultWebProvider: provider, notifyProgress: false });
    const { port, token } = await bridgeOf(app.root);
    const headers = { 'x-bridge-token': token, 'x-bridge-capabilities': CHAT_CAPS + ',provider-gemini-v1,provider-deepseek-v1', 'Content-Type': 'application/json' };
    const call = async (route, body) => (await fetch(`http://127.0.0.1:${port}${route}`, {
      headers, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
    })).json();
    await call('/state');
    const alice = groupSession('web-a', '第一个问题', { stripped: { atSelf: true, appel: true } });
    const bob = groupSession('web-b', '第二个问题', { userId: 'bob', stripped: { atSelf: true, appel: true } });
    const threadId = provider === 'gemini' ? '0123456789abcdef' : THREAD;
    for (const [index, member] of [alice, bob].entries()) {
      await dispatch(app, member);
      let request;
      for (let i = 0; i < 100 && !request; i++) { request = (await call('/state')).job; if (!request) await wait(); }
      assert.ok(request);
      assert.equal(request.provider, provider);
      assert.equal(request.threadId, index === 0 ? '' : threadId);
      if (index === 0) {
        assert.match(await dispatch(app, bob), /当前会话仍在处理/);
        assert.match(await dispatch(app, bob, '/skill off'), /正在处理任务/);
        assert.match(await dispatch(app, bob, '/chat close'), /仍在处理消息/);
      } else assert.equal(request.text, '第二个问题');
      await call('/result', { id: request.id, provider, threadId, segments: [{ type: 'text', text: '网页回答' + index }] });
      await settle(app.root);
      assert.equal(member.sent.at(-1), '网页回答' + index);
    }
    const jobs = jobFiles(app.root);
    assert.equal(jobs.length, 2);
    assert.equal(jobs[0].sessionId, jobs[1].sessionId);
  }
});

test('shared group settings synchronize skill and reasoning choices', async () => {
  const app = apply({ groupChat: true, groupChatShared: true });
  const alice = groupSession('a', '', { stripped: { atSelf: true, appel: true } });
  const bob = groupSession('b', '', { userId: 'bob', stripped: { atSelf: true, appel: true } });
  await dispatch(app, alice, '/skill summarize-text');
  assert.match(await dispatch(app, bob, '/skill'), /当前技能：summarize-text/);
  await dispatch(app, alice, '/admin reasoning high');
  assert.match(await dispatch(app, bob, '/admin reasoning'), /推理程度：高/);
});

test('command permissions default to user access and deny management commands before any mutation', async () => {
  const app = apply({ commandPermissions: undefined });
  const file = path.join(app.root, 'conversations.json');
  for (const text of ['/admin', '/admin provider', ' /ADMIN\tPROVIDER\tgemini ', '/admin webmodel', '/admin webmodel 4 Hydrogen', '/admin reasoning high'])
    assert.match(await slash(app, text), /需要开发 \/ 管理权限/, text);
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(jobFiles(app.root), []);
  const help = await slash(app, '/help all');
  assert.match(help, /命令权限：普通用户/);
  assert.doesNotMatch(help, /\/provider|\/webmodel|\/model|\/backend|\/reasoning|create|edit|delete/);
  for (const name of ['/bridge.help', '/chat', '/skill', '/task'])
    assert.ok(help.includes(name), name);
  assert.doesNotMatch(help, /\/new|\/rename|\/close|\/status|\/stop|\/retry|\/logs|\/notify|\/groupfriend|\/preset/);
});

test('command permissions allow everyday personal conversations, skills and task controls', async () => {
  const app = apply({ commandPermissions: true, adminUsers: ['manager'], notifyProgress: false });
  assert.match(await slash(app, '/chat new 日常话题'), /已开启/);
  const chat = JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json'))).items[0];
  assert.match(await slash(app, '/chat ' + chat.id), /已切换/);
  assert.match(await slash(app, '/skill summarize-text'), /已选择技能/);
  assert.match(await slash(app, '/skill show'), /主要结论|主要.*结论/);
  assert.match(await slash(app, '/skill'), /当前技能：summarize-text/);
  const { port, token } = await bridgeOf(app.root);
  const headers = chatHeaders(token);
  const call = async (route, body) => (await fetch(`http://127.0.0.1:${port}${route}`, {
    headers, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
  })).json();
  await call('/state');
  const s = session({ messageId: 'user-chat', elements: [{ type: 'text', attrs: { content: '日常提问' } }] });
  await dispatch(app, s);
  let pending;
  for (let i = 0; i < 100 && !pending; i++) { pending = (await call('/state')).job; if (!pending) await wait(); }
  await call('/result', { id: pending.id, provider: 'chatgpt', threadId: THREAD, segments: [{ type: 'text', text: '网页回答 日常提问' }] });
  const [job] = await settle(app.root);
  assert.equal(job.status, 'ready');
  assert.equal(s.sent.at(-1), '网页回答 日常提问');
  assert.match(await slash(app, '/task'), /回复已取回/);
  const retry = session(); await dispatch(app, retry, '/task retry ' + job.id);
  assert.equal(retry.sent.at(-1), '网页回答 日常提问');
  assert.equal(jobFiles(app.root).length, 1);
  assert.match(await slash(app, '/task stop'), /任务已结束/);
  assert.match(await slash(app, '/task ' + job.id, { userId: 'manager' }), /未找到你的任务/);
  assert.match(await slash(app, '/chat ' + chat.id, { userId: 'manager' }), /未找到你的会话/);
  assert.match(await slash(app, '/chat close'), /已关闭/);
});

test('command permissions give managers backend settings without granting access to ordinary users', async () => {
  const app = apply({ commandPermissions: true, adminUsers: ['manager'] });
  const admin = { userId: 'manager' };
  assert.match(await slash(app, '/admin provider gemini', admin), /已切换到 Gemini/);
  assert.match(await slash(app, '/admin webmodel 4 Hydrogen', admin), /Gemini 网页模型已设为/);
  assert.match(await slash(app, '/admin provider chatgpt', admin), /已切换到 ChatGPT/);
  assert.match(await slash(app, '/admin reasoning high', admin), /推理程度已设为：高/);
  const help = await slash(app, '/help all', admin);
  assert.match(help, /命令权限：开发 \/ 管理账号/);
  assert.match(help, /\/admin.*provider/); assert.match(help, /\/admin.*webmodel/);
  assert.deepEqual(jobFiles(app.root), []);
});

test('command permissions protect shared group changes while users can read and continue the conversation', async () => {
  const app = apply({ commandPermissions: true, adminUsers: ['manager'], groupChat: true, groupChatShared: true, notifyProgress: false });
  const manager = groupSession('admin', '', { userId: 'manager', stripped: { atSelf: true, appel: true } });
  const bob = groupSession('user', '大家继续聊', { userId: 'bob', stripped: { atSelf: true, appel: true } });
  await dispatch(app, manager, '/chat new 群共享话题');
  const file = path.join(app.root, 'conversations.json'), before = fs.readFileSync(file, 'utf8');
  const chat = JSON.parse(before).items[0];
  for (const text of ['/chat new', '/chat ' + chat.id, '/chat close', '/task stop',
    '/skill summarize-text', '/skill off', '/skill SHOW summarize-text'])
    assert.match(await dispatch(app, bob, text), /需要开发 \/ 管理权限/, text);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(jobFiles(app.root), []);
  assert.match(await dispatch(app, bob, '/chat'), /群共享话题/);
  assert.match(await dispatch(app, bob, '/skill'), /共享会话的技能由开发\/管理账号选择/);
  assert.match(await dispatch(app, bob, '/skill show summarize-text'), /技能：summarize-text/);
  const help = await dispatch(app, bob, '/help all');
  assert.doesNotMatch(help, /\/new|\/rename|\/close|\/stop|\/provider|\/webmodel|\/model|\/backend|\/reasoning|create|edit|delete/);
  const chatHelp = await dispatch(app, bob, '/help 会话');
  assert.match(chatHelp, /^\/chat：查看本群共享话题列表/m);
  assert.doesNotMatch(chatHelp, /\/chat (?:new|close|\[编号\])/);
  assert.doesNotMatch(await dispatch(app, bob, '/help 任务'), /\/task stop/);
  const { port, token } = await bridgeOf(app.root);
  const headers = chatHeaders(token);
  const call = async (route, body) => (await fetch(`http://127.0.0.1:${port}${route}`, {
    headers, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
  })).json();
  await call('/state');
  await dispatch(app, bob);
  let pending;
  for (let i = 0; i < 100 && !pending; i++) { pending = (await call('/state')).job; if (!pending) await wait(); }
  await call('/result', { id: pending.id, provider: 'chatgpt', threadId: THREAD, segments: [{ type: 'text', text: '网页回答 大家继续聊' }] });
  const [job] = await settle(app.root);
  assert.equal(job.status, 'ready');
  assert.deepEqual(bob.sent, ['网页回答 大家继续聊']);
  assert.match(await dispatch(app, bob, '/task'), /回复已取回/);
  const nativeAdmin = groupSession('native-admin', '', { stripped: { atSelf: true, appel: true }, event: { member: { roles: [{ id: 'admin' }] } } });
  assert.match(await dispatch(app, nativeAdmin, '/admin provider gemini'), /需要开发 \/ 管理权限/);
  assert.match(await dispatch(app, manager, '/chat new 管理员新话题'), /已开启：管理员新话题/);
});

test('command permissions reserve backend connection probes for management accounts', async () => {
  const app = apply({ commandPermissions: true, adminUsers: ['alice'] });
  const bob = { userId: 'bob', channelId: 'bob' };
  assert.equal(await slash(app, '/task', bob), '当前会话暂无任务');
  assert.match(await slash(app, '/admin provider', bob), /需要开发 \/ 管理权限/);
  assert.match(await slash(app, '/task'), /浏览器未连接/);
});

test('command permission changes take effect after reload', async () => {
  let app = apply({ commandPermissions: true, adminUsers: ['alice'] });
  await slash(app, '/admin provider gemini');
  const root = app.root;
  for (const dispose of app.disposes) dispose();
  app = apply({ dataDir: root, commandPermissions: true, adminUsers: [] });
  assert.match(await slash(app, '/admin provider chatgpt'), /需要开发 \/ 管理权限/);
});

test('command permission roles do not widen the private allowlist or group mention gate', async () => {
  const app = apply({ commandPermissions: true, adminUsers: ['manager'], allowedUsers: ['alice'], groupChat: true });
  assert.equal(await slash(app, '/admin provider gemini', { userId: 'manager' }), undefined);
  assert.equal(await slash(app, '/chat new', { userId: 'manager', isDirect: false, stripped: { appel: false } }), undefined);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
  const closed = apply({ commandPermissions: true, adminUsers: ['manager'] });
  assert.equal(await slash(closed, '/admin provider gemini', { userId: 'manager', isDirect: false, stripped: { atSelf: true, appel: true } }), undefined);
});

test('disabling command permissions restores open commands', async () => {
  const app = apply({ commandPermissions: false, adminUsers: ['manager'] });
  assert.match(await slash(app, '/admin provider gemini'), /已切换到 Gemini/);
  assert.match(await slash(app, '/admin webmodel 4 Hydrogen'), /Gemini 网页模型已设为/);
  assert.match(await slash(app, '/help all'), /命令权限：开放模式/);
});

test('daily help lists only common commands and stays local and authorized', async () => {
  const app = apply({ allowedUsers: ['alice'], groupChat: true });
  const help = await slash(app, '/help');
  assert.deepEqual(help.match(/^\/[a-z.]+/gm), ['/bridge.help', '/chat', '/task', '/skill']);
  assert.ok(help.length < 600, 'daily help should fit in one short message');
  const registered = app.stages.filter(s => s.kind === 'command').map(s => s.name);
  assert.deepEqual(registered, ['bridge', 'bridge.help', 'bridge.chat', 'bridge.task',
    'bridge.skill', 'bridge.admin', 'bridge.chat.new', 'bridge.task.stop']);
  assert.equal(await dispatch(app, session(), '/help'), help);
  assert.equal(await slash(app, '/help', { userId: 'bob' }), undefined);
  assert.equal(await slash(app, '/help', { isDirect: false }), undefined);
  assert.equal(await slash(app, '/help', { isDirect: false, stripped: { atSelf: true, appel: true, content: '/help' } }), help);
  assert.deepEqual(jobFiles(app.root), []);
});

test('retired template commands do not appear in help or create sessions and tasks', async () => {
  const app = apply({ groupChat: true }, true);
  for (const options of [{}, { isDirect: false, channelId: 'group', stripped: { atSelf: true, appel: true } }]) {
    const help = await slash(app, '/help all', options);
    assert.doesNotMatch(help, /\/(?:prompt|draw)\b/);
    assert.match(await slash(app, '/prompt 角色海报', options), /没有这个命令：\/prompt/);
    assert.match(await slash(app, '/draw 角色', options), /没有这个命令：\/draw/);
  }
  assert.equal(fs.existsSync(path.join(app.root, 'prompts')), false);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
  assert.deepEqual(jobFiles(app.root), []);
});

test('/help falls back to plain text without qq-button-menu and delegates to optional ctx.qqButtonMenu when installed', async () => {
  const app = apply({ allowedUsers: ['alice'], commandPermissions: true, adminUsers: ['manager'] });
  const direct = session({ messageId: 'private-help' });
  const plainHelp = await dispatch(app, direct, '/help');
  assert.match(plainHelp, /^当前后台：ChatGPT/);
  assert.match(plainHelp, /命令权限：普通用户/);
  const allHelp = await dispatch(app, direct, '/help all');
  assert.match(allHelp, /命令权限：普通用户/);

  // Simulate optional ctx.qqButtonMenu being loaded.
  const delegated = [];
  app.ctx.qqButtonMenu = {
    send: async s => { delegated.push(s.messageId); return true; },
    registerProvider: () => () => {},
  };
  assert.equal(await dispatch(app, direct, '/help'), undefined);
  assert.deepEqual(delegated, ['private-help']);
  // Explicit topic still returns plain text help directly.
  assert.match(await dispatch(app, direct, '/help 会话'), /会话命令：/);
});

for (const [id, label] of [['gemini', 'Gemini'], ['deepseek', 'DeepSeek']]) {
  test(label + ' appears in help, menu and status before the first topic and follows provider changes', async t => {
    const app = harness(), root = temp(), direct = session();
    t.after(() => {
      for (const dispose of app.disposes) dispose();
      fs.rmSync(root, { recursive: true, force: true });
    });
    let menu;
    app.ctx.qqButtonMenu = { registerProvider(provider) { menu = provider; } };
    plugin.apply(app.ctx, { allowedUsers: ['*'], commandPermissions: false, defaultWebProvider: id, dataDir: root, webBridgePort: 0 });
    const { help } = app.ctx.chatgptBridge;
    const check = async expected => {
      const header = new RegExp('^当前后台：' + expected);
      for (const command of ['/bridge.help', '/admin', '/admin provider', '/task']) {
        assert.match(await dispatch(app, direct, command), header, command);
      }
      assert.match(await dispatch(app, direct, '/admin reasoning'), new RegExp('（' + expected + '）'));
      assert.match(help.describe(direct, 'all'), header);
      assert.deepEqual(help.status(direct), { mode: '聊天', role: '开放模式' });
      assert.equal(menu.status(direct).subtitle, expected + ' · 开放模式');
      assert.match(menu.handleSection(direct, 'chat'), header);
    };
    await check(label);
    assert.equal(fs.existsSync(path.join(root, 'conversations.json')), false);
    await dispatch(app, direct, '/admin provider chatgpt');
    await check('ChatGPT');
    assert.match(await dispatch(app, direct, '/admin reasoning high'), /ChatGPT 推理程度已设为：高/);
    assert.deepEqual(jobFiles(root), []);
  });
}

test('chatgptBridge.sendCommandImage uploads bytes cleanly and rejects upload failures', async () => {
  const app = apply({ groupChat: true, allowedUsers: ['alice'] });
  const bytes = visionPng();
  const replies = [];
  let rejectUpload = false;
  const upload = async (channel, body) => {
    assert.ok(['alice', 'friends'].includes(channel));
    assert.equal(body.url, undefined);
    assert.equal(body.file_type, 1);
    assert.equal(body.srv_send_msg, false);
    assert.deepEqual(Buffer.from(body.file_data, 'base64'), bytes);
    if (rejectUpload) throw Error('QQ upload rejected');
    return { file_info: 'uploaded' };
  };
  const submit = async (channel, body) => { replies.push({ channel, body }); return { id: 'sent' }; };
  const bot = { internal: { sendFilePrivate: upload, sendFileGuild: upload, sendPrivateMessage: submit, sendMessage: submit } };
  const direct = Object.assign(session(), { bot });
  await app.ctx.chatgptBridge.sendCommandImage(direct, bytes, 'image/png');
  assert.deepEqual(replies, [
    { channel: 'alice', body: { msg_type: 7, media: { file_info: 'uploaded' }, content: '', msg_id: 'm1', msg_seq: 1 } },
  ]);
  rejectUpload = true;
  await assert.rejects(() => app.ctx.chatgptBridge.sendCommandImage(direct, bytes, 'image/png'), /QQ upload rejected/);
  assert.equal(replies.length, 1);
  assert.deepEqual(jobFiles(app.root), []);
});

test('chatgptBridge.submitImage draws, deduplicates by key, delivers captioned images, and supports /task retry', async () => {
  const app = apply({ groupChat: true, groupChatShared: true, commandPermissions: true });
  const { port, token } = await bridgeOf(app.root);
  const web = (route, init) => fetch(`http://127.0.0.1:${port}${route}`, { ...init, headers: { ...chatHeaders(token), ...init?.headers } });
  await web('/state');
  const replies = [];
  const bot = { internal: {
    sendFileGuild: async () => ({ file_info: 'card-image' }),
    sendMessage: async (channelId, data) => { replies.push({ channelId, ...data }); return { id: 'sent' }; },
  } };
  const msg1 = Object.assign(session({ isDirect: false, channelId: 'target', userId: 'alice', messageId: 'cmd-1', stripped: { atSelf: true, appel: true } }), { bot });
  const msg2 = Object.assign(session({ isDirect: false, channelId: 'target', userId: 'bob', messageId: 'cmd-2', stripped: { atSelf: true, appel: true } }), { bot });
  const id1 = app.ctx.chatgptBridge.submitImage(msg1, {
    key: 'card:1',
    prompt: '生成一张角色写实摄影，扮演《ONE PIECE 航海王》中的「妮可·罗宾」。',
    caption: '妮可·罗宾 · 《ONE PIECE 航海王》',
    publishToGallery: true,
  });
  // Duplicate key returns the existing job ID without enqueueing twice.
  assert.equal(app.ctx.chatgptBridge.submitImage(msg1, {
    key: 'card:1',
    prompt: '重复请求',
    caption: '妮可·罗宾 · 《ONE PIECE 航海王》',
  }), id1);
  assert.equal(app.ctx.chatgptBridge.findImageJob('card:1'), id1);
  const id2 = app.ctx.chatgptBridge.submitImage(msg2, {
    key: 'card:2',
    prompt: '生成一张角色写实摄影，扮演《ONE PIECE 航海王》中的「娜美」。',
    caption: '娜美 · 《ONE PIECE 航海王》',
    publishToGallery: true,
  });
  const jobs = jobFiles(app.root);
  assert.equal(jobs.length, 2);
  const completed = new Set();
  for (let draw = 0; draw < jobs.length; draw++) {
    let remote;
    for (let attempt = 0; attempt < 100 && !remote; attempt++) {
      const candidate = (await (await web('/state')).json()).job;
      if (candidate && !completed.has(candidate.id)) remote = candidate;
      else await wait();
    }
    assert.ok(remote);
    const job = jobs.find(item => item.id === remote.id);
    assert.equal(job.sessionId, undefined);
    assert.equal((await web('/result-asset?id=' + job.id + '&i=0', { method: 'POST', headers: { 'x-bridge-provider': 'chatgpt' }, body: visionPng() })).status, 200);
    assert.equal((await web('/result', { method: 'POST', body: JSON.stringify({ id: job.id, provider: 'chatgpt', threadId: THREAD,
      segments: [{ type: 'image', asset: 0 }] }) })).status, 200);
    completed.add(job.id);
    const index = draw * 2;
    for (let attempt = 0; attempt < 100 && !replies[index + 1]; attempt++) await wait();
    const parts = replies.slice(index, index + 2);
    assert.deepEqual(parts.map(part => part.msg_type), [7, 2]);
    assert.equal(parts[1].msg_seq, parts[0].msg_seq + 1);
    assert.deepEqual(parts[0].media, { file_info: 'card-image' });
    assert.equal(parts[1].markdown.content, `<qqbot-at-user id="${job.owner}" /> ${job.imageCaption}`);
  }
  assert.ok((await settle(app.root)).every(job => job.delivery === 'sent'));
  const replay = { ...msg1, messageId: 'retry-1' };
  assert.equal(await dispatch(app, replay, '/task retry ' + id1), undefined);
  assert.deepEqual(replies.slice(4).map(r => [r.msg_type, r.msg_id]), [[7, 'retry-1'], [2, 'retry-1']]);
  assert.equal(replies.at(-1).markdown.content, '<qqbot-at-user id="alice" /> 妮可·罗宾 · 《ONE PIECE 航海王》');
  assert.equal(id2 !== id1, true);
});

test('chatgptBridge exposes web and help sub-services for decoupled plugins', async () => {
  const app = apply({ allowedUsers: ['alice'], commandPermissions: true, adminUsers: ['manager'] });
  const bridge = app.ctx.chatgptBridge;
  assert.equal(typeof bridge.web.health, 'function');
  assert.equal(typeof bridge.web.hasPendingWork, 'function');
  assert.equal(typeof bridge.web.run, 'function');
  assert.equal(bridge.web.hasPendingWork(), false);
  assert.equal(bridge.web.health().online, false);
  await assert.rejects(() => bridge.web.run({ id: 'x', dir: temp(), provider: 'invalid', input: [{ type: 'text', text: 'hi' }] }), /未知的网页供应商/);
  await assert.rejects(() => bridge.web.run({ id: 'x', dir: temp(), provider: 'gemini', mode: 'work', input: [{ type: 'text', text: 'hi' }] }), /不支持模式/);
  const s = session({ userId: 'alice' });
  assert.deepEqual(bridge.help.status(s), { mode: '聊天', role: '普通用户' });
  assert.ok(bridge.help.sections(s).some(item => item.id === 'chat'));
  assert.match(bridge.help.describe(s, 'all'), /命令权限：普通用户/);
});

test('the retired mode switch no longer appears in help or creates a conversation', async () => {
  const app = apply({ allowedUsers: ['alice'], groupChat: true });
  for (const text of ['/mode', '/mode 工作', '/mode Chat', '/bridge.mode 工作']) {
    assert.match(await slash(app, text), /没有这个命令/);
  }
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
  assert.match(await slash(app, '/help all'), /\/admin.*reasoning/);
  assert.doesNotMatch(await slash(app, '/help all'), /\/mode\b|工作模式|\/backend|\/preset/);
  for (const command of ['/mode 工作', '/admin provider gemini']) {
    assert.equal(await slash(app, command, { userId: 'mallory' }), undefined);
    assert.equal(await slash(app, command, { isDirect: false, stripped: { appel: false, content: command } }), undefined);
  }
  assert.deepEqual(jobFiles(app.root), []);
});

test('slash routing preserves full names, accepts case and whitespace, and rejects extra arguments locally', async () => {
  const app = apply();
  assert.match(await slash(app, '  /CHAT\tNEW\t新 话题  '), /已开启：新 话题/);
  assert.match(await slash(app, '/chat'), /新 话题/);
  assert.match(await slash(app, '/help extra'), /用法：\/bridge\.help/);
  assert.match(await slash(app, '/task one two'), /用法：\/task/);
  assert.match(await slash(app, '/chat one two'), /用法：\/chat/);
  assert.match(await slash(app, '/chat close one two'), /用法：\/chat close/);
  assert.deepEqual(jobFiles(app.root), []);
});

test('removed legacy slash aliases report unknown command without creating jobs or state', async () => {
  const app = apply();
  for (const text of ['/backend web', '/new 旧名称', '/rename 新名称', '/close', '/status', '/stop', '/retry', '/logs off', '/notify', '/notify on', '/bhelp', '/task.retry', '/provider gemini', '/model', '/reasoning high', '/preset list'])
    assert.match(await slash(app, text), /没有这个命令/);
  assert.match(await slash(app, '/chat rename 改名'), /用法：\/chat/);
  assert.match(await slash(app, '/chat use id'), /用法：\/chat/);
  assert.deepEqual(jobFiles(app.root), []);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
});

test('all short commands remain gated by private authorization and group mentions', async () => {
  const app = apply({ allowedUsers: ['alice'], groupChat: true });
  for (const text of ['/help', '/bridge.help', '/chat new', '/chat', '/chat close',
    '/task', '/task stop', '/task retry', '/admin', '/admin provider gemini', '/admin webmodel 4 Hydrogen', '/admin reasoning high',
    '/skill', '/skill show summarize-text', '/skill summarize-text', '/skill off']) {
    assert.equal(await slash(app, text, { userId: 'mallory' }), undefined);
    assert.equal(await slash(app, text, { isDirect: false, channelId: 'group', stripped: { appel: false, content: text } }), undefined);
  }
  assert.deepEqual(jobFiles(app.root), []);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
});
test('/admin reasoning stays local, validates input and follows the selected conversation', async () => {
  const app = apply({ groupChat: true });
  assert.match(await slash(app, '/admin reasoning'), /当前会话推理程度：即时/);
  assert.match(await slash(app, '/admin reasoning wat'), /用法/);
  assert.match(await slash(app, '/admin reasoning high extra'), /用法/);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
  assert.match(await slash(app, '/ADMIN REASONING 高'), /已设为：高/);
  const first = JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json'))).items[0];
  assert.equal(first.contexts.chat.reasoningEffort, 'high');
  assert.match(await slash(app, '/admin reasoning', { userId: 'bob' }), /当前会话推理程度：即时/);
  assert.match(await slash(app, '/admin reasoning', { isDirect: false, channelId: 'group', stripped: { atSelf: true, appel: true } }), /当前会话推理程度：即时/);
  await slash(app, '/chat new second');
  assert.match(await slash(app, '/admin reasoning'), /当前会话推理程度：高/);
  await slash(app, `/chat ${first.id}`);
  assert.match(await slash(app, '/admin reasoning'), /当前会话推理程度：高/);
  assert.match(await slash(app, '/admin reasoning default'), /跟随网页/);
  assert.deepEqual(jobFiles(app.root), []);
});

test('ChatGPT follows the page only after explicit opt-out, including after reload and /chat new', async () => {
  const app = apply();
  assert.match(await slash(app, '/admin webmodel'), /默认.*即时/);
  assert.match(await slash(app, '/admin webmodel GPT-6.3 Astra'), /请先用 \/admin reasoning/);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
  await slash(app, '/admin reasoning default');
  await slash(app, '/chat new 延续设置');
  for (const dispose of app.disposes) dispose();
  const restored = apply({ dataDir: app.root });
  assert.match(await slash(restored, '/admin reasoning'), /当前会话推理程度：跟随网页/);
  const { port, token } = await bridgeOf(restored.root);
  const headers = chatHeaders(token);
  const poll = async () => (await (await fetch(`http://127.0.0.1:${port}/state`, { headers })).json()).job;
  await poll();
  await dispatch(restored, session({ elements: [{ type: 'text', attrs: { content: '使用当前选项' } }] }));
  await wait();
  const pending = await poll();
  assert.ok(pending);
  assert.equal(pending.reasoningEffort, undefined);
  assert.equal(pending.webModel, undefined);
  await fetch(`http://127.0.0.1:${port}/result`, { method: 'POST', headers,
    body: JSON.stringify({ provider: 'chatgpt', id: pending.id, threadId: THREAD, segments: [{ type: 'text', text: 'ok' }] }) });
  await settle(restored.root);
});

test('ChatGPT model and effort reach the extension together and Instant clears the pin for future chats', async () => {
  const app = apply();
  const { port, token } = await bridgeOf(app.root);
  const headers = chatHeaders(token);
  const poll = async () => (await (await fetch(`http://127.0.0.1:${port}/state`, { headers })).json()).job;
  await poll();
  assert.match(await slash(app, '/admin reasoning 最高'), /已设为：最高/);
  assert.match(await slash(app, '/admin webmodel GPT-6.3 Astra'), /已设为：GPT-6.3 Astra/);
  await slash(app, '/admin provider gemini');
  assert.doesNotMatch(await slash(app, '/admin webmodel'), /Astra/);
  await slash(app, '/admin provider chatgpt');
  await slash(app, '/chat new 继承');
  assert.match(await slash(app, '/admin webmodel'), /GPT-6.3 Astra/);
  await dispatch(app, session({ elements: [{ type: 'text', attrs: { content: 'hello' } }] }));
  await wait();
  const pending = await poll();
  assert.equal(pending.webModel, 'GPT-6.3 Astra');
  assert.equal(pending.reasoningEffort, 'max');
  assert.match(await slash(app, '/admin reasoning 即时'), /默认.*即时/);
  assert.doesNotMatch(await slash(app, '/admin webmodel'), /Astra/);
  assert.deepEqual(await poll(), pending);
  await fetch(`http://127.0.0.1:${port}/result`, { method: 'POST', headers,
    body: JSON.stringify({ provider: 'chatgpt', id: pending.id, threadId: THREAD, segments: [{ type: 'text', text: 'ok' }] }) });
  await settle(app.root);
  await slash(app, '/admin reasoning default');
  assert.match(await slash(app, '/admin webmodel'), /当前 ChatGPT 网页模型：跟随网页/);
});

test('/admin reasoning changes only future jobs and the snapshot reaches the browser bridge', async () => {
  const app = apply({ notifyProgress: false });
  const { port, token } = await bridgeOf(app.root);
  const headers = chatHeaders(token);
  const state = async () => (await (await fetch(`http://127.0.0.1:${port}/state`, { headers })).json()).job;
  await state();
  await slash(app, '/admin reasoning medium');
  const s = session({ elements: [{ type: 'text', attrs: { content: 'hello' } }] });
  await dispatch(app, s); await wait();
  const first = await state();
  assert.equal(first.reasoningEffort, 'medium');
  await slash(app, '/admin reasoning xhigh');
  assert.equal((await state()).reasoningEffort, 'medium');
  assert.match(await slash(app, '/task'), /推理程度：中/);
  await fetch(`http://127.0.0.1:${port}/failure`, { method: 'POST', headers,
    body: JSON.stringify({ id: first.id, provider: 'chatgpt', message: '网页推理程度测试结束' }) });
  await settle(app.root); await wait();
  s.messageId = 'm2';
  await dispatch(app, s); await wait();
  const second = await state();
  assert.equal(second.reasoningEffort, 'xhigh');
  assert.equal(jobFiles(app.root).find(j => j.id === second.id).reasoningEffort, 'xhigh');
  await fetch(`http://127.0.0.1:${port}/failure`, { method: 'POST', headers,
    body: JSON.stringify({ id: second.id, provider: 'chatgpt', message: '网页推理程度测试结束' }) });
  await settle(app.root);
});

test('a migrated numeric tier blocks generation until a named effort is set', async () => {
  const root = temp(), id = '12345678';
  fs.writeFileSync(path.join(root, 'conversations.json'), JSON.stringify({ version: 2,
    items: [{ owner: 'alice', chat: 'qq:alice', id, name: '旧会话', mode: 'work',
      contexts: { chat: { webThreadId: THREAD }, work: { skill: 'summarize-text', reasoningEffort: 'tier-4' } } }],
    current: { '["alice","qq:alice"]': id } }));
  const app = apply({ dataDir: root, notifyProgress: false });
  assert.match(await slash(app, '/admin reasoning'), /旧.*4.*重新选择/);
  assert.match(await slash(app, '/chat'), /旧聊天/);
  assert.match(await slash(app, '继续'), /旧数字档位.*重新选择/);
  assert.match(await slash(app, '/admin reasoning 4'), /用法/);
  assert.match(await slash(app, '/admin reasoning high'), /已设为：高/);
  const data = JSON.parse(fs.readFileSync(path.join(root, 'conversations.json')));
  assert.equal(data.version, 3);
  assert.equal(data.items[0].contexts.chat.skill, 'summarize-text');
  assert.equal(data.items[0].contexts.chat.reasoningEffort, 'high');
  assert.equal(data.items[1].contexts.chat.webThreadId, THREAD);
  assert.deepEqual(jobFiles(root), []);
});

test('bare words and image captions are forwarded; unknown slash commands return local help', async () => {
  const app = apply({ notifyProgress: false });
  for (const text of ['new', 'stop', 'status', '桥接状态正常吗？']) {
    await slash(app, text, { messageId: text });
    await settle(app.root);
  }
  const s = session({ messageId: 'caption', elements: [
    { type: 'text', attrs: { content: '/task stop' } }, { type: 'img', attrs: { src: png() } },
  ] });
  assert.match(await dispatch(app, s, '/task stop'), /未提交网页/);
  assert.equal(jobFiles(app.root).length, 4);
  s.elements[0].attrs.content = '解释这张图片';
  await dispatch(app, s);
  await settle(app.root);
  const jobs = jobFiles(app.root);
  assert.equal(jobs.length, 5);
  assert.match(await slash(app, '/stopping'), /没有这个命令.*\/bridge\.help/);
  assert.equal(jobFiles(app.root).length, 5);
  assert.deepEqual(jobs.find(j => j.messageId === 'caption').input.map(s => s.type), ['text', 'image']);
  assert.equal(jobs.find(j => j.messageId === 'caption').input[0].text, '解释这张图片');
});

test('receipts and progress are silent by default and obey notifyProgress', async () => {
  const dataDir = temp();
  const legacyFile = path.join(dataDir, 'preferences.json');
  const legacyPreferences = JSON.stringify({ [JSON.stringify(['alice', 'qq:alice'])]: true });
  fs.writeFileSync(legacyFile, legacyPreferences);
  const app = apply({ dataDir });
  const { port, token } = await bridgeOf(app.root);
  const beat = () => fetch(`http://127.0.0.1:${port}/state`, { headers: chatHeaders(token) });
  await beat();
  const s = session({ elements: [{ type: 'text', attrs: { content: '你好' } }] });
  await dispatch(app, s);
  assert.deepEqual(s.sent, []);
  let job;
  for (let attempt = 0; attempt < 300 && !job; attempt++) {
    job = (await (await beat()).json()).job;
    if (!job) await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(job);
  assert.equal(app.timers.some(t => t.ms === 10000), false);
  const response = await fetch(`http://127.0.0.1:${port}/result`, {
    method: 'POST', headers: { 'x-bridge-token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: job.id, provider: 'chatgpt', threadId: THREAD, segments: [{ type: 'text', text: '最终结果' }] }),
  });
  assert.equal(response.status, 200);
  await settle(app.root);
  assert.equal(s.sent.at(-1), '最终结果');
  assert.equal(await dispatch(app, s), undefined, 'duplicate deliveries stay silent');
  assert.equal(fs.readFileSync(legacyFile, 'utf8'), legacyPreferences);

  const loud = apply({ notifyProgress: true });
  const loudBridge = await bridgeOf(loud.root);
  const loudBeat = () => fetch(`http://127.0.0.1:${loudBridge.port}/state`, { headers: chatHeaders(loudBridge.token) });
  await loudBeat();
  const s2 = session({ elements: [{ type: 'text', attrs: { content: '你好' } }] });
  await dispatch(loud, s2);
  let job2;
  for (let attempt = 0; attempt < 300 && !job2; attempt++) {
    job2 = (await (await loudBeat()).json()).job;
    if (!job2) await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.ok(job2);
  assert.deepEqual(s2.sent, [`已接收 ${job2.id}。`]);
  const [{ startedAt: started2 }] = jobFiles(loud.root);
  const now = Date.now;
  let elapsed = 59999;
  Date.now = () => started2 + elapsed;
  try {
    const tick2 = loud.timers.find(t => t.ms === 10000).fn;
    await tick2();
    assert.deepEqual(s2.sent, [`已接收 ${job2.id}。`]);
    elapsed = 60000;
    await tick2();
    await tick2();
    assert.deepEqual(s2.sent, [`已接收 ${job2.id}。`, `任务 ${job2.id} 仍在处理。`]);
  } finally { Date.now = now; }
  const done2 = await fetch(`http://127.0.0.1:${loudBridge.port}/result`, {
    method: 'POST', headers: { 'x-bridge-token': loudBridge.token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: job2.id, provider: 'chatgpt', threadId: THREAD, segments: [{ type: 'text', text: '完成' }] }),
  });
  assert.equal(done2.status, 200);
  await settle(loud.root);
  assert.equal(s2.sent.at(-1), '完成');
});

test('the default notification setting still reports terminal failures', async () => {
  const app = apply();
  const s = session({ elements: [{ type: 'text', attrs: { content: '你好' } }] });
  await dispatch(app, s);
  await settle(app.root);
  assert.equal(s.sent.length, 1);
  assert.match(s.sent[0], /失败/);
});

test('different QQ topics generate on three providers while ChatGPT topics stay ordered', async () => {
  const app = apply();
  const { port, token } = await bridgeOf(app.root);
  const base = `http://127.0.0.1:${port}`;
  const headers = { 'x-bridge-token': token, 'Content-Type': 'application/json',
    'x-bridge-capabilities': CHAT_CAPS + ',parallel-providers-v1,provider-gemini-v1,provider-deepseek-v1' };
  const state = async () => (await (await fetch(base + '/state', { headers })).json()).jobs;
  const post = (route, body) => fetch(base + route, { method: 'POST', headers, body: JSON.stringify(body) });
  const waitForJobs = async expected => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const jobs = await state();
      if (jobs.length === expected.length && expected.every(text => jobs.some(job => job.text === text))) return jobs;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail('unexpected jobs in the browser bridge');
  };
  const ask = async (provider, text) => {
    const origin = session({ messageId: text, elements: [{ type: 'text', attrs: { content: text } }] });
    assert.match(await slash(app, '/chat new ' + text), /已开启/);
    assert.match(await slash(app, '/admin provider ' + provider), /已切换|已设为/);
    assert.equal(await dispatch(app, origin), undefined);
    return origin;
  };
  await state();
  const origins = {
    chatgpt: await ask('chatgpt', 'first-chatgpt'),
    gemini: await ask('gemini', 'first-gemini'),
    deepseek: await ask('deepseek', 'first-deepseek'),
    next: await ask('chatgpt', 'next-chatgpt'),
  };
  const running = Object.fromEntries((await waitForJobs(['first-chatgpt', 'first-gemini', 'first-deepseek']))
    .map(job => [job.provider, job]));
  assert.equal(jobFiles(app.root).find(job => job.messageId === 'next-chatgpt').status, 'queued');
  assert.match(await slash(app, '/task stop ' + running.deepseek.id), /已请求停止/);
  const stopping = await waitForJobs(['first-chatgpt', 'first-gemini', 'first-deepseek']);
  assert.deepEqual(stopping.filter(job => job.cancelled).map(job => job.provider), ['deepseek']);
  assert.equal((await post('/failure', { id: running.deepseek.id, provider: 'deepseek', message: '任务已取消' })).status, 200);
  const answer = (job, threadId) => post('/result', {
    id: job.id, provider: job.provider, threadId, segments: [{ type: 'text', text: job.text + '-reply' }],
  });
  assert.equal((await answer(running.gemini, '0123456789abcdef')).status, 200);
  assert.equal((await answer(running.chatgpt, THREAD)).status, 200);
  const [next] = await waitForJobs(['next-chatgpt']);
  assert.equal((await answer(next, '22222222-2222-4444-8444-222222222222')).status, 200);
  await settle(app.root);
  assert.deepEqual(origins.chatgpt.sent, ['first-chatgpt-reply']);
  assert.deepEqual(origins.gemini.sent, ['first-gemini-reply']);
  assert.deepEqual(origins.deepseek.sent, []);
  assert.deepEqual(origins.next.sent, ['next-chatgpt-reply']);
  assert.equal(jobFiles(app.root).find(job => job.id === running.deepseek.id).status, 'cancelled');
});

test('invalid new name leaves the current conversation unchanged', async () => {
  const app = apply();
  await dispatch(app, session(), '/chat new 原会话');
  assert.match(await dispatch(app, session(), `/chat new ${'长'.repeat(41)}`), /最多 40 字/);
  const data = JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json'), 'utf8'));
  assert.equal(data.items.length, 1);
  assert.equal(data.items[0].closed, undefined);
  assert.equal(Object.values(data.current)[0], data.items[0].id);
});

for (const age of [260000, 310000]) {
  test(`terminal failures are attempted even after ${age / 1000} seconds, including silent mode`, async () => {
    const app = apply({ notifyProgress: false });
    const s = session({ elements: [{ type: 'text', attrs: { content: '你好' } }] });
    s.timestamp = Date.now() - age;
    await dispatch(app, s);
    const [job] = await settle(app.root);
    assert.equal(job.feedbackDelivery, 'sent');
    assert.equal(s.sent.length, 1);
    assert.match(s.sent[0], /失败/);
  });
}

test('failed QQ feedback is persisted instead of silently skipped', async () => {
  const app = apply({ notifyProgress: false });
  const s = session({ elements: [{ type: 'text', attrs: { content: '你好' } }] });
  s.timestamp = Date.now() - 310000;
  s.send = async () => { throw Error('reply expired'); };
  await dispatch(app, s);
  const [job] = await settle(app.root);
  assert.equal(job.feedbackDelivery, 'failed');
  assert.equal(job.deliveryError, 'reply expired');
});

test('queue waiting consumes the QQ reply budget before browser timeout', async () => {
  const app = apply({ notifyProgress: false });
  const { port, token } = await bridgeOf(app.root);
  const headers = chatHeaders(token);
  const beat = async () => (await fetch(`http://127.0.0.1:${port}/state`, { headers })).json();
  await beat();
  const s = session({ elements: [{ type: 'text', attrs: { content: '你好' } }] });
  s.timestamp = Date.now() - 270000;
  await dispatch(app, s);
  const [done] = await settle(app.root);
  assert.equal((await beat()).job, null, 'expired jobs must never reach the browser');
  assert.equal(done.status, 'failed');
  assert.equal(done.errorCode, 'reply_expired');
  assert.equal(done.feedbackDelivery, 'sent');
  assert.match(s.sent[0], /未提交网页/);
});

test('quote text and images enter the normal validated pipeline', async () => {
  const app = apply();
  const s = session({ elements: [{ type: 'text', attrs: { content: '把引用图片改成蓝色' } }] });
  s.quote = { elements: [{ type: 'text', attrs: { content: '原图说明' } }, { type: 'img', attrs: { src: png() } }] };
  await dispatch(app, s);
  const [job] = jobFiles(app.root);
  assert.match(job.input.filter(s => s.type === 'text').map(s => s.text).join('\n'), /原图说明[\s\S]*本次消息[\s\S]*改成蓝色/);
  const image = job.input.find(s => s.type === 'image');
  assert.ok(fs.existsSync(path.join(job.dir, image.file)));
});

test('quoting a QQ group image file validates and queues its original bytes', async () => {
  const app = apply({ groupChat: true });
  const s = session({ isDirect: false, channelId: 'group', stripped: { atSelf: true, appel: true },
    elements: [{ type: 'text', attrs: { content: '看一下这张图' } }] });
  const fileQuote = bytes => ({ elements: [{ type: 'file', attrs: {
    filename: '参考图.PNG', src: 'data:application/octet-stream;base64,' + bytes.toString('base64'),
  } }] });
  s.quote = fileQuote(Buffer.alloc(64));
  assert.match(await dispatch(app, s), /不支持的图片格式/);
  assert.deepEqual(jobFiles(app.root), []);

  const bytes = visionPng({ width: 32, height: 24 });
  s.quote = fileQuote(bytes);
  await dispatch(app, s);
  const [job] = jobFiles(app.root);
  const images = job.input.filter(segment => segment.type === 'image');
  assert.equal(images.length, 1);
  assert.equal(images[0].mime, 'image/png');
  assert.deepEqual(fs.readFileSync(path.join(job.dir, images[0].file)), bytes);
});

test('unavailable quotes and unsafe quoted images are reported without enqueueing', async () => {
  const app = apply();
  const s = session({ elements: [{ type: 'text', attrs: { content: '解释一下' } }] });
  s.quote = { id: 'missing' };
  assert.match(await dispatch(app, s), /无法读取被引用消息/);
  s.quote = { elements: [{ type: 'img', attrs: { src: 'file:///secret.png' } }] };
  assert.match(await dispatch(app, s), /仅支持下载 http/);
  assert.deepEqual(jobFiles(app.root), []);
});

test('quoted content shares input limits and never becomes a management command', async () => {
  const app = apply();
  const s = session({ elements: [{ type: 'text', attrs: { content: '解释一下' } }] });
  s.quote = { elements: [{ type: 'text', attrs: { content: 'x'.repeat(1500) } }] };
  assert.match(await dispatch(app, s), /文字最多/);
  s.quote = { elements: Array.from({ length: 3 }, () => ({ type: 'img', attrs: { src: png() } })) };
  assert.match(await dispatch(app, s), /最多发送 2 张/);
  s.quote = { elements: [{ type: 'text', attrs: { content: '/chat new 不会被执行' } }] };
  await dispatch(app, s);
  assert.equal(jobFiles(app.root).length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json'))).items.length, 1);
});


test('partial QQ delivery resumes at the first unconfirmed segment across repeated commands', async()=>{
 const app=apply({notifyProgress:false,maxTextChars:20});
 const {port,token}=await bridgeOf(app.root);
 const headers=chatHeaders(token);
 await fetch(`http://127.0.0.1:${port}/state`,{headers});
 const s=session({elements:[{type:'text',attrs:{content:'hello'}}]});
 let sends=0;
 s.send=async content=>{if(++sends===2)throw Error('platform rejected');s.sent.push(content);return ['ok'];};
 await dispatch(app,s);
 const [job]=jobFiles(app.root);
 await fetch(`http://127.0.0.1:${port}/result`,{method:'POST',headers,body: JSON.stringify({ id: job.id, provider: 'chatgpt', threadId: THREAD,segments:[{type:'text',text:'a'.repeat(20)+'b'.repeat(20)+'c'.repeat(20)}]})});
 await settle(app.root);await wait();
 const [failed]=jobFiles(app.root);
 assert.equal(failed.delivery,'failed');assert.equal(failed.deliveryCursor,1);
 const retry=session({messageId:'retry'});
 await dispatch(app,retry,`/task retry ${job.id}`);
 assert.deepEqual(retry.sent,['b'.repeat(20),'c'.repeat(20)]);
 assert.equal(jobFiles(app.root)[0].delivery,'sent');
 const replay=session({messageId:'replay'});
 await dispatch(app,replay,`/task retry ${job.id}`);
 assert.deepEqual(replay.sent,['a'.repeat(20),'b'.repeat(20),'c'.repeat(20)]);
});

test('disposing the plugin stops after the in-flight QQ segment and retains the replay cursor',async()=>{
 const app=apply({notifyProgress:false,maxTextChars:20});
 const {port,token}=await bridgeOf(app.root),headers=chatHeaders(token);
 await fetch(`http://127.0.0.1:${port}/state`,{headers});
 const s=session({elements:[{type:'text',attrs:{content:'hello'}}]});
 s.send=async content=>{s.sent.push(content);if(s.sent.length===1)for(const dispose of app.disposes)dispose();return ['ok'];};
 await dispatch(app,s);const [job]=jobFiles(app.root);
 await fetch(`http://127.0.0.1:${port}/result`,{method:'POST',headers,
  body: JSON.stringify({ id: job.id, provider: 'chatgpt', threadId: THREAD,segments:[{type:'text',text:'a'.repeat(20)+'b'.repeat(20)+'c'.repeat(20)}]})});
 await settle(app.root);await wait();
 assert.deepEqual(s.sent,['a'.repeat(20)]);
 const [done]=jobFiles(app.root);assert.equal(done.deliveryCursor,1);assert.equal(done.delivery,'failed');
});

test('a stuck QQ acknowledgement times out and the job still reaches the browser', async()=>{
 const app=apply({notifyProgress:true,sendTimeoutMs:15});
 const {port,token}=await bridgeOf(app.root);
 const headers=chatHeaders(token);
 await fetch(`http://127.0.0.1:${port}/state`,{headers});
 const s=session({elements:[{type:'text',attrs:{content:'hello'}}]});
 s.send=()=>new Promise(()=>{});
 await dispatch(app,s);
 await wait();
 const remote=await(await fetch(`http://127.0.0.1:${port}/state`,{headers})).json();
 assert.ok(remote.job);
 await fetch(`http://127.0.0.1:${port}/failure`,{method:'POST',headers,body: JSON.stringify({ id: remote.job.id, provider: 'chatgpt', message:'页面加载失败'})});
 // Both the acceptance acknowledgement and failure feedback can time out.
 // Wait for the persisted receipt, not a fixed number of timer turns on CI.
 const [failed]=await settle(app.root);
 assert.equal(failed.feedbackDelivery,'failed');
});

test('GIF upload confirmation can outlast the text budget without a false failed delivery',async()=>{
 const app=apply({notifyProgress:false,sendTimeoutMs:15,mediaSendTimeoutMs:100});
 const {port,token}=await bridgeOf(app.root),headers=chatHeaders(token);
 await fetch(`http://127.0.0.1:${port}/state`,{headers});
 const s=session({elements:[{type:'text',attrs:{content:'send GIF'}}]});
 s.send=async content=>{
  if(content.includes('data:image/gif;'))await new Promise(resolve=>setTimeout(resolve,45));
  s.sent.push(content);return ['ok'];
 };
 await dispatch(app,s);const [job]=jobFiles(app.root);
 assert.equal((await fetch(`http://127.0.0.1:${port}/result-asset?id=${job.id}&i=0`,{
  method:'POST',headers:{...headers,'x-bridge-provider':'chatgpt'},body:animatedGif(),
 })).status,200);
 assert.equal((await fetch(`http://127.0.0.1:${port}/result`,{method:'POST',headers,
  body: JSON.stringify({ id: job.id, provider: 'chatgpt', threadId: THREAD,segments:[{type:'image',asset:0}]}),
 })).status,200);
 const [done]=await settle(app.root);assert.equal(done.delivery,'sent');assert.equal(done.deliveryCursor,1);
 assert.ok(s.sent.some(content=>content.startsWith('<img src="data:image/gif;')));
 assert.ok(!s.sent.some(content=>content.includes('发送失败')));
});


test('invalid numeric limits fail before a server is started',()=>{
 for(const config of [{maxTextChars:-1},{maxTextChars:1},{replyTimeoutMs:Infinity},{sendTimeoutMs:NaN},{maxInputImages:1.5}])
  assert.throws(()=>apply(config),/必须是/);
});

test('/task reports the loaded version without creating a job or browser heartbeat', async()=>{
 const app=apply();
 const s=session();
 const message=await dispatch(app,s,'/task');
 assert.match(message,new RegExp(require('../package.json').version.replaceAll('.', '\\.')));
 assert.match(message,/浏览器未连接/);
 assert.deepEqual(jobFiles(app.root),[]);
 const {port,token}=await bridgeOf(app.root);
 const health=await(await fetch(`http://127.0.0.1:${port}/health`,{headers:{'x-bridge-token':token}})).json();
 assert.equal(health.online,false);
 assert.equal(health.busy,false);
});

test('session list, selection and closure stay local and enforce ownership', async () => {
  const app = apply({ notifyProgress: false });
  const s = session();
  await dispatch(app, s, '/chat new first');
  const first = JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json'))).items[0].id;
  await dispatch(app, s, '/chat new second');
  assert.match(await dispatch(app, s, `/chat ${first}`), /已切换：first/);
  assert.match(await dispatch(app, s, '/chat'), new RegExp(first + ' first \\[当前\\]'));
  s.elements = [{ type: 'text', attrs: { content: 'history entry' } }];
  await dispatch(app, s);
  const [job] = await settle(app.root);
  assert.match(await dispatch(app, s, `/task ${job.id}`), /处理失败/);
  const other = session({ userId: 'bob', channelId: 'alice' });
  for (const command of [`/chat ${first}`, `/chat close ${first}`])
    assert.match(await dispatch(app, other, command), /未找到你的会话/);
  assert.equal(await dispatch(app, other, `/task ${job.id}`), '未找到你的任务');
  assert.match(await dispatch(app, s, `/chat close ${first}`), /已关闭：first/);
  assert.match(await dispatch(app, s, `/task retry ${job.id}`), /处理失败/);
  assert.equal(jobFiles(app.root).length, 1, 'management commands must not reach ChatGPT');
});

test('status and cancellation commands operate on the owned running job and await browser acknowledgement', async()=>{
 const app=apply({notifyProgress:false});const {port,token}=await bridgeOf(app.root);
 const headers=chatHeaders(token);
 const state=async()=> (await fetch(`http://127.0.0.1:${port}/state`,{headers})).json();
 await state();const s=session({elements:[{type:'text',attrs:{content:'running'}}]});
 await dispatch(app,s);await wait();
 const {job}=await state();
 assert.match(await dispatch(app,s,'/task'),/ChatGPT 网页处理中，/);
 assert.match(await dispatch(app,s,'/chat close'),/仍在处理消息/);
 assert.equal(await dispatch(app,session({userId:'bob'}),`/task stop ${job.id}`),'未找到你的任务');
 assert.match(await dispatch(app,s,'/task stop'),/已请求停止/);
 assert.equal((await state()).job.cancelled,true);
 await fetch(`http://127.0.0.1:${port}/failure`,{method:'POST',headers,body: JSON.stringify({id:job.id,provider:'chatgpt',message:'任务已取消'})});
 const [ended]=await settle(app.root);assert.equal(ended.status,'cancelled');
 assert.match(await dispatch(app,s,'/task stop'),/已结束/);
});

test('enabling and disabling a skill preserves the current ChatGPT thread and model across restart', async () => {
  let app = apply({ notifyProgress: false });
  const webTurn = async (text, expectedThread, skill) => {
    const { port, token } = await bridgeOf(app.root);
    const call = async (route, body) => (await fetch(`http://127.0.0.1:${port}` + route, {
      method: body ? 'POST' : 'GET', headers: chatHeaders(token), body: body ? JSON.stringify(body) : undefined,
    })).json();
    await call('/state');
    const s = session({ messageId: text, elements: [{ type: 'text', attrs: { content: text } }] });
    assert.equal(await dispatch(app, s), undefined);
    let job;
    for (let i = 0; i < 100 && !job; i++) { job = (await call('/state')).job; if (!job) await wait(); }
    assert.ok(job); assert.equal(job.mode, 'chat'); assert.equal(job.threadId, expectedThread);
    assert.equal(job.text, text); assert.equal(job.skill?.name, skill);
    assert.equal(job.reasoningEffort, 'high'); assert.equal(job.webModel, 'GPT-6.3 Astra');
    assert.match(await slash(app, '/skill summarize-text'), /正在处理任务/);
    await call('/result', { id: job.id, provider: 'chatgpt', threadId: THREAD, segments: [{ type: 'text', text: 'ok' }] });
    await settle(app.root); assert.deepEqual(s.sent, ['ok']);
  };
  await slash(app, '/admin reasoning high');
  await slash(app, '/admin webmodel GPT-6.3 Astra');
  await webTurn('first', '');
  await slash(app, '/skill summarize-text');
  await webTurn('second', THREAD, 'summarize-text');
  const root = app.root; for (const dispose of app.disposes) dispose();
  fs.rmSync(path.join(root, 'web-bridge-port'));
  app = apply({ dataDir: root, notifyProgress: false });
  await webTurn('third', THREAD, 'summarize-text');
  await slash(app, '/skill off');
  await webTurn('fourth', THREAD);
  const { items } = JSON.parse(fs.readFileSync(path.join(root, 'conversations.json')));
  assert.equal(items.length, 1);
  assert.ok(jobFiles(root).every(job => job.sessionId === items[0].id));
  assert.equal(items[0].contexts.chat.webThreadId, THREAD);
  assert.equal(items[0].contexts.chat.skill, undefined);
});

for (const provider of ['gemini', 'deepseek']) test(provider + ' cannot activate a ChatGPT skill or leak its selection', async () => {
  const app = apply({ defaultWebProvider: provider });
  assert.match(await slash(app, '/skill summarize-text'), /仅适用于 ChatGPT/);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
  await slash(app, '/admin provider chatgpt');
  await slash(app, '/skill summarize-text');
  await slash(app, '/admin provider ' + provider);
  for (const command of ['/chat', '/task', '/skill off']) assert.doesNotMatch(await slash(app, command), /summarize-text/);
  assert.match(await slash(app, '/admin provider'), new RegExp(provider));
  await slash(app, '/admin provider chatgpt');
  assert.match(await slash(app, '/skill'), /当前技能：summarize-text/);
  assert.deepEqual(jobFiles(app.root), []);
});

test('image preparation holds only the current owner’s conversation busy', async () => {
  const { createBot } = require('../src/app/bot.cjs');
  const { Conversations } = require('../src/core/conversations.cjs');
  const { normalizeConfig } = require('../src/core/config.cjs');
  const { downloadImage } = require('../src/lib/image.cjs');
  const root = temp(), file = path.join(root, 'conversations.json');
  const id = '01234567';
  fs.writeFileSync(file, JSON.stringify({ version: 2,
    items: ['alice', 'bob'].map(owner => ({ owner, chat: 'qq:' + owner, id, name: owner, mode: 'chat', contexts: { chat: {}, work: {} } })),
    current: { '["alice","qq:alice"]': id, '["bob","qq:bob"]': id } }));
  const chats = new Conversations(file);
  const config = normalizeConfig({ allowedUsers: ['alice'], dataDir: root, notifyProgress: false }, root);
  let release; const gate = new Promise(resolve => { release = resolve; });
  const bot = createBot(config, { chats, skills: {},
    ...require('./helpers/adapters.cjs').adapters({ chats, config, web: { run: async () => { throw Error('offline'); }, close: () => {} } }), logger: { warn: () => {} },
    imageLoader: async (...args) => { await gate; return downloadImage(...args); } });
  const s = session({ messageId: 'preparing', elements: [{ type: 'img', attrs: { src: png() } }] });
  try {
    const pending = bot.forward(s);
    assert.equal(bot.busy(bot.currentChat(s).id), true);
    assert.equal(bot.busy(bot.currentChat(s)), true);
    const other = session({ userId: 'bob', channelId: 'bob' });
    assert.equal(bot.busy(bot.currentChat(other)), false);
    release(); await pending; await settle(root);
    assert.equal(jobFiles(root)[0].mode, 'chat');
  } finally { release(); bot.close(); }
});

test('skill commands browse without generation, isolate conversations and persist through new chats and restart', async () => {
  const app = apply({ groupChat: true });
  assert.match(await slash(app, '/skill'), /未启用[\s\S]*summarize-text/);
  assert.match(await slash(app, '/skill show summarize-text'), /主要结论|主要.*结论/);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
  assert.match(await slash(app, '/skill summarize-text'), /已选择技能/);
  assert.match(await slash(app, '/skill @chatgpt jp portrait'), /已选择技能：chatgpt-jp-portrait[\s\S]*原生 @技能/);
  assert.match(await slash(app, '/skill @summarize text'), /已选择技能：summarize-text/);
  assert.match(await slash(app, '/task'), /当前技能：summarize-text/);
  const first = JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json'))).items[0];
  assert.match(await slash(app, '/skill', { userId: 'bob' }), /未启用/);
  assert.match(await slash(app, '/skill', { isDirect: false, channelId: 'group', stripped: { atSelf: true, appel: true } }), /未启用/);
  assert.match(await slash(app, '/chat new 新话题'), /沿用技能：summarize-text/);
  await slash(app, '/skill off'); assert.match(await slash(app, '/skill'), /未启用/);
  await slash(app, `/chat ${first.id}`); assert.match(await slash(app, '/skill'), /当前技能：summarize-text/);
  for (const dispose of app.disposes) dispose();
  const rebooted = apply({ dataDir: app.root });
  assert.match(await slash(rebooted, '/skill'), /当前技能：summarize-text/);
  assert.deepEqual(jobFiles(app.root), []);
  const file = path.join(app.root, 'skills', 'summarize-text', 'SKILL.md');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8') + '\n' + '😀'.repeat(2600) + '\n末尾<at id="bot"/> &内容');
  const show = await slash(rebooted, '/skill show');
  const pages = Number(/第 1\/(\d+) 页/.exec(show)[1]); assert.ok(pages > 1);
  const last = await slash(rebooted, `/skill show --page ${pages}`);
  assert.match(last, /末尾&lt;at id="bot"\/&gt; &amp;内容/); assert.ok(last.length <= 1500);
  for (const value of ['off extra', 'list zero', 'show --page 0', 'summarize-text\nbody', '../secret'])
    assert.match(await slash(rebooted, '/skill ' + value), /用法|名称/);
  assert.match(await slash(rebooted, '/skill list 9999'), /只有.*页/);
});

test('an @ skill command reaches the webpage as a native name with the original message only', async () => {
  const app = apply({ notifyProgress: false }), { port, token } = await bridgeOf(app.root);
  const call = async (route, body) => (await fetch(`http://127.0.0.1:${port}` + route, {
    method: body ? 'POST' : 'GET', headers: { 'x-bridge-token': token, 'x-bridge-capabilities': CHAT_CAPS, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  })).json();
  await call('/state');
  await slash(app, '/skill @chatgpt jp portrait');
  const text = 'P03 + C04，白色陶瓷杯，只要提示词。';
  await dispatch(app, session({ messageId: 'native-command', elements: [{ type: 'text', attrs: { content: text } }] }));
  await wait(); const { job } = await call('/state');
  assert.equal(job.text, text); assert.deepEqual(job.skill, { name: 'chatgpt-jp-portrait' });
  assert.ok(!JSON.stringify(job).includes('instructions'));
  await call('/result', { id: job.id, provider: 'chatgpt', threadId: THREAD, segments: [{ type: 'text', text: '手部特写提示词' }] });
  const [saved] = await settle(app.root); assert.equal(saved.input[0].text, text);
  assert.equal(saved.delivery, 'sent');
});

test('queued messages retain their skill snapshot and busy conversations refuse skill switches', async () => {
  const app = apply({ notifyProgress: false });
  const { port, token } = await bridgeOf(app.root);
  const headers = { 'x-bridge-token': token, 'x-bridge-capabilities': CHAT_CAPS, 'Content-Type': 'application/json' };
  const call = async (route, body) => (await fetch(`http://127.0.0.1:${port}${route}`, {
    headers, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
  })).json();
  await call('/state');
  const a = session({ messageId: 'skill-running', elements: [{ type: 'text', attrs: { content: 'a' } }] });
  const b = session({ userId: 'bob', messageId: 'skill-queued', elements: [{ type: 'text', attrs: { content: 'b' } }] });
  for (const s of [a, b]) await dispatch(app, s, '/skill summarize-text');
  await dispatch(app, a);
  let first;
  for (let i = 0; i < 100 && !first; i++) { first = (await call('/state')).job; if (!first) await wait(); }
  await dispatch(app, b);
  assert.equal(jobFiles(app.root).find(j => j.messageId === b.messageId).status, 'queued');
  assert.match(await dispatch(app, a, '/skill off'), /正在处理任务/);
  assert.match(await dispatch(app, b, '/skill off'), /正在处理任务/);
  assert.match(await dispatch(app, b, '/skill show'), /summarize-text/);
  fs.unlinkSync(path.join(app.root, 'skills', 'summarize-text', 'SKILL.md'));
  await call('/result', { id: first.id, provider: 'chatgpt', threadId: THREAD, segments: [{ type: 'text', text: 'done a' }] });
  let second;
  for (let i = 0; i < 100 && !second; i++) { second = (await call('/state')).job; if (!second) await wait(); }
  assert.equal(second.skill?.name, 'summarize-text');
  await call('/result', { id: second.id, provider: 'chatgpt', threadId: THREAD, segments: [{ type: 'text', text: 'done b' }] });
  await settle(app.root);
  assert.ok(jobFiles(app.root).every(j => j.skill?.name === 'summarize-text' && j.delivery === 'sent'));
});

test('explicit skill libraries are read-only and missing roots fail before starting the bridge', async () => {
  const root = temp(), library = path.join(root, 'curated'); fs.mkdirSync(library);
  const app = apply({ skillsDir: library });
  assert.match(await slash(app, '/skill'), /暂无可用技能/);
  assert.deepEqual(fs.readdirSync(library), []);
  assert.equal(fs.existsSync(path.join(app.root, 'skills')), false);
  const missing = path.join(root, 'missing'), built = harness();
  assert.throws(() => plugin.apply(built.ctx, { allowedUsers: ['*'], dataDir: path.join(root, 'data'), skillsDir: missing, webBridgePort: 0 }));
  assert.equal(fs.existsSync(path.join(root, 'data', 'web-bridge-port')), false);
  assert.equal(fs.existsSync(missing), false);
});

test('Gemini commands route through real HTTP and retain its own context across provider switches',async()=>{
 const app=apply({defaultWebProvider:'gemini',notifyProgress:false});
 assert.match(await slash(app,'/admin provider'),/gemini/);assert.match(await slash(app,'/admin reasoning'),/跟随网页/);
 const {port,token}=await bridgeOf(app.root),headers={'x-bridge-token':token,'x-bridge-capabilities':'provider-gemini-v1,reasoning','Content-Type':'application/json'};
 const call=(route,body)=>fetch('http://127.0.0.1:'+port+route,{headers,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
 await call('/state');assert.match(await slash(app,'/admin provider chatgpt'),/ChatGPT/);assert.match(await slash(app,'/admin reasoning high'),/已设为/);
 assert.match(await slash(app,'/admin provider gemini'),/Gemini/);
 const s=session({messageId:'gemini-real-pipeline',elements:[{type:'text',attrs:{content:'Gemini question'}}]});
 await dispatch(app,s);await wait();const job=(await(await call('/state')).json()).job;
 assert.equal(job.provider,'gemini');assert.equal(job.reasoningEffort,undefined);assert.equal(job.text,'Gemini question');
 assert.match(await slash(app,'/admin provider chatgpt'),/正在处理任务/);
 const thread='0123456789abcdef';assert.equal((await call('/result',{id:job.id,provider:'gemini',threadId:thread,segments:[{type:'text',text:'Gemini reply'}]})).status,200);
 const jobs=await settle(app.root);assert.equal(jobs[0].delivery,'sent');assert.deepEqual(s.sent,['Gemini reply']);
 const data=()=>JSON.parse(fs.readFileSync(path.join(app.root,'conversations.json')));
 assert.equal(data().items[0].contexts.chat.providers.gemini.threadId,thread);
 assert.equal(data().items[0].contexts.chat.webThreadId,undefined);
 await slash(app,'/admin provider chatgpt');assert.match(await slash(app,'/admin reasoning'),/高/);
 await slash(app,'/admin provider gemini');assert.match(await slash(app,'/chat new'),/gemini/);
 assert.equal(data().items.at(-1).contexts.chat.providers.gemini.threadId,undefined);
});

test('DeepSeek commands route through real HTTP and retain its own context across provider switches',async()=>{
 const app=apply({defaultWebProvider:'deepseek',notifyProgress:false});
 assert.match(await slash(app,'/admin provider'),/deepseek/);assert.match(await slash(app,'/admin reasoning'),/跟随网页/);
 const {port,token}=await bridgeOf(app.root),headers={'x-bridge-token':token,'x-bridge-capabilities':'provider-deepseek-v1,reasoning','Content-Type':'application/json'};
 const call=(route,body)=>fetch('http://127.0.0.1:'+port+route,{headers,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
 await call('/state');assert.match(await slash(app,'/admin provider chatgpt'),/ChatGPT/);assert.match(await slash(app,'/admin reasoning high'),/已设为/);
 assert.match(await slash(app,'/admin provider deepseek'),/DeepSeek/);
 const s=session({messageId:'deepseek-real-pipeline',elements:[{type:'text',attrs:{content:'DeepSeek question'}}]});
 await dispatch(app,s);await wait();const job=(await(await call('/state')).json()).job;
 assert.equal(job.provider,'deepseek');assert.equal(job.reasoningEffort,undefined);assert.equal(job.text,'DeepSeek question');
 assert.match(await slash(app,'/admin provider chatgpt'),/正在处理任务/);
 const thread='ca37877b-db66-4a69-a97a-337f3d15387d';assert.equal((await call('/result',{id:job.id,provider:'deepseek',threadId:thread,segments:[{type:'text',text:'DeepSeek reply'}]})).status,200);
 const jobs=await settle(app.root);assert.equal(jobs[0].delivery,'sent');assert.deepEqual(s.sent,['DeepSeek reply']);
 const data=()=>JSON.parse(fs.readFileSync(path.join(app.root,'conversations.json')));
 assert.equal(data().items[0].contexts.chat.providers.deepseek.threadId,thread);
 assert.equal(data().items[0].contexts.chat.webThreadId,undefined);
 await slash(app,'/admin provider chatgpt');assert.match(await slash(app,'/admin reasoning'),/高/);
 await slash(app,'/admin provider deepseek');assert.match(await slash(app,'/chat new'),/deepseek/);
 assert.equal(data().items.at(-1).contexts.chat.providers.deepseek.threadId,undefined);
});

test('DeepSeek receives a drawing request as chat text and returns its capability explanation',async()=>{
 const app=apply({defaultWebProvider:'deepseek',notifyProgress:false});
 const {port,token}=await bridgeOf(app.root),headers={'x-bridge-token':token,'x-bridge-capabilities':'provider-deepseek-v1','Content-Type':'application/json'};
 const call=(route,body)=>fetch('http://127.0.0.1:'+port+route,{headers,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
 await call('/state');
 const s=session({messageId:'deepseek-draw',elements:[{type:'text',attrs:{content:'画星星'}}]});
 assert.equal(await dispatch(app,s),undefined);await wait();
 const job=(await(await call('/state')).json()).job;
 assert.equal(job.provider,'deepseek');assert.equal(job.text,'画星星');assert.deepEqual(job.images,[]);
 const reply='我无法直接生成图片，但可以帮你编写提示词。';
 assert.equal((await call('/result',{id:job.id,provider:'deepseek',threadId:'ca37877b-db66-4a69-a97a-337f3d15387d',segments:[{type:'text',text:reply}]})).status,200);
 const jobs=await settle(app.root);assert.equal(jobs[0].status,'ready');assert.equal(jobs[0].delivery,'sent');assert.deepEqual(s.sent,[reply]);
});

for (const provider of ['gemini', 'deepseek']) test(provider + ' native settings flow through commands, queue snapshots, HTTP tasks and provider isolation', async () => {
 const app=apply({defaultWebProvider:provider,notifyProgress:false});
 const model=provider==='gemini'?'4 Hydrogen':'reasoner',effort=provider==='gemini'?'high':'on';
 assert.match(await slash(app,'/admin webmodel '+model),/已设为/);
 assert.match(await slash(app,'/admin reasoning '+effort),/已设为/);
 assert.match(await slash(app,'/admin reasoning'),provider==='gemini'?/高/:/开启深度思考/);
 const {port,token}=await bridgeOf(app.root),headers={'x-bridge-token':token,'x-bridge-capabilities':'provider-'+provider+'-v1,provider-'+provider+'-settings-v1','Content-Type':'application/json'};
 const call=(route,body)=>fetch('http://127.0.0.1:'+port+route,{headers,method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
 await call('/state');
 const s=session({messageId:'settings-'+provider,elements:[{type:'text',attrs:{content:'只回复 OK'}}]});
 await dispatch(app,s);await wait();const job=(await(await call('/state')).json()).job;
 assert.ok(job);assert.equal(job.reasoningEffort,effort);assert.equal(job.webModel,provider==='gemini'?model:undefined);assert.equal(job.text,'只回复 OK');
 await slash(app,'/admin reasoning default');await slash(app,'/admin webmodel default');
 const same=(await(await call('/state')).json()).job;
 assert.equal(same.reasoningEffort,effort);assert.equal(same.webModel,job.webModel);
 const saved=jobFiles(app.root)[0];assert.equal(saved.reasoningEffort,effort);assert.equal(saved.webModel,job.webModel);
 const thread=provider==='gemini'?'0123456789abcdef':THREAD;
 await call('/result',{id:job.id,provider,threadId:thread,segments:[{type:'text',text:'OK'}]});await settle(app.root);assert.deepEqual(s.sent,['OK']);
 await slash(app,'/admin provider chatgpt');assert.match(await slash(app,'/admin reasoning'),/当前会话推理程度：即时/);
 await slash(app,'/admin reasoning pro');await slash(app,'/admin provider '+provider);assert.match(await slash(app,'/admin reasoning'),/跟随网页/);
 if(provider==='gemini')assert.match(await slash(app,'/admin webmodel'),/跟随网页/);
 else assert.match(await slash(app,'/admin webmodel arbitrary-version'),/没有独立模型/);
});

test('Bridge rejects unsupported modes cleanly and does not hardcode sibling /lm commands', async () => {
  const app = apply({ groupChat: true });
  const direct = session({ messageId: 'lm-direct', elements: [{ type: 'text', attrs: { content: '/lm 你好' } }] });
  assert.match(await dispatch(app, direct, '/mode 本地'), /没有这个命令/);
  assert.match(await dispatch(app, direct, '/admin model'), /用法：\/admin/);
  const unmentioned = session({ isDirect: false, channelId: 'room', messageId: 'lm-unmentioned',
    elements: [{ type: 'text', attrs: { content: '/lm 你好' } }] });
  assert.equal(await dispatch(app, unmentioned), undefined);
  assert.match(await dispatch(app, direct), /没有这个命令：\/lm/);
  const mentioned = session({ isDirect: false, channelId: 'room', messageId: 'lm-mentioned',
    elements: [{ type: 'text', attrs: { content: '/lm 你好' } }],
    stripped: { atSelf: true, appel: true, content: '/lm 你好' } });
  assert.match(await dispatch(app, mentioned, '/lm 你好'), /没有这个命令：\/lm/);
  assert.deepEqual(jobFiles(app.root), []);
});

test('chatgptBridge.web.run validates inputs, honors timeoutMs across browser startup and FIFO wait, and rejects after dispose', async t => {
  const dir = temp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const missingExecutable = path.join(dir, 'nonexistent-browser-bin');
  const app = apply({
    autoLaunchBrowser: true,
    browserExecutablePath: missingExecutable,
    browserLaunchTimeoutMs: 5000,
  });
  const webSvc = app.ctx.chatgptBridge.web;

  // Missing job.id / job.dir / input / unsupported mode fail upfront before touching the browser.
  await assert.rejects(webSvc.run(null), /网页任务参数无效/);
  await assert.rejects(webSvc.run({ dir, input: [{ type: 'text', text: 'hi' }] }), /缺少有效编号/);
  await assert.rejects(webSvc.run({ id: 'j1', input: [{ type: 'text', text: 'hi' }] }), /缺少有效目录/);
  await assert.rejects(webSvc.run({ id: 'j1', dir, provider: 'deepseek', mode: 'work', input: [{ type: 'text', text: 'hi' }] }), /不支持模式/);
  await assert.rejects(webSvc.run({ id: 'j1', dir, input: [] }), /缺少输入内容/);

  // ensureBrowser must honor the caller's short timeoutMs instead of falling back to totalTimeoutMs.
  const startedAt = Date.now();
  await assert.rejects(
    webSvc.run({ id: 'j-timeout', dir, input: [{ type: 'text', text: 'hi' }] }, { timeoutMs: 120, ensureBrowser: true }),
    /超时|不可用/,
  );
  assert.ok(Date.now() - startedAt < 2000, 'ensureBrowser ignored caller timeoutMs budget');

  // FIFO waiting deducts from the queued caller's remaining budget.
  const app2 = apply({ autoLaunchBrowser: false });
  const { port, token } = await bridgeOf(app2.root);
  const headers = chatHeaders(token);
  await fetch(`http://127.0.0.1:${port}/state`, { headers });
  const jobDir1 = path.join(dir, 'job1'), jobDir2 = path.join(dir, 'job2');
  fs.mkdirSync(jobDir1); fs.mkdirSync(jobDir2);
  const first = app2.ctx.chatgptBridge.web.run({
    id: 'w1', dir: jobDir1, provider: 'chatgpt', mode: 'chat', input: [{ type: 'text', text: 'first' }],
  }, { timeoutMs: 5000 });
  const secondOutcome = app2.ctx.chatgptBridge.web.run({
    id: 'w2', dir: jobDir2, provider: 'chatgpt', mode: 'chat', input: [{ type: 'text', text: 'second' }],
  }, { timeoutMs: 80 }).then(() => null, err => err);
  const secondErr = await Promise.race([secondOutcome, new Promise(resolve => setTimeout(resolve, 500).unref())]);
  assert.equal(secondErr?.code, 'reply_expired');
  assert.equal(app2.ctx.chatgptBridge.web.hasPendingWork(), true);
  const pending = (await (await fetch(`http://127.0.0.1:${port}/state`, { headers })).json()).job;
  assert.equal(pending.id, 'w1');
  await fetch(`http://127.0.0.1:${port}/result`, {
    method: 'POST', headers,
    body: JSON.stringify({ id: 'w1', provider: 'chatgpt', threadId: THREAD, segments: [{ type: 'text', text: 'ok' }] }),
  });
  assert.deepEqual(await first, [{ type: 'text', text: 'ok' }]);
  assert.equal(app2.ctx.chatgptBridge.web.hasPendingWork(), false);
  assert.match(secondErr?.message || '', /超时/);

  // Closed bridge rejects immediately.
  for (const dispose of app2.disposes) dispose();
  await assert.rejects(
    app2.ctx.chatgptBridge.web.run({ id: 'w3', dir: jobDir2, input: [{ type: 'text', text: 'after close' }] }),
    /已关闭/,
  );
});

test('chatgptBridge.web.run enriches image segments with resolved asset paths and kind, and exposes scoped sub-services', async t => {
  const dir = temp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const app = apply({ autoLaunchBrowser: false, allowedUsers: ['alice'] });
  const { port, token } = await bridgeOf(app.root);
  const headers = chatHeaders(token);
  await fetch(`http://127.0.0.1:${port}/state`, { headers });

  const jobDir = path.join(dir, 'img-job');
  fs.mkdirSync(jobDir);
  const running = app.ctx.chatgptBridge.web.run({
    id: 'w-img', dir: jobDir, provider: 'chatgpt', mode: 'chat', threadId: THREAD, input: [{ type: 'text', text: 'draw' }],
  }, { timeoutMs: 5000 });
  await wait();
  const state = await (await fetch(`http://127.0.0.1:${port}/state`, { headers })).json();
  assert.equal(state.job.threadId, THREAD);
  const up = await fetch(`http://127.0.0.1:${port}/result-asset?id=w-img&i=0`, {
    method: 'POST', headers: { ...headers, 'x-bridge-provider': 'chatgpt' }, body: visionPng(),
  });
  assert.equal(up.status, 200);
  const res = await fetch(`http://127.0.0.1:${port}/result`, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'w-img', provider: 'chatgpt', threadId: THREAD, segments: [{ type: 'image', asset: 0 }] }),
  });
  assert.equal(res.status, 200);
  const segments = await running;
  assert.equal(segments.length, 1);
  assert.equal(segments[0].kind, 'generated');
  assert.equal(segments[0].file, path.resolve(jobDir, 'result-0.png'));
  assert.equal(fs.existsSync(segments[0].file), true);

  // Sub-services are frozen and route sendImage through Platforms rather than hardcoding QQ.
  const { Context } = require('koishi');
  assert.equal(Reflect.getOwnPropertyDescriptor(app.ctx.chatgptBridge, Context.current)?.value, app.ctx);
  assert.equal(Object.keys(app.ctx.chatgptBridge).includes(Context.current), false);
  assert.equal(typeof app.ctx.chatgptBridge.images.submit, 'function');
  assert.equal(typeof app.ctx.chatgptBridge.tasks.retry, 'function');
  assert.throws(() => app.ctx.chatgptBridge.images.send({ platform: 'telegram', userId: 'alice' }, visionPng(), 'image/png'), /未安装机器人平台/);
});
