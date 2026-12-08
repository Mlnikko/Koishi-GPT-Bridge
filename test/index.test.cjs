const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const plugin = require('../src/index.cjs');
const imageDraw = require('../packages/qq-image-draw');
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

const apps = [];

// A minimal stand-in for the parts of the Koishi context this plugin uses. It
// models the two behaviours the wiring actually depends on: registration order
// (slash-command router first, then the catch-all forwarder) and Koishi's
// `next(fallback)` semantics, where the remaining stages run first and the
// fallback only fires when nothing downstream produced a result.
function harness() {
  const stages = [], intervals = [], disposes = [], timers = [], events = new Map();
  const scope = filter => ({
    command: definition => ({ action: handler => { stages.push({ kind: 'command', name: definition.split(' ')[0], handler, filter }); } }),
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
  return { ctx, stages, intervals, disposes, timers, events };
}
function session({ userId = 'alice', isDirect = true, channelId = 'alice', messageId = 'm1', elements = [], sent = [], stripped } = {}) {
  return { platform: 'qq', userId, channelId, isDirect, messageId, elements, sent, timestamp: Date.now(), stripped,
    send: async content => { sent.push(content); return ['msg-id']; } };
}
async function dispatch({ stages }, s, text) {
  const previous = s.stripped;
  if (text !== undefined) s.stripped = { ...previous, content: text };
  const run = async index => {
    if (index >= stages.length) return { handled: false };
    const stage = stages[index];
    if (stage.filter && !stage.filter(s)) return run(index + 1);
    if (stage.kind === 'command') {
      if (!text || text.split(' ')[0] !== stage.name) return run(index + 1);
      return { handled: true, value: await stage.handler({ session: s }, ...text.split(' ').slice(1)) };
    }
    const next = async fallback => {
      const rest = await run(index + 1);
      if (rest.handled) return rest;
      return typeof fallback === 'function' ? { handled: true, value: await fallback() } : rest;
    };
    const raw = await stage.callback(s, next);
    return raw && typeof raw === 'object' && 'handled' in raw ? raw : { handled: true, value: raw };
  };
  try {
    const outcome = await run(0);
    return outcome.handled ? outcome.value : undefined;
  } finally { s.stripped = previous; }
}
const LMSTUDIO_KEY_MAP = {
  lmStudioBaseUrl: 'baseUrl',
  lmStudioApiKey: 'apiKey',
  lmStudioModel: 'model',
  lmStudioPresetsDir: 'presetsDir',
  lmStudioDefaultPreset: 'defaultPreset',
  lmStudioMaxTokens: 'maxTokens',
  lmStudioHistoryTurns: 'historyTurns',
  lmStudioHistoryChars: 'historyChars',
  lmStudioHistoryImages: 'historyImages',
  lmStudioHistoryImageBytes: 'historyImageBytes',
};
const apply = (config = {}, withCards = false) => {
  const root = config.dataDir || temp();
  const built = harness();
  const bridgeConfig = {};
  const lmConfig = { enableCommands: false };
  for (const [k, v] of Object.entries(config)) {
    if (Object.hasOwn(LMSTUDIO_KEY_MAP, k)) lmConfig[LMSTUDIO_KEY_MAP[k]] = v;
    else if (k === 'lmstudio') Object.assign(lmConfig, v);
    else bridgeConfig[k] = v;
  }
  require('./helpers/lmstudio-stub.cjs').apply(built.ctx, lmConfig);
  // Existing feature scenarios exercise the explicit legacy mode. Permission
  // scenarios opt in below; production defaults are verified separately.
  plugin.apply(built.ctx, { allowedUsers: ['*'], commandPermissions: false, dataDir: root, webBridgePort: 0, ...bridgeConfig });
  if (withCards) imageDraw.apply(built.ctx, {});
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
  const headers = { 'x-bridge-token': token, 'Content-Type': 'application/json' };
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
  for (const command of ['/chat new', '/mode 聊天', '/admin reasoning high', '/preset 测试角色', '/skill summarize-text', undefined]) {
    const app = apply();
    fs.writeFileSync(path.join(app.root, 'presets', '测试角色.md'), '角色设定');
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

test('rename persists without changing context and only changes the current owned conversation', async () => {
  const app = apply({ groupChat: true });
  const s = Object.assign(session(), { username: '小明' });
  assert.match(await dispatch(app, s, '/chat rename 新名称'), /暂无当前会话/);
  await dispatch(app, s, '/chat new');
  const file = path.join(app.root, 'conversations.json');
  const { Conversations } = require('../src/core/conversations.cjs');
  const c = new Conversations(file), first = c.current('alice', 'qq:alice');
  c.bindWeb(first, THREAD);
  // Reload to model an existing conversation with a bound web history.
  const restored = apply({ dataDir: app.root, groupChat: true });
  const before = JSON.parse(fs.readFileSync(file)).items[0];
  assert.match(await dispatch(restored, session({ userId: 'bob' }), '/chat rename 偷改'), /暂无当前会话/);
  assert.match(await dispatch(restored, session({ isDirect: false, channelId: 'group', stripped: { appel: true } }), '/chat rename 偷改'), /暂无当前会话/);
  assert.match(await dispatch(restored, s, '/chat rename'), /用法/);
  assert.match(await dispatch(restored, s, `/chat rename ${'长'.repeat(41)}`), /最多 40 字/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).items[0], before);
  assert.match(await dispatch(restored, s, '/chat rename 我的 绘图'), /已重命名：我的 绘图/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).items[0], { ...before, name: '我的 绘图' });
  await dispatch(restored, s, '/mode 聊天');
  assert.match(await dispatch(restored, s, '/chat'), /我的 绘图/);
  await dispatch(restored, s, '/chat new 第二个');
  await dispatch(restored, s, `/chat ${first.id}`);
  await dispatch(restored, s, '/chat rename 再次修改');
  const recovered = new Conversations(file);
  assert.equal(recovered.current('alice', 'qq:alice').name, '再次修改');
  assert.equal(recovered.list('alice', 'qq:alice')[1].name, '第二个');
  assert.deepEqual(jobFiles(app.root), []);
  assert.match(await dispatch(apply({ dataDir: app.root }), s, '/chat'), /再次修改/);
});

test('a private message is forwarded as-is and persisted as a job', async () => {
  const app = apply({ notifyProgress: true });
  const s = session({ elements: [{ type: 'img', attrs: { src: png() } }, { type: 'text', attrs: { content: '把背景改成夜晚' } }] });
  await dispatch(app, s, undefined);
  const jobs = jobFiles(app.root);
  assert.equal(jobs.length, 1);
  assert.equal(s.sent[0], `已接收 ${jobs[0].id}。`);
  assert.equal(jobs[0].version, 2);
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
  const beat = () => fetch(`http://127.0.0.1:${port}/state`, { headers: { 'x-bridge-token': token } });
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

for (const mode of ['chat', 'work']) test(mode + ' automatically recovers an unopened thread and returns the original message result', async () => {
  const app = apply({ notifyProgress: false });
  const { port, token } = await bridgeOf(app.root);
  const headers = { 'x-bridge-token': token, 'x-bridge-capabilities': 'web-modes,native-skills,reasoning', 'Content-Type': 'application/json' };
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
  const workThread = '99999999-2222-3333-4444-555555555555';
  const newThread = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  await call('/state');
  // Both modes already have history; recovery must change only the active one.
  for (const [selected, threadId] of [['chat', THREAD], ['work', workThread]]) {
    await slash(app, '/mode ' + selected);
    const seed = session({ messageId: 'seed-' + selected, elements: [{ type: 'text', attrs: { content: '建立上下文' } }] });
    await dispatch(app, seed);
    const job = await activeJob();
    await call('/result', { id: job.id, provider: 'chatgpt', threadId, segments: [{ type: 'text', text: '已建立' }] });
    await settle(app.root);
  }
  await slash(app, '/mode ' + mode);
  const reasoning = mode === 'work' ? 'tier-4' : 'high';
  await slash(app, '/admin reasoning ' + (mode === 'work' ? '4' : reasoning));
  if (mode === 'work') await slash(app, '/skill summarize-text');
  const original = session({ messageId: 'recover', elements: [
    { type: 'text', attrs: { content: '继续处理这张图' } }, { type: 'img', attrs: { src: png() } },
  ] });
  await dispatch(app, original);
  const first = await activeJob();
  assert.equal(first.threadId, mode === 'chat' ? THREAD : workThread);
  assert.equal((await call('/failure', { id: first.id, provider: 'chatgpt', message: 'ChatGPT 网页会话已不存在或无法打开', beforeSubmission: true })).status, 200);
  const retry = await activeJob(first.id);
  assert.equal(retry.threadId, ''); assert.equal(retry.text, first.text);
  assert.equal(retry.mode, mode); assert.equal(retry.reasoningEffort, reasoning);
  assert.deepEqual(retry.images, first.images); assert.deepEqual(retry.skill, first.skill);
  if (mode === 'work') assert.equal(retry.skill.name, 'summarize-text');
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
  const saved = JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json'))).items[0];
  assert.equal(saved.contexts[mode].webThreadId, newThread);
  assert.equal(saved.contexts[mode === 'chat' ? 'work' : 'chat'].webThreadId, mode === 'chat' ? workThread : THREAD);
  assert.equal(saved.contexts[mode].reasoningEffort, reasoning);
});

test('while one message is still running, the same conversation refuses a second one', async () => {
  const app = apply();
  const { port, token } = await bridgeOf(app.root);
  const beat = () => fetch(`http://127.0.0.1:${port}/state`, { headers: { 'x-bridge-token': token } });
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
    ({ id: `aaaaaaa${index}`, owner: 'alice', chat: 'qq:alice', name: `会话${index}`, createdAt: Date.now(), mode: 'chat', contexts: { chat: {}, work: {}, local: {} } }));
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
  const group = session({ isDirect: false, channelId: 'group-1', stripped: { appel: true, content: '你好' },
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
  const app = apply({ groupChat: true });
  const s = session({ isDirect: false, channelId: 'group-1', stripped: { appel: true, content: '帮我写首诗' },
    elements: [{ type: 'at', attrs: { id: 'bot' } }, { type: 'text', attrs: { content: '帮我写首诗' } }] });
  await dispatch(app, s, '/notify on');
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
  const beat = () => fetch(`http://127.0.0.1:${port}/state`, { headers: { 'x-bridge-token': token } });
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
 const {port,token}=await bridgeOf(app.root),headers={'x-bridge-token':token,'Content-Type':'application/json'};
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
  assert.match(await slash(app, '/chat use ' + first.id), /已切换：话题 一/);
  assert.match(await slash(app, '/chat rename 改名 含空格'), /已重命名：改名 含空格/);
  assert.match(await slash(app, '/chat rename 再改名'), /已重命名：再改名/);
  assert.match(await slash(app, '/chat'), /再改名/);
  assert.match(await slash(app, '/chat use ' + first.id, { userId: 'bob' }), /未找到你的会话/);
  assert.match(await slash(app, '/chat close ' + second.id, { userId: 'bob' }), /未找到你的会话/);
  assert.match(await slash(app, '/chat close ' + second.id), /已关闭：第二个/);
  assert.match(await slash(app, '/chat close'), /已关闭：再改名/);
  assert.deepEqual(jobFiles(app.root), []);
});

test('canonical task commands inspect and replay saved results without generating again', async t => {
  const provider = await localServer(t);
  const app = apply({ commandPermissions: true, lmStudioBaseUrl: provider.url, lmStudioModel: 'local-chat', notifyProgress: false });
  await slash(app, '/mode 本地');
  assert.equal(await slash(app, '/task'), '当前会话暂无任务');
  const s = session({ elements: [{ type: 'text', attrs: { content: '测试任务入口' } }] });
  await dispatch(app, s); const [job] = await settle(app.root);
  for (const command of ['/task', '/task ' + job.id])
    assert.match(await slash(app, command), /回复已取回/);
  const retry = session(); await dispatch(app, retry, '/task retry ' + job.id);
  assert.equal(retry.sent.at(-1), '本地回答 测试任务入口');
  assert.equal(provider.requests.length, 1);
  assert.match(await slash(app, '/task stop ' + job.id), /任务已结束/);
  for (const action of ['', 'stop ', 'retry '])
    assert.equal(await slash(app, '/task ' + action + job.id, { userId: 'bob' }), '未找到你的任务');
});

test('help separates detailed categories, hides compatibility aliases and limits group commands to configured groups', async () => {
  const app = apply({ commandPermissions: true, adminUsers: ['manager'], groupChat: true, groupFriendGroups: ['friends'], groupFriendProbability: 0 });
  const help = await slash(app, '/help 全部');
  assert.equal(help, await slash(app, '/help all'));
  assert.doesNotMatch(help, /\/(?:new|rename|close|status|stop|retry|logs|backend|provider|model|reasoning|admin|groupfriend)\b/);
  const chats = await slash(app, '/help 会话');
  assert.equal(chats, await slash(app, '/help session'));
  for (const action of ['new', 'use', 'rename', 'close']) assert.ok(chats.includes('/chat ' + action));
  const tasks = await slash(app, '/help task');
  assert.match(tasks, /\/task stop/); assert.match(tasks, /\/task retry/);
  const management = await slash(app, '/admin', { userId: 'manager' });
  assert.equal(management, await slash(app, '/help 管理', { userId: 'manager' }));
  for (const action of ['provider', 'model', 'reasoning']) assert.ok(management.includes('/admin ' + action));
  assert.doesNotMatch(management, /\/backend/);
  const normalGroup = { isDirect: false, channelId: 'other', stripped: { appel: true } };
  assert.doesNotMatch(await slash(app, '/help all', normalGroup), /\/groupfriend/);
  assert.match(await slash(app, '/help all', { ...normalGroup, channelId: 'friends' }), /\/groupfriend \[status\]/);
  assert.deepEqual(jobFiles(app.root), []);
});

const groupSession = (id, text, fields = {}) => Object.assign(session({ isDirect: false, channelId: 'friend-group', messageId: id,
  elements: [{ type: 'text', attrs: { content: text } }], ...fields }), { selfId: fields.selfId || 'friend-bot', username: fields.username || fields.userId || 'alice',
  ...(fields.event ? { event: fields.event } : {}) });
const groupOptions = { groupFriendGroups: ['friend-group'], groupFriendProbability: 0, groupFriendAdmins: ['alice'] };
const groupFiles = root => fs.existsSync(path.join(root, 'group-memory'))
  ? fs.readdirSync(path.join(root, 'group-memory')).map(file => JSON.parse(fs.readFileSync(path.join(root, 'group-memory', file)))) : [];

test('group conversation sharing defaults to independent member conversations', async () => {
  for (const options of [{}, { groupChatShared: false }]) {
    const app = apply({ groupChat: true, ...options });
    const alice = groupSession('a', '', { stripped: { appel: true } });
    const bob = groupSession('b', '', { userId: 'bob', stripped: { appel: true } });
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
  const group = groupSession('group', '', { userId: 'bob', stripped: { appel: true } });
  assert.equal(await dispatch(app, group, '/chat new'), undefined);
  assert.equal(await slash(app, '/chat new', { userId: 'bob' }), undefined);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
});

test('shared groups synchronize topic management and isolate other groups, bots and private chats', async () => {
  const app = apply({ groupChat: true, groupChatShared: true });
  const alice = groupSession('a', '', { stripped: { appel: true }, event: { channel: { name: ' 测试群 ' } } });
  const bob = groupSession('b', '', { userId: 'bob', stripped: { appel: true } });
  assert.match(await dispatch(app, alice, '/chat new'), /已开启：测试群/);
  const first = JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json'))).items[0];
  assert.match(await dispatch(app, bob, '/chat'), /测试群/);
  for (const fields of [{ channelId: 'other-group' }, { selfId: 'other-bot' }, { isDirect: true }]) {
    const outsider = groupSession('outside', '', { stripped: { appel: true }, ...fields });
    assert.doesNotMatch(await dispatch(app, outsider, '/chat'), /测试群/);
    assert.match(await dispatch(app, outsider, '/chat ' + first.id), /未找到你的会话/);
  }
  await dispatch(app, bob, '/chat new 第二个话题');
  assert.match(await dispatch(app, alice, '/chat'), /当前：第二个话题/);
  await dispatch(app, alice, '/chat ' + first.id);
  await dispatch(app, bob, '/chat rename 大家的话题');
  assert.match(await dispatch(app, alice, '/chat'), /当前：大家的话题/);
  await dispatch(app, bob, '/chat close');
  assert.doesNotMatch(await dispatch(app, alice, '/chat'), /大家的话题/);
});

test('switching group sharing preserves separate personal and shared topics across restarts', async () => {
  const alice = groupSession('a', '', { stripped: { appel: true } });
  const bob = groupSession('b', '', { userId: 'bob', stripped: { appel: true } });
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

test('shared group local history and task controls work across members and restart', async t => {
  const provider = await localServer(t);
  const config = { groupChat: true, groupChatShared: true, lmStudioBaseUrl: provider.url, notifyProgress: false };
  let app = apply(config);
  const alice = groupSession('local-a', '甲提出的计划', { stripped: { appel: true } });
  const bob = groupSession('local-b', '继续甲的计划', { userId: 'bob', stripped: { appel: true } });
  await dispatch(app, alice, '/mode 本地');
  assert.match(await dispatch(app, bob, '/mode'), /当前模式：本地模型/);
  await dispatch(app, alice); await settle(app.root);
  await dispatch(app, bob); await settle(app.root);
  const jobs = jobFiles(app.root);
  const [first, second] = ['local-a', 'local-b'].map(id => jobs.find(job => job.messageId === id));
  assert.equal(first.sessionId, second.sessionId);
  assert.equal(first.owner, second.owner);
  assert.deepEqual(provider.requests[1].messages.map(message => message.role), ['user', 'assistant', 'user']);
  assert.equal(provider.requests[1].messages[0].content, '甲提出的计划');
  assert.equal(provider.requests[1].messages[2].content, '继续甲的计划');
  assert.match(await dispatch(app, bob, '/task ' + first.id), /回复已取回/);
  await dispatch(app, bob, '/task retry ' + first.id);
  assert.equal(bob.sent.at(-1), '本地回答 甲提出的计划');
  assert.equal(provider.requests.length, 2);
  const outsider = groupSession('outside', '', { channelId: 'other-group', stripped: { appel: true } });
  assert.match(await dispatch(app, outsider, '/task ' + first.id), /未找到你的任务/);
  await dispatch(app, alice, '/notify off');
  await dispatch(app, bob, '/notify on');
  assert.match(await dispatch(app, alice, '/notify'), /已关闭/);
  assert.match(await dispatch(app, bob, '/notify'), /已开启/);
  for (const dispose of app.disposes) dispose();
  app = apply({ ...config, dataDir: app.root });
  const charlie = groupSession('local-c', '接着讨论', { userId: 'charlie', stripped: { appel: true } });
  await dispatch(app, charlie); await settle(app.root);
  assert.equal(provider.requests[2].messages.length, 5);
  assert.equal(provider.requests[2].messages[0].content, '甲提出的计划');
});

test('shared group members can stop the same running task', async t => {
  let reached;
  const started = new Promise(resolve => { reached = resolve; });
  const provider = await localServer(t, () => reached());
  const app = apply({ groupChat: true, groupChatShared: true, lmStudioBaseUrl: provider.url, notifyProgress: false });
  const alice = groupSession('slow', '慢请求', { stripped: { appel: true } });
  const bob = groupSession('stop', '', { userId: 'bob', stripped: { appel: true } });
  await dispatch(app, alice, '/mode 本地');
  await dispatch(app, alice); await started;
  assert.match(await dispatch(app, bob, '/task'), /LM Studio处理中/);
  assert.match(await dispatch(app, bob, '/task stop'), /停止本地模型/);
  const [job] = await settle(app.root);
  assert.equal(job.status, 'cancelled');
  assert.equal(fs.existsSync(path.join(app.root, 'lmstudio')), false);
});

test('shared group web turns continue the same thread across members', async () => {
  for (const provider of ['chatgpt', 'gemini', 'deepseek']) {
    const app = apply({ groupChat: true, groupChatShared: true, defaultWebProvider: provider, notifyProgress: false });
    const { port, token } = await bridgeOf(app.root);
    const headers = { 'x-bridge-token': token, 'x-bridge-capabilities': 'provider-gemini-v1,provider-deepseek-v1,web-modes', 'Content-Type': 'application/json' };
    const call = async (route, body) => (await fetch(`http://127.0.0.1:${port}${route}`, {
      headers, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
    })).json();
    await call('/state');
    const alice = groupSession('web-a', '第一个问题', { stripped: { appel: true } });
    const bob = groupSession('web-b', '第二个问题', { userId: 'bob', stripped: { appel: true } });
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
        assert.match(await dispatch(app, bob, '/mode 工作'), /正在处理任务/);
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

test('shared group settings keep preset edit rights with individual creators', async () => {
  const app = apply({ groupChat: true, groupChatShared: true });
  const alice = groupSession('a', '', { stripped: { appel: true } });
  const bob = groupSession('b', '', { userId: 'bob', stripped: { appel: true } });
  assert.match(await dispatch(app, alice, '/preset create 共享配置\n保持角色口吻'), /已创建/);
  assert.match(await dispatch(app, alice, '/preset'), /共享配置 \[我创建\]/);
  assert.doesNotMatch(await dispatch(app, bob, '/preset show 共享配置'), /我创建/);
  assert.match(await dispatch(app, bob, '/preset edit 共享配置\n保持角色口吻'), /创建者/);
  assert.match(await dispatch(app, bob, '/preset delete 共享配置'), /创建者/);
  assert.match(await dispatch(app, bob, '/preset 共享配置'), /已选择/);
  assert.match(await dispatch(app, alice, '/preset'), /当前.*：共享配置/);
  assert.match(await slash(app, '/preset edit 共享配置\n继续保持角色口吻'), /已更新/);
  await dispatch(app, alice, '/skill summarize-text');
  assert.match(await dispatch(app, bob, '/skill'), /当前技能：summarize-text/);
  await dispatch(app, alice, '/admin reasoning high');
  assert.match(await dispatch(app, bob, '/admin reasoning'), /推理程度：高/);
});

test('ordinary group sharing leaves group friend memory and requester identity independent', async t => {
  const provider = await localServer(t);
  const app = apply({ ...groupOptions, groupChatShared: true, groupFriendProvider: 'lmstudio', lmStudioBaseUrl: provider.url });
  await dispatch(app, groupSession('background', '群友记忆中的计划'));
  const bob = groupSession('question', '接着讨论', { userId: 'bob', stripped: { appel: true } });
  await dispatch(app, bob);
  const [job] = await settle(app.root);
  assert.equal(job.owner, 'bob');
  assert.equal(job.groupFriend.trigger, 'mention');
  assert.match(provider.requests[0].messages[0].content, /群友记忆中的计划/);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
});

test('group friend local pipeline shares full text snapshots, records delivered answers and survives restart', async t => {
  const provider = await localServer(t, (_body, res) => res.end(JSON.stringify({ choices: [{ message: { content: '周日九点出发。' } }] })));
  const config = { ...groupOptions, groupFriendProvider: 'lmstudio', lmStudioBaseUrl: provider.url };
  let app = apply(config);
  await dispatch(app, groupSession('g1', '小明计划周日爬山。'));
  await dispatch(app, groupSession('g2', '这里是大家的长讨论：' + '路线细节'.repeat(300), { userId: 'bob' }));
  assert.deepEqual(jobFiles(app.root), []);
  const asking = groupSession('g3', '几点出发？', { userId: 'charlie', stripped: { appel: true } });
  assert.equal(await dispatch(app, asking), undefined);
  const jobs = await settle(app.root);
  assert.equal(jobs[0].groupFriend.trigger, 'mention');
  assert.equal(jobs[0].owner, 'charlie');
  assert.ok(jobs[0].input[0].text.length > 1500, 'group context uses its own budget');
  assert.equal(provider.requests[0].messages.length, 1);
  assert.match(provider.requests[0].messages[0].content, /小明计划周日爬山[\s\S]*路线细节[\s\S]*几点出发/);
  assert.deepEqual(asking.sent, ['周日九点出发。'], 'no acceptance or progress spam');
  assert.equal(groupFiles(app.root)[0].messages.at(-1).text, '周日九点出发。');
  assert.equal(fs.existsSync(path.join(app.root, 'lmstudio')), false, 'no second provider history');
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false, 'no shared personal owner');
  for (const dispose of app.disposes) dispose();
  app = apply({ ...config, dataDir: app.root });
  await dispatch(app, groupSession('g4', '谁提议的，几点？', { userId: 'dave', stripped: { appel: true } }));
  await settle(app.root);
  assert.equal(provider.requests[1].messages.length, 1);
  assert.match(provider.requests[1].messages[0].content, /周日九点出发/);
  assert.match(await dispatch(app, groupSession('status', '/groupfriend', { stripped: { appel: true } })), /已收到未 @/);
});

test('group friend random replies are silent, capped after restart and do not widen personal command permissions', async t => {
  const provider = await localServer(t, (_body, res) => res.end(JSON.stringify({ choices: [{ message: { content: '接一句。' } }] })));
  const config = { ...groupOptions, allowedUsers: ['alice'], groupFriendProvider: 'lmstudio', lmStudioBaseUrl: provider.url,
    groupFriendProbability: 1, groupFriendHourlyLimit: 1 };
  let app = apply(config);
  const first = groupSession('r1', '群里好热闹', { userId: 'bob' });
  await dispatch(app, first); await settle(app.root); assert.deepEqual(first.sent, ['接一句。']);
  await dispatch(app, first); assert.equal(jobFiles(app.root).length, 1);
  await dispatch(app, groupSession('r2', '/chat new', { userId: 'bob' }));
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
  assert.equal(await slash(app, '/chat new', { userId: 'bob' }), undefined, 'private whitelist unchanged');
  assert.equal(await dispatch(app, groupSession('r3', 'outside', { channelId: 'outside', stripped: { appel: true } })), undefined);
  for (const dispose of app.disposes) dispose();
  app = apply({ ...config, dataDir: app.root });
  await dispatch(app, groupSession('r4', '重启也不能重置限频'));
  assert.equal(jobFiles(app.root).length, 1);
  await dispatch(app, groupSession('r5', '但明确提问可以', { userId: 'bob', stripped: { appel: true } }));
  await settle(app.root); assert.equal(provider.requests.length, 2);
  assert.match(await dispatch(app, groupSession('r6', '/chat new 我的会话', { userId: 'bob', stripped: { appel: true } })), /已开启/);
  const chats = JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json')));
  assert.equal(chats.items[0].owner, 'bob');
});

test('group friend web pipeline starts fresh threads for bounded snapshots across all web providers', async () => {
  for (const provider of ['chatgpt', 'gemini', 'deepseek']) {
    const app = apply({ ...groupOptions, groupFriendProvider: provider });
    const { port, token } = await bridgeOf(app.root);
    const headers = { 'x-bridge-token': token, 'x-bridge-capabilities': 'provider-gemini-v1,provider-deepseek-v1,web-modes', 'Content-Type': 'application/json' };
    const call = async (route, body) => (await fetch(`http://127.0.0.1:${port}${route}`, {
      headers, method: body ? 'POST' : 'GET', body: body ? JSON.stringify(body) : undefined,
    })).json();
    await call('/state');
    await dispatch(app, groupSession('w0', '共享背景：今天下雨。'));
    for (const turn of [1, 2]) {
      const s = groupSession('w' + turn, '怎么办' + turn, { userId: 'user' + turn, stripped: { appel: true } });
      await dispatch(app, s);
      let request;
      for (let i = 0; i < 100 && !request; i++) { request = (await call('/state')).job; if (!request) await wait(); }
      assert.ok(request); assert.equal(request.provider, provider); assert.equal(request.threadId, '');
      assert.match(request.text, /今天下雨/);
      if (turn === 2) assert.match(request.text, /带伞1/);
      const threadId = provider === 'gemini' ? '0123456789abcdef' : THREAD;
      await call('/result', { id: request.id, provider, threadId, segments: [{ type: 'text', text: '带伞' + turn }] });
      await settle(app.root); assert.deepEqual(s.sent, ['带伞' + turn]);
    }
    assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
  }
});

test('admin clearing while local generation runs suppresses old delivery and prevents old retry', async t => {
  let respond;
  const provider = await localServer(t, (_body, res) => { respond = () => res.end(JSON.stringify({ choices: [{ message: { content: '旧任务内容' } }] })); });
  const app = apply({ ...groupOptions, groupFriendProvider: 'lmstudio', lmStudioBaseUrl: provider.url });
  const s = groupSession('c1', '需要清掉的内容', { stripped: { appel: true } });
  await dispatch(app, s);
  for (let i = 0; i < 100 && !respond; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(respond);
  const [job] = jobFiles(app.root);
  const nonAdmin = groupSession('c2', '/groupfriend clear', { userId: 'bob', stripped: { appel: true } });
  assert.match(await dispatch(app, nonAdmin), /只有群主/);
  assert.match(await dispatch(app, groupSession('c3', '/groupfriend clear', { stripped: { appel: true } })), /已清空/);
  respond();
  await settle(app.root); assert.deepEqual(s.sent, []);
  assert.deepEqual(groupFiles(app.root)[0].messages, []);
  assert.match(await dispatch(app, groupSession('c4', '/task retry ' + job.id, { stripped: { appel: true } })), /不支持重发旧任务/);
});

test('group memory and queue deduplication isolate groups and robot accounts even with identical message IDs', async t => {
  const provider = await localServer(t, (_body, res) => res.end(JSON.stringify({ choices: [{ message: { content: '收到。' } }] })));
  const app = apply({ ...groupOptions, groupFriendGroups: ['friend-group', 'other-group'],
    groupFriendProvider: 'lmstudio', lmStudioBaseUrl: provider.url });
  const identities = [{}, { channelId: 'other-group' }, { selfId: 'other-bot' }];
  for (let i = 0; i < identities.length; i++) await dispatch(app, groupSession('same-background-id', '独立背景' + i, identities[i]));
  for (let i = 0; i < identities.length; i++) {
    await dispatch(app, groupSession('same-question-id', '请回应', { ...identities[i], stripped: { appel: true } }));
    await settle(app.root);
    const text = provider.requests[i].messages[0].content;
    assert.match(text, new RegExp('独立背景' + i));
    for (let other = 0; other < identities.length; other++) if (other !== i) assert.doesNotMatch(text, new RegExp('独立背景' + other));
  }
  assert.equal(provider.requests.length, 3);
  assert.equal(groupFiles(app.root).length, 3);
});

test('command permissions default to user access and deny management commands before any mutation', async () => {
  const app = apply({ commandPermissions: undefined });
  const file = path.join(app.root, 'conversations.json');
  for (const text of ['/admin', '/admin provider', ' /ADMIN\tPROVIDER\tgemini ', '/admin model', '/admin model local-chat', '/admin reasoning high',
    '/mode 本地 local-chat', '/mode local local-chat', '/mode lmstudio local-chat',
    '/preset create 角色\n正文', '/preset EDIT 角色\n正文', '/preset delete 角色'])
    assert.match(await slash(app, text), /需要开发 \/ 管理权限/, text);
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(jobFiles(app.root), []);
  assert.deepEqual(fs.readdirSync(path.join(app.root, 'presets')), []);
  const help = await slash(app, '/help all');
  assert.match(help, /命令权限：普通用户/);
  assert.doesNotMatch(help, /\/provider|\/model|\/backend|\/reasoning|create|edit|delete/);
  for (const name of ['/help', '/chat', '/mode', '/skill', '/preset', '/task', '/notify'])
    assert.ok(help.includes(name), name);
  assert.doesNotMatch(help, /\/new|\/rename|\/close|\/status|\/stop|\/retry|\/logs|\/groupfriend/);
});

test('command permissions allow everyday personal conversations, resources and task controls', async t => {
  const provider = await localServer(t);
  const app = apply({ commandPermissions: true, adminUsers: ['manager'], lmStudioBaseUrl: provider.url, lmStudioModel: 'local-chat', notifyProgress: false });
  fs.writeFileSync(path.join(app.root, 'presets', '默认角色.md'), '你是一个助理');
  assert.match(await slash(app, '/chat new 日常话题'), /已开启/);
  assert.match(await slash(app, '/chat rename 我的话题'), /已重命名/);
  const chat = JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json'))).items[0];
  assert.match(await slash(app, '/chat ' + chat.id), /已切换/);
  assert.match(await slash(app, '/preset 默认角色'), /已选择本地预设/);
  assert.match(await slash(app, '/preset show'), /你是一个助理/);
  assert.match(await slash(app, '/skill summarize-text'), /已选择技能/);
  assert.match(await slash(app, '/skill show'), /主要结论|主要.*结论/);
  assert.match(await slash(app, '/mode 聊天'), /已切换到聊天/);
  assert.match(await slash(app, '/mode 工作'), /已切换到工作/);
  assert.match(await slash(app, '/mode 本地'), /已切换到本地模型/);
  assert.match(await slash(app, '/mode'), /当前模式：本地模型/);
  assert.doesNotMatch(await slash(app, '/mode'), /\/model|\/provider/);
  const s = session({ messageId: 'user-chat', elements: [{ type: 'text', attrs: { content: '日常提问' } }] });
  await dispatch(app, s); const [job] = await settle(app.root);
  assert.equal(job.status, 'ready');
  assert.equal(s.sent.at(-1), '本地回答 日常提问');
  assert.match(await slash(app, '/task'), /回复已取回/);
  const retry = session(); await dispatch(app, retry, '/task retry ' + job.id);
  assert.equal(retry.sent.at(-1), '本地回答 日常提问');
  assert.equal(provider.requests.length, 1);
  assert.match(await slash(app, '/task stop'), /任务已结束/);
  assert.match(await slash(app, '/notify off'), /已关闭/);
  assert.match(await slash(app, '/task ' + job.id, { userId: 'manager' }), /未找到你的任务/);
  assert.match(await slash(app, '/chat ' + chat.id, { userId: 'manager' }), /未找到你的会话/);
  assert.match(await slash(app, '/chat close'), /已关闭/);
});

test('command permissions give managers backend settings and public library maintenance without changing original authors', async t => {
  const provider = await localServer(t);
  const app = apply({ commandPermissions: true, adminUsers: ['alice', 'manager'], lmStudioBaseUrl: provider.url });
  const admin = { userId: 'manager' };
  assert.match(await slash(app, '/preset create 共享资源\n角色设定'), /已创建/);
  assert.match(await slash(app, '/preset edit 共享资源\n角色设定更新', admin), /已更新/);
  assert.match(fs.readFileSync(path.join(app.root, 'presets', '共享资源.md'), 'utf8'), /"owner":"alice"/);
  assert.match(await slash(app, '/preset delete 共享资源', admin), /已删除/);
  assert.match(await slash(app, '/admin provider gemini', admin), /已切换到 Gemini/);
  assert.match(await slash(app, '/admin provider chatgpt', admin), /已切换到 ChatGPT/);
  assert.match(await slash(app, '/admin reasoning high', admin), /推理程度已设为：高/);
  assert.match(await slash(app, '/admin model', admin), /local-chat/);
  assert.match(await slash(app, '/mode 本地 local-chat', admin), /已切换到本地模型/);
  assert.match(await slash(app, '/mode 聊天', admin), /已切换到聊天/);
  const help = await slash(app, '/help all', admin);
  assert.match(help, /命令权限：开发 \/ 管理账号/);
  assert.match(help, /\/admin.*provider/); assert.match(help, /create\/edit\/delete/);
  assert.deepEqual(jobFiles(app.root), []);
});

test('command permissions protect shared group changes while users can read and continue the conversation', async t => {
  const provider = await localServer(t);
  const app = apply({ commandPermissions: true, adminUsers: ['manager'], groupChat: true, groupChatShared: true,
    lmStudioBaseUrl: provider.url, lmStudioModel: 'local-chat' });
  const manager = groupSession('admin', '', { userId: 'manager', stripped: { appel: true } });
  const bob = groupSession('user', '大家继续聊', { userId: 'bob', stripped: { appel: true } });
  await dispatch(app, manager, '/chat new 群共享话题');
  await dispatch(app, manager, '/mode 本地');
  const file = path.join(app.root, 'conversations.json'), before = fs.readFileSync(file, 'utf8');
  const chat = JSON.parse(before).items[0];
  for (const text of ['/chat new', '/chat ' + chat.id, '/chat rename 改名', '/chat close', '/task stop',
    '/chat new', '/chat use ' + chat.id, '/chat rename 改名', '/chat close', '/task stop',
    '/mode 工作', '/skill summarize-text',
    '/skill off', '/skill SHOW summarize-text', '/preset off', '/preset OFF'])
    assert.match(await dispatch(app, bob, text), /需要开发 \/ 管理权限/, text);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.deepEqual(jobFiles(app.root), []);
  assert.match(await dispatch(app, bob, '/chat'), /群共享话题/);
  assert.match(await dispatch(app, bob, '/mode'), /模式由开发\/管理账号设置/);
  assert.match(await dispatch(app, bob, '/skill show summarize-text'), /技能：summarize-text/);
  const help = await dispatch(app, bob, '/help all');
  assert.doesNotMatch(help, /\/new|\/rename|\/close|\/stop|\/provider|\/model|\/backend|\/reasoning|create|edit|delete/);
  assert.doesNotMatch(await dispatch(app, bob, '/help 会话'), /\/chat (?:new|use|rename|close)/);
  assert.doesNotMatch(await dispatch(app, bob, '/help 任务'), /\/task stop/);
  await dispatch(app, bob); const [job] = await settle(app.root);
  assert.equal(job.status, 'ready');
  assert.deepEqual(bob.sent, ['本地回答 大家继续聊']);
  assert.match(await dispatch(app, bob, '/task'), /回复已取回/);
  const nativeAdmin = groupSession('native-admin', '', { stripped: { appel: true }, event: { member: { roles: [{ id: 'admin' }] } } });
  assert.match(await dispatch(app, nativeAdmin, '/admin provider gemini'), /需要开发 \/ 管理权限/);
  assert.match(await dispatch(app, manager, '/chat rename 管理员改名'), /已重命名/);
});

test('command permissions reserve backend connection probes for management accounts', async t => {
  const probes = [];
  const server = http.createServer((req, res) => {
    probes.push(req.url); res.setHeader('Content-Type', 'application/json');
    res.end('{"data":[{"id":"local-chat"}]}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const root = temp(), { Conversations } = require('../src/core/conversations.cjs');
  const chats = new Conversations(path.join(root, 'conversations.json'));
  for (const user of ['alice', 'bob']) chats.setMode(chats.ensure(user, 'qq:' + user), 'local', 'local-chat');
  const app = apply({ dataDir: root, commandPermissions: true, adminUsers: ['alice'],
    lmStudioBaseUrl: `http://127.0.0.1:${server.address().port}/v1` });
  const bob = { userId: 'bob', channelId: 'bob' };
  assert.equal(await slash(app, '/task', bob), '当前会话暂无任务');
  assert.match(await slash(app, '/admin model', bob), /需要开发 \/ 管理权限/);
  assert.deepEqual(probes, []);
  assert.match(await slash(app, '/task'), /LM Studio 已连接/);
  assert.deepEqual(probes, ['/v1/models']);
});

test('command permission changes take effect after reload even for original resource creators', async () => {
  let app = apply({ commandPermissions: true, adminUsers: ['alice'] });
  await slash(app, '/preset create 旧资源\n原始内容');
  await slash(app, '/admin provider gemini');
  const root = app.root;
  for (const dispose of app.disposes) dispose();
  app = apply({ dataDir: root, commandPermissions: true, adminUsers: [] });
  assert.match(await slash(app, '/preset edit 旧资源\n试图修改'), /需要开发 \/ 管理权限/);
  assert.match(await slash(app, '/admin provider chatgpt'), /需要开发 \/ 管理权限/);
  assert.match(await slash(app, '/preset 旧资源'), /已选择本地预设/);
  assert.match(await slash(app, '/preset show'), /原始内容/);
});

test('command permissions retain scoped group friend administration through the intercepted route', async () => {
  const app = apply({ ...groupOptions, commandPermissions: true, adminUsers: ['manager'], groupFriendAdmins: ['friend-admin'] });
  let sequence = 0;
  const s = fields => groupSession('permissions-' + (++sequence), '', { stripped: { appel: true }, ...fields });
  const bob = s({ userId: 'bob' });
  assert.match(await dispatch(app, bob, '/groupfriend clear'), /只有群主/);
  assert.doesNotMatch(await dispatch(app, bob, '/groupfriend'), /\/groupfriend on/);
  for (const admin of [s({ userId: 'manager' }), s({ userId: 'friend-admin' }),
    s({ event: { member: { roles: [{ id: 'owner' }] } } })])
    assert.match(await dispatch(app, admin, '/groupfriend clear'), /已清空/);
  assert.match(await dispatch(app, s({ userId: 'manager' }), '/groupfriend provider deepseek'), /已切换为 deepseek/);
  assert.match(await dispatch(app, s({ userId: 'friend-admin' }), '/admin provider deepseek'), /需要开发 \/ 管理权限/);
});

test('command permission roles do not widen the private allowlist or group mention gate', async () => {
  const app = apply({ commandPermissions: true, adminUsers: ['manager'], allowedUsers: ['alice'], groupChat: true });
  assert.equal(await slash(app, '/admin provider gemini', { userId: 'manager' }), undefined);
  assert.equal(await slash(app, '/chat new', { userId: 'manager', isDirect: false, stripped: { appel: false } }), undefined);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
  const closed = apply({ commandPermissions: true, adminUsers: ['manager'] });
  assert.equal(await slash(closed, '/admin provider gemini', { userId: 'manager', isDirect: false, stripped: { appel: true } }), undefined);
});

test('disabling command permissions restores open commands while keeping creator checks', async () => {
  const app = apply({ commandPermissions: false, adminUsers: ['manager'] });
  assert.match(await slash(app, '/admin provider gemini'), /已切换到 Gemini/);
  assert.match(await slash(app, '/preset create 个人资源\n自己的设定'), /已创建/);
  assert.match(await slash(app, '/preset edit 个人资源\n试图覆盖', { userId: 'manager' }), /只有创建者/);
  assert.match(await slash(app, '/help all'), /命令权限：开放模式/);
});

test('daily help lists only common commands and stays local and authorized', async () => {
  const app = apply({ allowedUsers: ['alice'], groupChat: true });
  const help = await slash(app, '/help');
  assert.deepEqual(help.match(/^\/[a-z]+/gm), ['/help', '/chat', '/mode', '/task']);
  assert.ok(help.length < 600, 'daily help should fit in one short message');
  assert.equal(app.stages.some(s => s.kind === 'command'), false, 'short commands must not register bare words in Koishi');
  assert.equal(await dispatch(app, session(), '/help'), help);
  assert.equal(await slash(app, '/help', { userId: 'bob' }), undefined);
  assert.equal(await slash(app, '/help', { isDirect: false }), undefined);
  assert.equal(await slash(app, '/help', { isDirect: false, stripped: { appel: true, content: '/help' } }), help);
  assert.deepEqual(jobFiles(app.root), []);
});

test('retired template commands do not appear in help or create sessions and tasks', async () => {
  const app = apply({ groupChat: true }, true);
  for (const options of [{}, { isDirect: false, channelId: 'group', stripped: { appel: true } }]) {
    const help = await slash(app, '/help all', options);
    assert.doesNotMatch(help, /\/(?:prompt|draw)\b/);
    assert.match(await slash(app, '/prompt 角色海报', options), /没有这个命令：\/prompt/);
    assert.match(await slash(app, '/draw 角色', options), /没有这个命令：\/draw/);
  }
  assert.equal(fs.existsSync(path.join(app.root, 'prompts')), false);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
  assert.deepEqual(jobFiles(app.root), []);
});

// A separately installed plugin registers this route through the public bridge service.
function registerSampleImage(app, run = async () => '样例插画') {
  app.ctx.chatgptBridge.registerImageCommand({
    name: '/sample', argument: '标签', label: '样例插画', description: '按标签抽一张样例插画',
    buttonId: 'external_sample', accepts: session => session.platform === 'qq', run,
  });
}

test('QQ /help sends one Markdown menu using the incoming private or group message', async () => {
  const app = apply({ allowedUsers: ['alice'], commandPermissions: true, adminUsers: ['manager'], groupFriendGroups: ['friends'] }, true);
  registerSampleImage(app);
  const calls = [];
  const material = { file_name: 'bridge-help-koishi-ssr006.jpg', url: 'qqbot-media://image/v1/fixture' };
  let lookups = 0;
  const bot = { http: { get: async () => { lookups++; return { images: [material] }; } }, internal: {
    sendPrivateMessage: async (channelId, data) => { calls.push({ kind: 'private', channelId, data }); return { id: 'private-card' }; },
    sendMessage: async (channelId, data) => { calls.push({ kind: 'group', channelId, data }); return { id: 'group-card' }; },
  } };
  const direct = Object.assign(session({ messageId: 'private-help' }), { bot });
  assert.equal(await dispatch(app, direct, '/help'), undefined);
  assert.deepEqual(direct.sent, []);
  const [privateCall] = calls;
  assert.equal(privateCall.kind, 'private');
  assert.equal(privateCall.channelId, 'alice');
  const { data } = privateCall;
  assert.equal(data.msg_type, 2);
  assert.equal(data.msg_id, 'private-help');
  assert.equal(data.msg_seq, 1);
  const paragraphs = data.markdown.content.split('\n\n');
  const [banner, title, status] = paragraphs;
  assert.equal(paragraphs.length, 3);
  assert.equal(banner, `![古明地恋 #480px #270px](${material.url})`);
  assert.equal(title, '**Koishi AI Chat Bridge**');
  assert.equal(status, '聊天 · 普通用户　|　<qqbot-cmd-input text="%2Fhelp%20all" show="%E5%85%A8%E9%83%A8%E5%91%BD%E4%BB%A4" reference="false" />');
  assert.equal(data.markdown.force_verify_image_resource, true);
  assert.doesNotMatch(data.markdown.content, /\/admin|\/groupfriend/);
  const rows = data.keyboard.content.rows.map(row => row.buttons);
  assert.deepEqual(rows.map(row => row.map(b => b.render_data.label)),
    [['会话', '任务', '资源'], ['通知'], ['Coser 盲盒'], ['样例插画']]);
  const [coserInput] = rows.at(-2);
  const [sampleInput] = rows.at(-1);
  assert.deepEqual(coserInput.action, { type: 2, permission: { type: 2 }, data: '/coser', enter: true });
  assert.deepEqual(sampleInput.action, { type: 2, permission: { type: 2 }, data: '/sample', enter: true });
  for (const b of rows.slice(0, -2).flat()) {
    assert.equal(b.render_data.visited_label, b.render_data.label);
    assert.deepEqual(b.action, { type: 2, permission: { type: 2 }, data: '/help ' + b.render_data.label, enter: true });
    assert.match(await dispatch(app, direct, b.action.data), /命令权限：普通用户/);
  }
  const allHelp = await dispatch(app, direct, '/help all');
  assert.match(allHelp, /命令权限：普通用户/);
  assert.match(allHelp, /\/coser.*每天不限次数/);
  assert.match(allHelp, /\/sample.*样例插画/);

  const group = Object.assign(session({ isDirect: false, channelId: 'friends', userId: 'manager', messageId: 'group-help',
    elements: [{ type: 'text', attrs: { content: '/help' } }], stripped: { appel: true } }), { bot, seq: 2 });
  assert.equal(await dispatch(app, group, '/help'), undefined);
  assert.deepEqual(group.sent, []);
  assert.equal(calls.length, 2);
  const groupCall = calls[1];
  assert.equal(groupCall.kind, 'group');
  assert.equal(groupCall.data.markdown.content.split('\n')[0], data.markdown.content.split('\n')[0]);
  assert.equal(lookups, 1);
  assert.equal(groupCall.channelId, 'friends');
  assert.equal(groupCall.data.msg_id, 'group-help');
  assert.equal(groupCall.data.msg_seq, 3);
  assert.doesNotMatch(groupCall.data.markdown.content, /\/chat|\/groupfriend|\/admin|点选下方|Coser 盲盒/);
  assert.equal(groupCall.data.keyboard.content.rows[0].buttons[0].action.enter, false);
  assert.deepEqual(groupCall.data.keyboard.content.rows.at(-2).buttons[0].action, { ...coserInput.action, enter: false });
  assert.deepEqual(groupCall.data.keyboard.content.rows.at(-1).buttons[0].action, { ...sampleInput.action, enter: false });
  bot.config = { intents: 1 << 26 };
  group.messageId = 'group-help-with-callback';
  await dispatch(app, group, '/help');
  const groupRows = calls[2].data.keyboard.content.rows;
  assert.equal(groupRows.length, 4);
  const buttons = groupRows.flatMap(row => row.buttons);
  assert.deepEqual(buttons.map(b => b.render_data.label),
    ['会话', '任务', '资源', '通知', '管理', '群友', 'Coser 盲盒', '样例插画']);
  assert.deepEqual(buttons.map(b => b.render_data.visited_label), buttons.map(b => b.render_data.label));
  assert.deepEqual(buttons.at(-2).action, { type: 1, permission: { type: 2 }, data: 'bridge_daily_coser' });
  assert.deepEqual(buttons.at(-1).action, { type: 1, permission: { type: 2 }, data: 'external_sample' });
  const admin = buttons.find(b => b.render_data.label === '管理');
  assert.equal(admin.action.type, 1);
  const click = Object.assign(session({ isDirect: false, channelId: 'friends', userId: 'ordinary' }), {
    bot, event: { button: { id: admin.id, data: admin.action.data } },
    qq: { t: 'INTERACTION_CREATE', id: 'reply-event', d: { type: 11, id: 'interaction', group_openid: 'friends' } },
  });
  await app.events.get('interaction/button')(click);
  assert.equal(calls[3].channelId, 'friends');
  assert.equal(calls[3].data.event_id, 'reply-event');
  assert.match(calls[3].data.content, /没有当前账号可用的操作/);
  click.userId = 'manager';
  await app.events.get('interaction/button')(click);
  assert.match(calls[4].data.content, /\/admin provider/);
  click.event.button.data = 'unrelated';
  await app.events.get('interaction/button')(click);
  assert.equal(calls.length, 5);
  assert.deepEqual(jobFiles(app.root), []);
});

test('/sample uploads bytes before sending credits for direct commands and group buttons', async t => {
  const app = apply({ groupChat: true, allowedUsers: ['alice'] }, true);
  const bytes = visionPng();
  const caption = '测试插画的图注';
  const argumentsSeen = [];
  registerSampleImage(app, async (s, value) => {
    argumentsSeen.push(value);
    await app.ctx.chatgptBridge.sendCommandImage(s, bytes, 'image/png');
    return caption;
  });
  assert.equal(await slash(app, '/sample', { userId: 'outsider' }), undefined);
  assert.equal(await slash(app, '/sample', { isDirect: false }), undefined);
  assert.equal(await slash(app, '/coser extra'), '用法：/coser');
  assert.deepEqual(argumentsSeen, []);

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
  assert.equal(await dispatch(app, direct, '/sample snow sky'), caption);
  assert.deepEqual(argumentsSeen, ['snow sky']);
  const buttonId = 'external_sample';
  const click = Object.assign(session({ isDirect: false, channelId: 'friends' }), {
    messageId: undefined, bot,
    event: { button: { id: buttonId, data: buttonId } },
    qq: { t: 'INTERACTION_CREATE', id: 'envelope', d: { id: 'click', type: 11, group_openid: 'friends' } },
  });
  await app.events.get('interaction/button')(click);
  assert.deepEqual(argumentsSeen, ['snow sky', undefined]);
  assert.deepEqual(replies, [
    { channel: 'alice', body: { msg_type: 7, media: { file_info: 'uploaded' }, content: '', msg_id: 'm1', msg_seq: 1 } },
    { channel: 'friends', body: { msg_type: 7, media: { file_info: 'uploaded' }, content: '', event_id: 'envelope', msg_seq: 1 } },
    { channel: 'friends', body: { msg_type: 0, content: caption, event_id: 'envelope', msg_seq: 2 } },
  ]);
  rejectUpload = true;
  assert.match(await dispatch(app, direct, '/sample'), /QQ upload rejected/);
  assert.equal(replies.length, 3);
  assert.deepEqual(jobFiles(app.root), []);
});

test('Coser draws and resends an attributed character while deduplicating QQ redelivery', async () => {
  const app = apply({ groupChat: true, groupChatShared: true, commandPermissions: true }, true);
  const { port, token } = await bridgeOf(app.root);
  const web = (route, init) => fetch(`http://127.0.0.1:${port}${route}`, { ...init, headers: { 'x-bridge-token': token, ...init?.headers } });
  await web('/state');
  const replies = [];
  const bot = { internal: {
    sendFileGuild: async () => ({ file_info: 'coser-image' }),
    sendMessage: async (channelId, data) => { replies.push({ channelId, ...data }); return { id: 'sent' }; },
  } };
  const buttonId = 'bridge_daily_coser';
  const click = (id, envelopeId, userId = 'alice') => Object.assign(session({ isDirect: false, channelId: 'target', userId }), {
    bot, event: { button: { id: buttonId, data: buttonId } },
    qq: { t: 'INTERACTION_CREATE', id: envelopeId, d: {
      type: 11, id, group_openid: 'target', group_member_openid: userId,
    } },
  });
  const onClick = app.events.get('interaction/button');
  await onClick(click('interaction-1', 'event-1'));
  await onClick(click('interaction-1', 'redelivery-1'));
  await onClick(click('interaction-2', 'event-2', 'bob'));
  const message = Object.assign(session({ isDirect: false, channelId: 'target', messageId: 'command-1',
    stripped: { appel: true } }), { bot });
  const acknowledgement = await dispatch(app, message, '/coser');
  assert.match(acknowledgement, /已提交Coser 盲盒（任务 [a-f0-9]{12}）/);
  assert.equal(await dispatch(app, message, '/coser'), undefined);
  assert.equal(replies.length, 2);
  assert.deepEqual(replies.map(item => [item.msg_type, item.event_id]), [[0, 'event-1'], [0, 'event-2']]);
  const jobs = jobFiles(app.root);
  assert.equal(jobs.length, 3);
  assert.equal(new Set(jobs.map(job => job.messageId)).size, 3);
  const expectedOrigins = new Map(replies.map(item => [item.content.match(/[a-f0-9]{12}/)[0], item.event_id]));
  expectedOrigins.set(acknowledgement.match(/[a-f0-9]{12}/)[0], undefined);

  const completed = new Set();
  for (let draw = 0; draw < jobs.length; draw++) {
    let remote;
    for (let attempt = 0; attempt < 100 && !remote; attempt++) {
      const candidate = (await (await web('/state')).json()).job;
      if (candidate && !completed.has(candidate.id)) remote = candidate;
      else await wait();
    }
    assert.ok(remote);
    const match = /成年女性 Coser，扮演《(.+?)》中的「(.+?)」。/.exec(remote.text);
    assert.ok(match, '网页生图请求应包含角色名和作品名');
    const [, work, role] = match;
    const job = jobs.find(item => item.id === remote.id);
    assert.equal(job.sessionId, undefined);
    const eventId = expectedOrigins.get(job.id);
    const member = eventId === 'event-2' ? 'bob' : 'alice';
    assert.equal(job.owner, member);
    assert.equal((await web('/result-asset?id=' + job.id + '&i=0', { method: 'POST', headers: { 'x-bridge-provider': 'chatgpt' }, body: visionPng() })).status, 200);
    assert.equal((await web('/result', { method: 'POST', body: JSON.stringify({ id: job.id, provider: 'chatgpt', threadId: THREAD,
      segments: [{ type: 'image', asset: 0 }] }) })).status, 200);
    completed.add(job.id);
    const index = 2 + draw * 2;
    for (let attempt = 0; attempt < 100 && !replies[index + 1]; attempt++) await wait();
    const parts = replies.slice(index, index + 2);
    assert.deepEqual(parts.map(part => part.msg_type), [7, 2]);
    for (const part of parts) {
      assert.equal(part.channelId, 'target');
      assert.equal(part.event_id, eventId);
      assert.equal(part.msg_id, eventId ? undefined : 'command-1');
    }
    assert.equal(parts[1].msg_seq, parts[0].msg_seq + 1);
    assert.deepEqual(parts[0].media, { file_info: 'coser-image' });
    assert.equal(job.imageCaption, `${role} · 《${work}》`);
    assert.equal(parts[1].markdown.content, `<qqbot-at-user id="${member}" /> ${job.imageCaption}`);
  }
  assert.ok((await settle(app.root)).every(job => job.delivery === 'sent'));
  await onClick(click('interaction-1', 'redelivery-after-send'));
  assert.equal(jobFiles(app.root).length, 3);
  assert.equal(replies.length, 8);
  const commandJob = [...expectedOrigins].find(([, eventId]) => !eventId)[0];
  const replay = { ...message, messageId: 'retry-1' };
  assert.equal(await dispatch(app, replay, '/task retry ' + commandJob), undefined);
  assert.deepEqual(replies.slice(8).map(r => [r.msg_type, r.msg_id]), [[7, 'retry-1'], [2, 'retry-1']]);
  const { imageCaption } = jobs.find(job => job.id === commandJob);
  assert.equal(replies.at(-1).markdown.content, `<qqbot-at-user id="alice" /> ${imageCaption}`);
  assert.equal(jobFiles(app.root).length, 3);
});

test('mentioning only the QQ bot opens the existing group help card', async () => {
  for (const groupFriend of [false, true]) {
    const app = apply({ commandPermissions: true, groupChat: !groupFriend, groupFriendGroups: groupFriend ? ['friends'] : [] });
    const cards = [];
    const bot = { selfId: 'bridge', config: { intents: 1 << 26 }, internal: {
      sendMessage: async (id, data) => { cards.push(data); return { id: 'card' }; },
    } };
    const at = { type: 'at', attrs: { id: bot.selfId } };
    const message = (id, content) => Object.assign(session({ isDirect: false, channelId: 'friends', messageId: id,
      elements: [at, { type: 'text', attrs: { content } }], stripped: { appel: true, content: content.trim() } }), { bot });
    await dispatch(app, message('explicit', '/help'));
    const bare = message('mention', ' \u00a0');
    await dispatch(app, bare);
    if (groupFriend) await dispatch(app, bare);
    assert.deepEqual(cards.map(card => card.msg_id), ['explicit', 'mention']);
    assert.deepEqual(cards[1], { ...cards[0], msg_id: 'mention' });
    assert.deepEqual(jobFiles(app.root), []);
    if (groupFriend) {
      bare.channelId = 'outside';
      await dispatch(app, bare);
      assert.equal(cards.length, 2);
    }
  }
});

test('QQ /help retains the keyboard on a rejected banner and refreshes the material on the next call', async () => {
  const app = apply();
  let lookups = 0;
  const requests = [];
  const bot = {
    http: { get: async () => ({ images: [{ file_name: 'bridge-help-koishi-ssr006.jpg', url: 'qqbot-media://image/v1/ref' + ++lookups }] }) },
    internal: { sendPrivateMessage: async (_, data) => {
      requests.push(data);
      if (requests.length === 1) throw Object.assign(Error('image expired'), { response: { data: { code: 40035009 } } });
      return { id: 'ok' };
    } },
  };
  for (const messageId of ['m1', 'm2']) await dispatch(app, Object.assign(session({ messageId }), { bot }), '/help');
  assert.equal(requests.length, 3);
  assert.match(requests[0].markdown.content, /image\/v1\/ref1/);
  assert.equal(requests[1].markdown.content, requests[0].markdown.content.split('\n\n').slice(1).join('\n\n'));
  assert.deepEqual(requests[1].keyboard, requests[0].keyboard);
  assert.match(requests[2].markdown.content, /image\/v1\/ref2/);
});

test('QQ /help skips the text fallback when the menu has already entered moderation', async () => {
  const app = apply();
  const audit = { code: 304023, data: { message_audit: { audit_id: 'audit' } } };
  for (const sendPrivateMessage of [
    async () => audit,
    async () => { throw Object.assign(Error('pending audit'), { response: { data: audit } }); },
  ]) {
    const direct = Object.assign(session(), { bot: { internal: { sendPrivateMessage } } });
    assert.equal(await dispatch(app, direct, '/help'), undefined);
    assert.equal(direct.seq, 1);
  }
});

test('QQ /help falls back to the same authorized text on explicit Markdown rejections', async () => {
  const app = apply({ commandPermissions: true });
  const expected = await slash(app, '/help');
  for (const sendPrivateMessage of [
    async () => { throw Object.assign(Error('rejected'), { response: { status: 403 } }); },
    async () => ({ code: 40034001 }),
  ]) {
    const direct = Object.assign(session(), { bot: { internal: { sendPrivateMessage } } });
    assert.equal(await dispatch(app, direct, '/help'), expected);
    assert.equal(direct.seq, 1, 'text fallback can use the next reply sequence');
  }
});

test('QQ /help submits one menu when the final acknowledgement is lost or ambiguous', async () => {
  const app = apply();
  for (const ack of [
    async () => { throw Object.assign(Error('connection reset'), { code: 'ECONNRESET' }); },
    async () => { throw Object.assign(Error('timed out'), { response: { status: 408 } }); },
    async () => { throw Object.assign(Error('bad gateway'), { response: { status: 502, data: { code: 40035009 } } }); },
    async () => ({}),
  ]) {
    const submitted = [];
    const direct = Object.assign(session(), { bot: { internal: { sendPrivateMessage: async (_channel, data) => {
      submitted.push(data); return ack();
    } } } });
    assert.equal(await dispatch(app, direct, '/help'), undefined);
    assert.deepEqual(submitted.map(message => message.msg_type), [2]);
  }
});

test('mode help stays concise, advanced commands remain available, and invalid switches do not generate', async t => {
  const provider = await localServer(t), app = apply({ allowedUsers: ['alice'], lmStudioBaseUrl: provider.url, groupChat: true });
  assert.match(await slash(app, '/mode'), /当前模式：聊天/);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
  assert.match(await slash(app, '/mode 工作'), /已切换到工作/);
  assert.deepEqual((await slash(app, '/help')).match(/^\/[a-z]+/gm), ['/help', '/chat', '/mode', '/task', '/skill']);
  assert.match(await slash(app, '/help all'), /\/admin.*reasoning/);
  assert.doesNotMatch(await slash(app, '/help all'), /\/backend/);
  assert.match(await slash(app, '/admin model'), /local-chat/);
  assert.match(await slash(app, '/mode 本地'), /已切换到本地模型：local-chat/);
  const help = await slash(app, '/help'); assert.match(help, /^\/preset/gm); assert.doesNotMatch(help, /^\/(?:model|prompt|draw)/gm);
  assert.match(await slash(app, '/mode Chat'), /已切换到聊天/);
  for (const bad of ['/mode unknown', '/mode 聊天 model', '/mode 本地 a b', '/admin model a b'])
    assert.match(await slash(app, bad), /用法/);
  for (const command of ['/mode 工作', '/admin model local-chat']) {
    assert.equal(await slash(app, command, { userId: 'mallory' }), undefined);
    assert.equal(await slash(app, command, { isDirect: false, stripped: { appel: false, content: command } }), undefined);
  }
  assert.deepEqual(jobFiles(app.root), []);
});

test('notification preferences persist and remain isolated by user and chat', async () => {
  const app = apply({ groupChat: true });
  assert.match(await slash(app, '/notify'), /已关闭/);
  assert.match(await slash(app, '/notify on'), /已开启/);
  assert.match(await slash(app, '/notify wat'), /用法/);
  assert.match(await slash(app, '/notify'), /已开启/);
  assert.match(await slash(app, '/notify', { userId: 'bob' }), /已关闭/);
  assert.match(await slash(app, '/notify', { isDirect: false, channelId: 'group', stripped: { appel: true, content: '/notify' } }), /已关闭/);
  const { Preferences } = require('../src/core/preferences.cjs');
  assert.equal(new Preferences(path.join(app.root, 'preferences.json')).enabled('alice', 'qq:alice'), true);
  assert.match(await dispatch(app, session(), '/notify off'), /已关闭/);
  assert.match(await slash(app, '/notify'), /已关闭/);
  assert.equal(new Preferences(path.join(app.root, 'preferences.json'), true).enabled('alice', 'qq:alice'), false);
  assert.deepEqual(jobFiles(app.root), []);
});

test('slash routing preserves full names, accepts case and whitespace, and rejects extra arguments locally', async () => {
  const app = apply();
  assert.match(await slash(app, '  /CHAT\tNEW\t新 话题  '), /已开启：新 话题/);
  assert.match(await slash(app, '/chat'), /新 话题/);
  assert.match(await slash(app, '/help extra'), /用法：\/help/);
  assert.match(await slash(app, '/task one two'), /用法：\/task/);
  assert.match(await slash(app, '/chat close one two'), /用法：\/chat close/);
  assert.match(await slash(app, '/notify on extra'), /用法：\/notify/);
  assert.match(await slash(app, '/notify'), /已关闭/);
  assert.deepEqual(jobFiles(app.root), []);
});

test('removed legacy slash aliases report unknown command without creating jobs or state', async () => {
  const app = apply();
  for (const text of ['/backend web', '/new 旧名称', '/rename 新名称', '/close', '/status', '/stop', '/retry', '/logs off', '/provider gemini', '/model', '/reasoning high'])
    assert.match(await slash(app, text), /没有这个命令/);
  assert.deepEqual(jobFiles(app.root), []);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
  assert.equal(fs.existsSync(path.join(app.root, 'preferences.json')), false);
});

test('all short commands remain gated by private authorization and group mentions', async () => {
  const app = apply({ allowedUsers: ['alice'], groupChat: true });
  for (const text of ['/help', '/chat new', '/chat', '/chat use id', '/chat rename 名称', '/chat close',
    '/task', '/task stop', '/task retry', '/notify off', '/admin', '/admin provider gemini', '/admin model', '/admin reasoning high',
    '/mode 本地', '/skill', '/skill show summarize-text', '/skill summarize-text', '/skill off', '/preset', '/preset show', '/preset role',
    '/preset create role\n正文', '/preset edit role\n正文', '/preset delete role']) {
    assert.equal(await slash(app, text, { userId: 'mallory' }), undefined);
    assert.equal(await slash(app, text, { isDirect: false, channelId: 'group', stripped: { appel: false, content: text } }), undefined);
  }
  assert.deepEqual(jobFiles(app.root), []);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
  assert.equal(fs.existsSync(path.join(app.root, 'preferences.json')), false);
});
test('/admin reasoning stays local, validates input and follows the selected conversation', async () => {
  const app = apply({ groupChat: true });
  assert.match(await slash(app, '/admin reasoning'), /跟随网页/);
  assert.match(await slash(app, '/admin reasoning wat'), /用法/);
  assert.match(await slash(app, '/admin reasoning high extra'), /用法/);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
  assert.match(await slash(app, '/ADMIN REASONING 高'), /已设为：高/);
  const first = JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json'))).items[0];
  assert.equal(first.contexts.chat.reasoningEffort, 'high');
  assert.match(await slash(app, '/admin reasoning', { userId: 'bob' }), /跟随网页/);
  assert.match(await slash(app, '/admin reasoning', { isDirect: false, channelId: 'group', stripped: { appel: true } }), /跟随网页/);
  await slash(app, '/chat new second');
  assert.match(await slash(app, '/admin reasoning'), /当前会话推理程度：高/);
  await slash(app, `/chat ${first.id}`);
  assert.match(await slash(app, '/admin reasoning'), /当前会话推理程度：高/);
  assert.match(await slash(app, '/admin reasoning default'), /跟随网页/);
  assert.deepEqual(jobFiles(app.root), []);
});

test('/admin reasoning changes only future jobs and the snapshot reaches the browser bridge', async () => {
  const app = apply({ notifyProgress: false });
  const { port, token } = await bridgeOf(app.root);
  const headers = { 'x-bridge-token': token, 'x-bridge-capabilities': 'reasoning', 'Content-Type': 'application/json' };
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

test('native Work reasoning tiers persist across mode switches without leaking into Chat', async () => {
  const app = apply({ notifyProgress: false });
  await slash(app, '/mode 工作');
  assert.match(await slash(app, '/admin reasoning 4'), /已设为：第 4 档/);
  assert.match(await slash(app, '/admin reasoning'), /当前会话推理程度：第 4 档/);
  assert.match(await slash(app, '/chat'), /推理：第 4 档/);
  const saved = JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json'))).items[0];
  assert.equal(saved.contexts.work.reasoningEffort, 'tier-4');
  await slash(app, '/mode 聊天');
  assert.match(await slash(app, '/admin reasoning 4'), /用法/);
  assert.match(await slash(app, '/admin reasoning'), /跟随网页/);
  await slash(app, '/mode 工作');
  assert.match(await slash(app, '/admin reasoning'), /第 4 档/);
  assert.match(await slash(app, '/admin reasoning instant'), /已设为：网页最低档/);
  assert.match(await slash(app, '/admin reasoning pro'), /已设为：网页最高档/);
  assert.deepEqual(jobFiles(app.root), []);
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
  await dispatch(app, s, '/task stop');
  await settle(app.root);
  const jobs = jobFiles(app.root);
  assert.equal(jobs.length, 5);
  assert.match(await slash(app, '/stopping'), /没有这个命令.*\/help/);
  assert.equal(jobFiles(app.root).length, 5);
  assert.deepEqual(jobs.find(j => j.messageId === 'caption').input.map(s => s.type), ['text', 'image']);
  assert.equal(jobs.find(j => j.messageId === 'caption').input[0].text, '/task stop');
});

test('receipts and progress are silent by default and live toggles take effect', async () => {
  const app = apply();
  const { port, token } = await bridgeOf(app.root);
  const beat = () => fetch(`http://127.0.0.1:${port}/state`, { headers: { 'x-bridge-token': token } });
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
  // Move only Date.now forward: no real minute-long sleeps or timeout expiry.
  const [{ startedAt }] = jobFiles(app.root);
  const now = Date.now;
  let elapsed = 59999;
  Date.now = () => startedAt + elapsed;
  try {
    const tick = app.timers.find(t => t.ms === 10000).fn;
    await slash(app, '/notify on');
    await tick();
    assert.deepEqual(s.sent, []);
    await slash(app, '/notify off');
    elapsed = 60000;
    await tick();
    assert.deepEqual(s.sent, []);
    assert.match(await dispatch(app, s, '/task'), /任务/);
    await slash(app, '/notify on');
    await tick();
    await tick();
    assert.deepEqual(s.sent, [`任务 ${job.id} 仍在处理。`]);
    await slash(app, '/notify off');
  } finally { Date.now = now; }
  const response = await fetch(`http://127.0.0.1:${port}/result`, {
    method: 'POST', headers: { 'x-bridge-token': token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: job.id, provider: 'chatgpt', threadId: THREAD, segments: [{ type: 'text', text: '最终结果' }] }),
  });
  assert.equal(response.status, 200);
  await settle(app.root);
  assert.equal(s.sent.at(-1), '最终结果');
  assert.equal(await dispatch(app, s), undefined, 'duplicate deliveries stay silent');
  assert.equal(jobFiles(app.root).length, 1);
});

test('the default notification setting still reports terminal failures', async () => {
  const app = apply();
  const s = session({ elements: [{ type: 'text', attrs: { content: '你好' } }] });
  await dispatch(app, s);
  await settle(app.root);
  assert.equal(s.sent.length, 1);
  assert.match(s.sent[0], /失败/);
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
  const headers = { 'x-bridge-token': token, 'Content-Type': 'application/json' };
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
  const s = session({ isDirect: false, channelId: 'group', stripped: { appel: true },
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
  s.quote = { elements: [{ type: 'text', attrs: { content: '/notify off' } }] };
  await dispatch(app, s);
  assert.equal(jobFiles(app.root).length, 1);
  assert.equal(fs.existsSync(path.join(app.root, 'preferences.json')), false);
});


test('partial QQ delivery resumes at the first unconfirmed segment across repeated commands', async()=>{
 const app=apply({notifyProgress:false,maxTextChars:20});
 const {port,token}=await bridgeOf(app.root);
 const headers={'x-bridge-token':token,'Content-Type':'application/json'};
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
 const {port,token}=await bridgeOf(app.root),headers={'x-bridge-token':token,'Content-Type':'application/json'};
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
 const headers={'x-bridge-token':token,'Content-Type':'application/json'};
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
 const {port,token}=await bridgeOf(app.root),headers={'x-bridge-token':token,'Content-Type':'application/json'};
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
 const headers={'x-bridge-token':token,'Content-Type':'application/json'};
 const state=async()=> (await fetch(`http://127.0.0.1:${port}/state`,{headers})).json();
 await state();const s=session({elements:[{type:'text',attrs:{content:'running'}}]});
 await dispatch(app,s);await wait();
 const {job}=await state();
 assert.match(await dispatch(app,s,'/task'),/网页处理中/);
 assert.match(await dispatch(app,s,'/chat close'),/仍在处理消息/);
 assert.equal(await dispatch(app,session({userId:'bob'}),`/task stop ${job.id}`),'未找到你的任务');
 assert.match(await dispatch(app,s,'/task stop'),/已请求停止/);
 assert.equal((await state()).job.cancelled,true);
 await fetch(`http://127.0.0.1:${port}/failure`,{method:'POST',headers,body: JSON.stringify({id:job.id,provider:'chatgpt',message:'任务已取消'})});
 const [ended]=await settle(app.root);assert.equal(ended.status,'cancelled');
 assert.match(await dispatch(app,s,'/task stop'),/已结束/);
});

async function localServer(t, onChat) {
  const requests = [];
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const part of req) chunks.push(part);
    res.setHeader('Content-Type', 'application/json');
    if (req.url === '/v1/models') return res.end('{"data":[{"id":"local-chat"},{"id":"text-embedding-nomic"}]}');
    if (req.url === '/api/v1/models') return res.end('{"models":[{"key":"local-chat","capabilities":{"vision":true}}]}');
    const body = JSON.parse(Buffer.concat(chunks).toString()); requests.push(body);
    if (onChat) return onChat(body, res);
    const content = body.messages.at(-1).content;
    res.end(JSON.stringify({ choices: [{ message: { content: Array.isArray(content) ? '本地图片回答' : '本地回答 ' + content }, finish_reason: 'stop' }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { url: `http://127.0.0.1:${server.address().port}/v1`, requests };
}

test('three modes route through shared delivery, resume separate histories after restart and never send skills in Chat', async t => {
  const provider = await localServer(t);
  let app = apply({ lmStudioBaseUrl: provider.url, notifyProgress: false });
  const workThread = '99999999-2222-3333-4444-555555555555';
  const webTurn = async (text, mode, threadId, expectedThread, skill) => {
    const { port, token } = await bridgeOf(app.root);
    const call = async (route, body) => (await fetch(`http://127.0.0.1:${port}` + route, {
      method: body ? 'POST' : 'GET', headers: { 'x-bridge-token': token, 'x-bridge-capabilities': 'web-modes,native-skills,reasoning', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })).json();
    await call('/state');
    const s = session({ messageId: text, elements: [{ type: 'text', attrs: { content: text } }] });
    assert.equal(await dispatch(app, s), undefined);
    let job;
    for (let i = 0; i < 100 && !job; i++) { job = (await call('/state')).job; if (!job) await wait(); }
    assert.ok(job); assert.equal(job.mode, mode); assert.equal(job.threadId, expectedThread || '');
    assert.equal(job.text, text); assert.equal(job.skill?.name, skill);
    assert.match(await slash(app, '/mode 本地'), /正在处理任务/);
    assert.match(await slash(app, '/skill summarize-text'), /正在处理任务/);
    await call('/result', { id: job.id, provider: 'chatgpt', threadId, segments: [{ type: 'text', text: mode + ' reply' }] });
    await settle(app.root); assert.deepEqual(s.sent, [mode + ' reply']); return job;
  };
  const first = await webTurn('Chat first', 'chat', THREAD, undefined);
  await slash(app, '/mode 工作'); await webTurn('Work first', 'work', workThread, undefined);
  await slash(app, '/skill summarize-text'); await slash(app, '/mode 本地');
  const localText = async text => {
    const s = session({ messageId: text, elements: [{ type: 'text', attrs: { content: text } }] });
    assert.equal(await dispatch(app, s), undefined); await settle(app.root);
    assert.deepEqual(s.sent, ['本地回答 ' + text]);
  };
  await localText('Local first'); assert.equal(provider.requests[0].messages.length, 1);
  await slash(app, '/mode 聊天');
  // Chat must not load a remembered Work skill or inject it as plain text.
  const skillFile = path.join(app.root, 'skills', 'summarize-text', 'SKILL.md');
  const content = fs.readFileSync(skillFile); fs.unlinkSync(skillFile);
  await webTurn('Chat second', 'chat', THREAD, THREAD); fs.writeFileSync(skillFile, content);
  const root = app.root; for (const dispose of app.disposes) dispose();
  // Port 0 chooses a new endpoint on restart; wait for its fresh port record.
  fs.rmSync(path.join(root, 'web-bridge-port'));
  app = apply({ dataDir: root, lmStudioBaseUrl: provider.url, notifyProgress: false });
  await slash(app, '/mode 工作'); await webTurn('Work second', 'work', workThread, workThread, 'summarize-text');
  await slash(app, '/mode 本地'); await localText('Local second');
  assert.deepEqual(provider.requests[1].messages.map(message => message.content), ['Local first', '本地回答 Local first', 'Local second']);
  const sessionId = jobFiles(root).find(job => job.id === first.id).sessionId;
  assert.ok(sessionId); assert.ok(jobFiles(root).every(job => job.sessionId === sessionId));
  const saved = JSON.parse(fs.readFileSync(path.join(root, 'conversations.json'))).items[0];
  assert.equal(saved.contexts.chat.webThreadId, THREAD); assert.equal(saved.contexts.work.webThreadId, workThread);
  assert.equal(saved.contexts.local.skill, undefined); assert.equal(saved.contexts.work.skill, 'summarize-text');
});

test('mode switching is blocked while image preparation owns the conversation', async () => {
  const { createBot } = require('../src/app/bot.cjs');
  const { Conversations } = require('../src/core/conversations.cjs');
  const { normalizeConfig } = require('../src/core/config.cjs');
  const { downloadImage } = require('../src/lib/image.cjs');
  const root = temp(), file = path.join(root, 'conversations.json');
  const id = '01234567';
  fs.writeFileSync(file, JSON.stringify({ version: 2,
    items: ['alice', 'bob'].map(owner => ({ owner, chat: 'qq:' + owner, id, name: owner, mode: 'chat', contexts: { chat: {}, work: {}, local: {} } })),
    current: { '["alice","qq:alice"]': id, '["bob","qq:bob"]': id } }));
  const chats = new Conversations(file);
  const config = normalizeConfig({ allowedUsers: ['alice'], dataDir: root, notifyProgress: false }, root);
  let release; const gate = new Promise(resolve => { release = resolve; });
  const bot = createBot(config, { chats, presets: {}, skills: {}, preferences: { enabled: () => false },
    ...require('./helpers/adapters.cjs').adapters({ chats, config, web: { run: async () => { throw Error('offline'); }, close: () => {} }, local: {} }), logger: { warn: () => {} },
    imageLoader: async (...args) => { await gate; return downloadImage(...args); } });
  const s = session({ messageId: 'preparing', elements: [{ type: 'img', attrs: { src: png() } }] });
  try {
    const pending = bot.forward(s);
    assert.equal(bot.busy(bot.currentChat(s).id), true);
    await assert.rejects(bot.switchMode(s, 'work'), /正在处理任务/);
    const other = session({ userId: 'bob', channelId: 'bob' });
    assert.equal(bot.busy(bot.currentChat(other)), false);
    assert.match(await bot.switchMode(other, 'work'), /工作/);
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
  assert.match(await slash(app, '/skill', { isDirect: false, channelId: 'group', stripped: { appel: true } }), /未启用/);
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
    method: body ? 'POST' : 'GET', headers: { 'x-bridge-token': token, 'x-bridge-capabilities': 'reasoning,native-skills,web-modes', 'Content-Type': 'application/json' },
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

test('LM Studio receives the selected skill with presets while user history stays original; invalid skills never submit', async t => {
  const provider = await localServer(t), app = apply({ lmStudioBaseUrl: provider.url, notifyProgress: false });
  await slash(app, '/mode 本地'); await slash(app, '/preset create role\n保持角色口吻。');
  await slash(app, '/preset role'); await slash(app, '/skill summarize-text');
  const s = session({ messageId: 'skill-first', elements: [{ type: 'text', attrs: { content: '我的原文材料' } }] });
  await dispatch(app, s); await settle(app.root);
  const messages = provider.requests[0].messages;
  assert.equal(messages[0].role, 'system');
  assert.match(messages[0].content, /保持角色口吻[\s\S]*summarize-text/);
  assert.equal(messages[1].content, '我的原文材料');
  const first = jobFiles(app.root)[0];
  assert.match(await slash(app, `/task ${first.id}`), /技能：summarize-text（版本/);
  const file = path.join(app.root, 'skills', 'summarize-text', 'SKILL.md');
  const original = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, original + '\n编辑后的规则。');
  s.messageId = 'skill-edited'; await dispatch(app, s); await settle(app.root);
  assert.match(provider.requests[1].messages[0].content, /编辑后的规则/);
  assert.equal(provider.requests[1].messages[1].content, '我的原文材料');
  assert.doesNotMatch(jobFiles(app.root).find(j => j.id === first.id).skill.instructions, /编辑后的规则/);
  fs.writeFileSync(file, original + '\n' + '字'.repeat(12500));
  s.messageId = 'skill-overflow'; assert.match(await dispatch(app, s), /上下文字数/);
  fs.unlinkSync(file); s.messageId = 'skill-missing';
  assert.match(await dispatch(app, s), /未找到技能/); assert.equal(provider.requests.length, 2);
  assert.equal(jobFiles(app.root).length, 2);
  await slash(app, '/skill off'); s.messageId = 'skill-off';
  await dispatch(app, s); await settle(app.root);
  assert.equal(provider.requests.at(-1).messages[0].content, '保持角色口吻。');
});

test('queued messages retain their skill and busy conversations refuse skill switches', async t => {
  let reached, release;
  const started = new Promise(resolve => { reached = resolve; });
  const provider = await localServer(t, (body, res) => {
    if (!release) { release = () => res.end('{"choices":[{"message":{"content":"done"}}]}'); reached(); }
    else res.end('{"choices":[{"message":{"content":"done"}}]}');
  });
  const app = apply({ lmStudioBaseUrl: provider.url, notifyProgress: false });
  const a = session({ messageId: 'skill-running', elements: [{ type: 'text', attrs: { content: 'a' } }] });
  const b = session({ userId: 'bob', messageId: 'skill-queued', elements: [{ type: 'text', attrs: { content: 'b' } }] });
  for (const s of [a, b]) { await dispatch(app, s, '/mode 本地'); await dispatch(app, s, '/skill summarize-text'); }
  await dispatch(app, a); await started; await dispatch(app, b);
  assert.equal(jobFiles(app.root).find(j => j.messageId === b.messageId).status, 'queued');
  assert.match(await dispatch(app, a, '/skill off'), /正在处理任务/);
  assert.match(await dispatch(app, b, '/skill off'), /正在处理任务/);
  assert.match(await dispatch(app, b, '/skill show'), /summarize-text/);
  fs.unlinkSync(path.join(app.root, 'skills', 'summarize-text', 'SKILL.md'));
  release(); await settle(app.root);
  assert.equal(provider.requests.length, 2);
  assert.equal(provider.requests[0].messages[0].content, provider.requests[1].messages[0].content);
  assert.ok(jobFiles(app.root).every(j => j.skill.instructions.length > 0 && j.delivery === 'sent'));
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

test('QQ-created presets are public, creator-managed and selected independently by each user and session', async t => {
  const provider = await localServer(t);
  const config = { lmStudioBaseUrl: provider.url, notifyProgress: false, groupChat: true };
  const app = apply(config);
  const alice = session({ elements: [{ type: 'text', attrs: { content: '只有甲知道的秘密' } }] });
  const bob = session({ userId: 'bob', messageId: 'bob-first', elements: [{ type: 'text', attrs: { content: '乙的对话' } }] });
  assert.match(await dispatch(app, alice, '/preset create 共享角色\n你扮演角色甲。'), /已创建公共预设/);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false, 'creating a preset does not create or change a conversation');
  assert.match(await dispatch(app, alice, '/preset'), /共享角色 \[我创建\]/);
  assert.match(await dispatch(app, bob, '/preset'), /共享角色 \[公共\]/);
  assert.match(await dispatch(app, bob, '/preset show 共享角色'), /你扮演角色甲/);
  const file = path.join(app.root, 'presets', '共享角色.md'), before = fs.readFileSync(file);
  assert.match(await dispatch(app, bob, '/preset edit 共享角色\n覆盖'), /只有创建者/);
  assert.match(await dispatch(app, bob, '/preset delete 共享角色'), /只有创建者/);
  assert.match(await dispatch(app, bob, '/preset create 共享角色\n覆盖'), /同名/);
  assert.deepEqual(fs.readFileSync(file), before); assert.deepEqual(jobFiles(app.root), []);
  for (const s of [alice, bob]) {
    await dispatch(app, s, '/mode 本地'); await dispatch(app, s, '/preset 共享角色');
    await dispatch(app, s); await settle(app.root);
  }
  assert.deepEqual(provider.requests.map(r => r.messages[0].content), ['你扮演角色甲。', '你扮演角色甲。']);
  assert.equal(provider.requests[1].messages.length, 2); assert.doesNotMatch(JSON.stringify(provider.requests[1]), /只有甲知道/);
  assert.doesNotMatch(provider.requests[1].messages[0].content, /koishi-preset|owner/);
  assert.match(await dispatch(app, alice, '/preset edit 共享角色\n你扮演角色乙。'), /已更新/);
  bob.messageId = 'bob-edited'; await dispatch(app, bob); await settle(app.root);
  assert.equal(provider.requests.at(-1).messages[0].content, '你扮演角色乙。');
  assert.doesNotMatch(JSON.stringify(provider.requests.at(-1)), /只有甲知道/);
  assert.match(await dispatch(app, bob, '/chat new 独立剧情'), /沿用本地预设：共享角色/);
  bob.messageId = 'bob-new'; await dispatch(app, bob); await settle(app.root);
  assert.equal(provider.requests.at(-1).messages.length, 2);
  await dispatch(app, bob, '/preset create 乙的角色\n乙自己的设定');
  await dispatch(app, bob, '/preset 乙的角色');
  assert.match(await dispatch(app, alice, '/preset'), /当前本地预设：共享角色/);
  for (const dispose of app.disposes) dispose();
  const rebooted = apply({ ...config, dataDir: app.root });
  assert.match(await dispatch(rebooted, bob, '/preset'), /当前本地预设：乙的角色/);
  assert.match(await dispatch(rebooted, bob, '/preset edit 共享角色\n覆盖'), /只有创建者/);
  assert.match(await dispatch(rebooted, alice, '/preset edit 共享角色\n重启后的设定'), /已更新/);
  await dispatch(rebooted, bob, '/preset 共享角色');
  assert.match(await dispatch(rebooted, alice, '/preset delete 共享角色'), /已删除公共预设/);
  const calls = provider.requests.length, jobs = jobFiles(app.root).length;
  bob.messageId = 'deleted-template'; assert.match(await dispatch(rebooted, bob), /未找到预设/);
  assert.equal(provider.requests.length, calls); assert.equal(jobFiles(app.root).length, jobs);
  assert.equal(fs.existsSync(path.join(app.root, 'presets', '乙的角色.md')), true);
});

test('public preset command syntax, pagination and text escaping work without generating or changing selection', async () => {
  const app = apply();
  const name = '带 空格的角色';
  const prompt = '😀'.repeat(3200) + '\n末尾<at id="bot"/> &内容';
  assert.match(await slash(app, `/preset create ${name}\n${prompt}`), /已创建/);
  const first = await slash(app, `/preset show ${name}`);
  const pages = Number(/第 1\/(\d+) 页/.exec(first)[1]); assert.ok(pages > 1);
  for (let page = 1; page <= pages; page++) {
    const result = await slash(app, `/preset show --page ${page} ${name}`);
    assert.ok(result.length <= 1500);
    assert.doesNotMatch(result, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])/);
    if (page === pages) assert.match(result, /末尾&lt;at id="bot"\/&gt; &amp;内容/);
  }
  assert.match(await slash(app, `/preset show --page ${pages + 1} ${name}`), /只有.*页/);
  for (let i = 0; i < 16; i++) await slash(app, `/preset create 角色${i}\n设定`);
  assert.match(await slash(app, '/preset list 2'), /第 2\/2 页/);
  for (const value of ['create 名称', 'edit 名称', 'delete', 'delete 名称\n正文', 'show 名称\n正文', 'show --page 0', 'list zero', 'off extra'])
    assert.match(await slash(app, '/preset ' + value), /用法/);
  assert.match(await slash(app, '/preset create 超长\n' + '字'.repeat(8001)), /最多 8000/);
  assert.equal(fs.existsSync(path.join(app.root, 'presets', '超长.md')), false);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
  assert.deepEqual(jobFiles(app.root), []);
});

test('group members can publish public presets only when mentioned; other users can view but cannot manage them', async () => {
  const app = apply({ allowedUsers: ['alice'], groupChat: true });
  const command = '/preset create 群角色\n群里创建的公共角色';
  const member = { userId: 'group-bob', isDirect: false, channelId: 'group', stripped: { appel: true } };
  assert.equal(await slash(app, command, { userId: 'group-bob' }), undefined);
  assert.equal(await slash(app, command, { ...member, stripped: { appel: false } }), undefined);
  assert.equal(fs.readdirSync(path.join(app.root, 'presets')).length, 0);
  assert.match(await slash(app, command, member), /已创建公共预设/);
  assert.match(await slash(app, '/preset show 群角色'), /群里创建的公共角色/);
  assert.match(await slash(app, '/preset edit 群角色\n覆盖'), /只有创建者/);
  assert.match(await slash(app, '/preset delete 群角色', member), /已删除公共预设/);
  assert.equal(fs.readdirSync(path.join(app.root, 'presets')).length, 0);
  assert.deepEqual(jobFiles(app.root), []);
});

test('preset commands bind per conversation, reread local edits, inherit on /new and survive plugin restart', async t => {
  const provider = await localServer(t);
  const config = { lmStudioBaseUrl: provider.url, notifyProgress: false, groupChat: true };
  const app = apply(config);
  const file = name => path.join(app.root, 'presets', name + '.md');
  fs.writeFileSync(file('角色 A'), '设定 A'); fs.writeFileSync(file('角色 B'), '设定 B');
  assert.match(await slash(app, '/preset'), /未启用[\s\S]*角色 A[\s\S]*角色 B/);
  assert.match(await slash(app, '/preset 角色 A'), /已选择本地预设：角色 A[\s\S]*\/mode 本地/);
  assert.match(await slash(app, '/preset show'), /设定 A/);
  assert.deepEqual(jobFiles(app.root), [], 'preset commands never invoke either backend');
  await slash(app, '/mode 本地');
  assert.match(await slash(app, '/task'), /当前本地预设：角色 A/);
  const s = session({ elements: [{ type: 'text', attrs: { content: '第一轮' } }] });
  await dispatch(app, s); await settle(app.root);
  const first = jobFiles(app.root)[0];
  assert.deepEqual(provider.requests[0].messages[0], { role: 'system', content: '设定 A' });
  assert.match(await slash(app, `/task ${first.id}`), /本地预设：角色 A（版本/);
  fs.writeFileSync(file('角色 A'), '编辑后的 A');
  s.messageId = 'preset-edited'; await dispatch(app, s); await settle(app.root);
  assert.equal(provider.requests[1].messages[0].content, '编辑后的 A');
  assert.equal(jobFiles(app.root).find(j => j.id === first.id).preset.prompt, '设定 A');
  assert.match(await slash(app, '/chat new 新剧情'), /沿用本地预设：角色 A/);
  s.messageId = 'preset-new'; await dispatch(app, s); await settle(app.root);
  assert.equal(provider.requests[2].messages.length, 2, '/chat new starts with system and current user only');
  assert.equal(provider.requests[2].messages[0].content, '编辑后的 A');
  assert.match(await slash(app, '/preset 角色 B'), /已选择本地预设：角色 B/);
  assert.match(await slash(app, '/preset', { userId: 'bob' }), /未启用/);
  assert.match(await slash(app, '/preset', { isDirect: false, channelId: 'group', stripped: { appel: true } }), /未启用/);
  assert.match(await slash(app, `/chat ${first.sessionId}`, { userId: 'bob' }), /未找到/);
  assert.match(await slash(app, '/chat'), /本地预设：角色 A[\s\S]*本地预设：角色 B/);
  await slash(app, `/chat ${first.sessionId}`);
  assert.match(await slash(app, '/preset'), /当前本地预设：角色 A/);
  await slash(app, '/preset off');
  s.messageId = 'preset-off'; await dispatch(app, s); await settle(app.root);
  assert.equal(provider.requests.at(-1).messages.some(m => m.role === 'system'), false);
  const conversations = JSON.parse(fs.readFileSync(path.join(app.root, 'conversations.json')));
  const second = conversations.items.find(c => c.id !== first.sessionId && c.owner === 'alice' && c.chat === 'qq:alice');
  await slash(app, `/chat ${second.id}`);
  for (const dispose of app.disposes) dispose();
  const rebooted = apply({ ...config, dataDir: app.root });
  assert.match(await slash(rebooted, '/preset show'), /当前本地预设：角色 B[\s\S]*设定 B/);
  await slash(rebooted, '/mode 聊天');
  s.messageId = 'preset-web'; await dispatch(rebooted, s); await settle(rebooted.root);
  assert.equal(jobFiles(app.root).find(j => j.messageId === 'preset-web').preset, undefined, 'saved local presets never enter web tasks');
  assert.match(await slash(rebooted, '/chat new 网页新会话'), /沿用本地预设：角色 B/);
});

test('LM Studio desktop presets apply prompt and sampling parameters through QQ and keep per-task snapshots', async t => {
  const provider = await localServer(t);
  const root = temp();
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'desktop-presets');
  fs.mkdirSync(dir);
  const file = path.join(dir, 'arbitrary-filename.preset.json');
  const write = fields => fs.writeFileSync(file, JSON.stringify({
    name: '故事助手', operation: { fields: Object.entries(fields).map(([key, value]) => ({ key: 'llm.prediction.' + key, value })) },
    load: { fields: [{ key: 'llm.load.contextLength', value: 9999 }] },
  }));
  write({ systemPrompt: '桌面提示词', temperature: 0.4, topKSampling: 24,
    topPSampling: { checked: true, value: 0.9 }, repeatPenalty: { checked: false, value: 1.2 },
    'llama.presencePenalty': { checked: true, value: 0.35 }, maxPredictedTokens: { checked: true, value: 90 },
    minPSampling: { checked: true, value: 0.06 } });
  const config = { dataDir: root, lmStudioPresetsDir: dir, lmStudioDefaultPreset: 'lmstudio/故事助手',
    lmStudioBaseUrl: provider.url, lmStudioMaxTokens: 120, notifyProgress: false };
  const app = apply(config);
  fs.writeFileSync(path.join(root, 'presets', '故事助手.md'), '插件提示词');
  assert.match(await slash(app, '/preset list'), /lmstudio\/故事助手 \[LM Studio\]/);
  assert.match(await slash(app, '/preset show 故事助手'), /插件提示词/);
  assert.match(await slash(app, '/preset show lmstudio/故事助手'), /"temperature":0\.4[\s\S]*桌面提示词/);
  assert.match(await slash(app, '/preset edit lmstudio/故事助手\n改写'), /请在 LM Studio/);
  assert.match(await slash(app, '/preset delete lmstudio/故事助手'), /请在 LM Studio/);
  await slash(app, '/mode 本地');
  assert.match(await slash(app, '/preset show'), /当前本地预设：lmstudio\/故事助手[\s\S]*桌面提示词/);
  assert.match(await slash(app, '/task'), /当前本地预设：lmstudio\/故事助手/);
  const s = session({ elements: [{ type: 'text', attrs: { content: '第一轮' } }] });
  await dispatch(app, s); await settle(root);
  const [first] = jobFiles(root);
  const { messages, ...params } = provider.requests[0];
  assert.deepEqual(messages[0], { role: 'system', content: '桌面提示词' });
  assert.deepEqual(params, { model: first.model, stream: false, temperature: 0.4, top_k: 24,
    top_p: 0.9, repeat_penalty: 1, presence_penalty: 0.35, max_tokens: 90 });

  write({ systemPrompt: '桌面提示词', temperature: 0.6, maxPredictedTokens: { checked: true, value: 200 } });
  assert.match(await slash(app, '/chat new 新话题'), /沿用本地预设：lmstudio\/故事助手/);
  s.messageId = 'desktop-preset-edited';
  await dispatch(app, s); await settle(root);
  const edited = jobFiles(root).find(job => job.messageId === s.messageId);
  assert.notEqual(edited.preset.revision, first.preset.revision, 'a parameter-only edit changes the revision');
  assert.equal(jobFiles(root).find(job => job.id === first.id).preset.request.temperature, 0.4);
  assert.equal(provider.requests[1].temperature, 0.6);
  assert.equal(provider.requests[1].max_tokens, 120);
  assert.equal(provider.requests[1].messages.length, 2);

  write({ temperature: 0 });
  s.messageId = 'desktop-preset-sampling-only';
  await dispatch(app, s); await settle(root);
  assert.equal(provider.requests[2].temperature, 0);
  assert.equal(provider.requests[2].messages.some(message => message.role === 'system'), false);

  await slash(app, '/preset off');
  for (const dispose of app.disposes) dispose();
  const rebooted = apply(config);
  assert.match(await slash(rebooted, '/preset list'), /当前本地预设：未启用/);
  await slash(rebooted, '/chat new 关闭预设');
  s.messageId = 'desktop-preset-off';
  await dispatch(rebooted, s); await settle(root);
  assert.equal(provider.requests[3].temperature, undefined);
  assert.equal(provider.requests[3].max_tokens, 120);

  assert.match(await slash(rebooted, '/preset 故事助手'), /已选择本地预设：故事助手/);
  s.messageId = 'desktop-preset-override';
  await dispatch(rebooted, s); await settle(root);
  assert.equal(provider.requests[4].messages[0].content, '插件提示词');
  assert.equal(provider.requests[4].temperature, undefined);
});

test('queued local messages keep their original preset when files change; switching waits until the task ends', async t => {
  let reached, release;
  const started = new Promise(resolve => { reached = resolve; });
  const provider = await localServer(t, (body, res) => {
    if (!release) { release = () => res.end('{"choices":[{"message":{"content":"done"}}]}'); reached(); }
    else res.end('{"choices":[{"message":{"content":"done"}}]}');
  });
  const app = apply({ lmStudioBaseUrl: provider.url, notifyProgress: false });
  await slash(app, '/preset create role\noriginal');
  const a = session({ messageId: 'preset-running', elements: [{ type: 'text', attrs: { content: 'a' } }] });
  await dispatch(app, a, '/mode 本地'); await dispatch(app, a, '/preset role');
  await dispatch(app, a); await started;
  const b = session({ userId: 'bob', messageId: 'preset-queued', elements: [{ type: 'text', attrs: { content: 'b' } }] });
  await dispatch(app, b, '/mode 本地'); await dispatch(app, b, '/preset role'); await dispatch(app, b);
  assert.equal(jobFiles(app.root).find(j => j.messageId === b.messageId).status, 'queued');
  assert.match(await dispatch(app, a, '/preset off'), /正在处理任务/);
  assert.match(await dispatch(app, b, '/preset off'), /正在处理任务/);
  assert.match(await dispatch(app, a, '/preset edit role\nedited'), /已更新/);
  assert.match(await dispatch(app, a, '/preset delete role'), /已删除/);
  release(); await settle(app.root);
  assert.deepEqual(provider.requests.map(body => body.messages[0].content), ['original', 'original']);
  assert.equal(jobFiles(app.root).find(j => j.messageId === b.messageId).preset.prompt, 'original');
  assert.match(await dispatch(app, b, '/preset show'), /未找到预设/);
});

test('missing or invalid selected presets and preset budget overflow never submit an unconfigured message', async t => {
  const provider = await localServer(t);
  const app = apply({ lmStudioBaseUrl: provider.url, lmStudioHistoryChars: 1500 });
  const file = path.join(app.root, 'presets', 'role.md'); fs.writeFileSync(file, 'a'.repeat(1498));
  assert.match(await slash(app, '/preset ../secret'), /预设名称/);
  assert.match(await slash(app, '/preset missing'), /未找到预设/);
  assert.equal(fs.existsSync(path.join(app.root, 'conversations.json')), false);
  await slash(app, '/preset role'); await slash(app, '/mode 本地');
  assert.match(await slash(app, '/preset show'), /预览已分页/);
  const s = session({ elements: [{ type: 'text', attrs: { content: 'too long' } }] });
  assert.match(await dispatch(app, s), /上下文字数/);
  fs.writeFileSync(file, ''); assert.match(await dispatch(app, s), /非空/);
  fs.unlinkSync(file); assert.match(await dispatch(app, s), /未找到预设/);
  assert.equal(provider.requests.length, 0); assert.deepEqual(jobFiles(app.root), []);
  await slash(app, '/preset off');
  await dispatch(app, s); await settle(app.root);
  assert.equal(provider.requests.length, 1); assert.equal(provider.requests[0].messages.length, 1);
});

test('LM Studio commands drive continuous chat, isolate users and inherit the local mode on /chat new', async t => {
  const provider = await localServer(t);
  const app = apply({ lmStudioBaseUrl: provider.url, notifyProgress: false });
  const s = session({ elements: [{ type: 'text', attrs: { content: '暗号 8427' } }] });
  await dispatch(app, s, '/admin reasoning high');
  assert.match(await dispatch(app, s, '/mode 本地'), /已切换到本地模型：local-chat/);
  assert.equal(jobFiles(app.root).length, 0);
  assert.match(await dispatch(app, s, '/admin reasoning medium'), /使用本地模型设置/);
  assert.match(await dispatch(app, s, '/task'), /LM Studio 已连接/);
  await dispatch(app, s); await settle(app.root);
  assert.equal(s.sent.at(-1), '本地回答 暗号 8427');
  assert.equal(s.sent.length, 1, '/notify off behavior applies to local inference');
  const first = jobFiles(app.root)[0]; assert.equal(first.backend, 'lmstudio'); assert.equal(first.reasoningEffort, undefined);
  assert.match(await dispatch(app, s, '/chat'), /\[LM Studio：local-chat\]/);
  s.messageId = 'local-2'; s.elements = [{ type: 'text', attrs: { content: '暗号是什么？' } }];
  await dispatch(app, s); await settle(app.root);
  assert.deepEqual(provider.requests[1].messages.map(m => m.content), ['暗号 8427', '本地回答 暗号 8427', '暗号是什么？']);
  const beforeRetry = provider.requests.length;
  assert.equal(await dispatch(app, s, '/task retry'), undefined);
  assert.equal(provider.requests.length, beforeRetry, '/task retry must deliver stored output without inference');
  const other = session({ userId: 'bob', channelId: 'bob', messageId: 'other-1', elements: [{ type: 'text', attrs: { content: '你好' } }] });
  await dispatch(app, other, '/mode 本地'); await dispatch(app, other); await settle(app.root);
  assert.equal(provider.requests.at(-1).messages.length, 1);
  assert.match(await dispatch(app, s, '/chat new 新话题'), /已开启/);
  assert.match(await dispatch(app, s, '/mode'), /当前模式：本地模型/);
  s.messageId = 'local-new'; await dispatch(app, s); await settle(app.root);
  assert.equal(provider.requests.at(-1).messages.length, 1);
  await dispatch(app, s, `/chat ${first.sessionId}`);
  assert.match(await dispatch(app, s, '/mode 聊天'), /已切换到聊天/);
  assert.match(await dispatch(app, s, '/admin reasoning'), /推理程度：高/);
  await dispatch(app, s, '/mode 本地');
  s.messageId = 'local-return'; await dispatch(app, s); await settle(app.root);
  assert.equal(provider.requests.at(-1).messages.length, 5, 'returning to local restores its prior context');
});

test('QQ image/text messages reach local vision inference and text follow-ups retain the original images', async t => {
  const provider = await localServer(t);
  const app = apply({ lmStudioBaseUrl: provider.url, notifyProgress: false });
  const bytes = visionPng({ width: 64, height: 40 }), src = 'data:image/png;base64,' + bytes.toString('base64');
  const s = session({ messageId: 'vision-qq-1', elements: [
    { type: 'text', attrs: { content: '看左图' } }, { type: 'img', attrs: { src } },
    { type: 'text', attrs: { content: '再看右图' } }, { type: 'img', attrs: { src } },
  ] });
  assert.match(await dispatch(app, session(), '/mode 本地'), /已切换到本地模型/); await dispatch(app, s);
  const [first] = await settle(app.root);
  assert.equal(first.status, 'ready'); assert.equal(s.sent.at(-1), '本地图片回答');
  const content = provider.requests[0].messages[0].content;
  assert.deepEqual(content.map(p => p.type), ['text', 'image_url', 'text', 'image_url']);
  assert.equal(content[1].image_url.url, src);
  s.messageId = 'vision-qq-2'; s.elements = [{ type: 'text', attrs: { content: '左边是什么颜色？' } }];
  await dispatch(app, s); await settle(app.root);
  assert.deepEqual(provider.requests[1].messages[0].content, content);
  assert.equal(provider.requests[1].messages.at(-1).content, '左边是什么颜色？');
  const before = provider.requests.length; await dispatch(app, s, '/task retry');
  assert.equal(provider.requests.length, before);
});

test('QQ image-only and quoted images keep their labels and pixels on the local backend', async t => {
  const provider = await localServer(t);
  const app = apply({ lmStudioBaseUrl: provider.url, notifyProgress: false });
  const src = 'data:image/png;base64,' + visionPng({ width: 64, height: 40 }).toString('base64');
  const s = session({ messageId: 'only-qq-image', elements: [{ type: 'img', attrs: { src } }] });
  assert.match(await dispatch(app, session(), '/mode 本地'), /已切换到本地模型/); await dispatch(app, s); await settle(app.root);
  assert.deepEqual(provider.requests[0].messages[0].content.map(p => p.type), ['image_url']);
  s.messageId = 'quoted-qq-image'; s.elements = [{ type: 'text', attrs: { content: '这是什么？' } }];
  s.quote = { elements: [{ type: 'img', attrs: { src } }] };
  await dispatch(app, s); await settle(app.root);
  const last = provider.requests[1].messages.at(-1).content;
  assert.match(last.filter(p => p.type === 'text').map(p => p.text).join('\n'), /引用消息[\s\S]*本次消息[\s\S]*这是什么/);
  assert.equal(last.find(p => p.type === 'image_url').image_url.url, src);
});

test('local cancellation aborts HTTP, prevents mode changes while busy and leaves history untouched', async t => {
  let reached; const started = new Promise(resolve => { reached = resolve; });
  const provider = await localServer(t, () => reached());
  const app = apply({ lmStudioBaseUrl: provider.url, notifyProgress: false });
  const s = session({ elements: [{ type: 'text', attrs: { content: '慢请求' } }] });
  await dispatch(app, s, '/mode 本地'); await dispatch(app, s); await started;
  assert.match(await dispatch(app, s, '/task'), /LM Studio处理中/);
  assert.match(await dispatch(app, s, '/mode 聊天'), /正在处理任务/);
  assert.match(await dispatch(app, s, '/task stop'), /停止本地模型/);
  const [cancelled] = await settle(app.root); assert.equal(cancelled.status, 'cancelled');
  assert.equal(fs.existsSync(path.join(app.root, 'lmstudio')), false);
  assert.match(await dispatch(app, s, '/mode 聊天'), /已切换到聊天/);
  assert.equal(provider.requests.length, 1);
});

test('a failed or racing model lookup never changes mode or submits a task', async t => {
  const provider = await localServer(t);
  const app = apply({ lmStudioBaseUrl: provider.url });
  const s = session();
  assert.match(await dispatch(app, s, '/mode 本地 missing'), /未提供聊天模型/);
  assert.match(await dispatch(app, s, '/mode'), /当前模式：聊天/);
  assert.match(await dispatch(app, s, '/mode invalid'), /用法/);
  assert.equal(jobFiles(app.root).length, 0);
  const changing = dispatch(app, s, '/mode 本地');
  await dispatch(app, s, '/chat new other');
  assert.match(await changing, /状态已变化/);
  assert.match(await dispatch(app, s, '/mode'), /当前模式：聊天/);
});

test('Gemini commands route through real HTTP and retain its own context across provider switches',async()=>{
 const app=apply({defaultWebProvider:'gemini',notifyProgress:false});
 assert.match(await slash(app,'/admin provider'),/gemini/);assert.match(await slash(app,'/admin reasoning'),/跟随网页/);
 const {port,token}=await bridgeOf(app.root),headers={'x-bridge-token':token,'x-bridge-capabilities':'provider-gemini-v1,reasoning,web-modes','Content-Type':'application/json'};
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
 const {port,token}=await bridgeOf(app.root),headers={'x-bridge-token':token,'x-bridge-capabilities':'provider-deepseek-v1,reasoning,web-modes','Content-Type':'application/json'};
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
 await slash(app,'/admin provider chatgpt');assert.match(await slash(app,'/admin reasoning'),/跟随网页/);
 await slash(app,'/admin reasoning pro');await slash(app,'/admin provider '+provider);assert.match(await slash(app,'/admin reasoning'),/跟随网页/);
 if(provider==='gemini')assert.match(await slash(app,'/admin webmodel'),/跟随网页/);
 else assert.match(await slash(app,'/admin webmodel arbitrary-version'),/没有独立模型/);
});

test('web Bridge remains available without LM Studio and resolves the scoped service at command time', async () => {
  const app = apply();
  const s = session();
  delete app.ctx.lmstudio;
  assert.match(await dispatch(app, s, '/mode 本地'), /安装并启用 koishi-plugin-lmstudio/);
  assert.match(await dispatch(app, s, '/mode'), /聊天/);
  app.ctx.lmstudio = { createClient: () => ({ resolveModel: async () => 'installed-model' }) };
  assert.match(await dispatch(app, s, '/mode 本地'), /installed-model/);
  delete app.ctx.lmstudio;
  assert.match(await dispatch(app, s, '/admin model'), /安装并启用 koishi-plugin-lmstudio/);
});

test('Bridge does not hardcode sibling /lm commands when koishi-plugin-lmstudio is absent', async () => {
  const app = apply({ groupFriendGroups: ['room'] });
  delete app.ctx.lmstudio;
  const unmentioned = session({ isDirect: false, channelId: 'room', messageId: 'lm-unmentioned',
    elements: [{ type: 'text', attrs: { content: '/lm 你好' } }] });
  assert.equal(await dispatch(app, unmentioned), undefined);
  const direct = session({ messageId: 'lm-direct', elements: [{ type: 'text', attrs: { content: '/lm 你好' } }] });
  assert.match(await dispatch(app, direct), /没有这个命令：\/lm/);
  const mentioned = session({ isDirect: false, channelId: 'room', messageId: 'lm-mentioned',
    elements: [{ type: 'text', attrs: { content: '/lm 你好' } }],
    stripped: { appel: true, content: '/lm 你好' } });
  assert.match(await dispatch(app, mentioned, '/lm 你好'), /没有这个命令：\/lm/);
  assert.deepEqual(jobFiles(app.root), []);
});

test('apply wires natural image plugin actions in chat mode and group-friend mentions with image receipts', async () => {
  const app = apply({ groupFriendGroups: ['room'], groupFriendAdmins: ['alice'] });
  const receipts = [];
  const bytes = pngBytes();
  const upload = async () => ({ file_info: 'uploaded' });
  const send = async () => ({ id: 'qq-msg-1' });
  const bot = { internal: { sendFilePrivate: upload, sendFileGuild: upload, sendPrivateMessage: send, sendMessage: send } };
  app.ctx.chatgptBridge.registerImageCommand({
    name: '/gallery', label: '图库', buttonId: 'gallery',
    run: async () => 'slash',
    natural: {
      match: text => text === '图库 来一张' ? { action: 'gallery.draw' } : undefined,
      clarify: '请说明条件',
      actions: {
        'gallery.draw': {
          description: '抽一张图',
          validate: d => Object.keys(d).length === 1,
          async run(s) {
            receipts.push(await app.ctx.chatgptBridge.sendCommandImage(s, bytes, 'image/png'));
            return '图库 · 示例';
          },
        },
      },
    },
  });
  const direct = Object.assign(session({ messageId: 'nat-direct', elements: [{ type: 'text', attrs: { content: '图库 来一张' } }] }), { bot });
  assert.equal(await dispatch(app, direct), '图库 · 示例');
  const enable = session({ isDirect: false, channelId: 'room', messageId: 'gf-on', stripped: { appel: true } });
  await dispatch(app, enable, '/groupfriend on');
  const groupMention = Object.assign(session({
    isDirect: false, channelId: 'room', messageId: 'nat-group',
    stripped: { appel: true, content: '图库 来一张' },
    elements: [{ type: 'text', attrs: { content: '图库 来一张' } }],
  }), { bot });
  assert.equal(await dispatch(app, groupMention, '图库 来一张'), '图库 · 示例');
  assert.deepEqual(receipts, ['qq-msg-1', 'qq-msg-1']);
  assert.deepEqual(jobFiles(app.root), []);
});

test('busy conversation skips natural command routing and reports busy state', async () => {
  const app = apply();
  const matched = [];
  app.ctx.chatgptBridge.registerImageCommand({
    name: '/gallery', label: '图库', buttonId: 'gallery',
    run: async () => 'slash',
    natural: {
      match: text => { matched.push(text); return text === '图库 来一张' ? { action: 'gallery.draw' } : undefined; },
      clarify: '请说明条件',
      actions: {
        'gallery.draw': {
          description: '抽一张图',
          validate: () => true,
          run: async () => '图库 · 示例',
        },
      },
    },
  });
  const first = session({ messageId: 'busy-1', elements: [{ type: 'text', attrs: { content: '普通消息' } }] });
  assert.equal(await dispatch(app, first), undefined);
  const second = session({ messageId: 'busy-2', elements: [{ type: 'text', attrs: { content: '图库 来一张' } }] });
  assert.match(await dispatch(app, second), /仍在处理上一条消息/);
  assert.deepEqual(matched, ['普通消息']);
});
