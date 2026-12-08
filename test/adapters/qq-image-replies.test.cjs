'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createQQPlatform } = require('../../src/adapters/platforms/qq.cjs');

const qq = () => createQQPlatform({ allowedUsers: ['*'] });
const buttonId = 'bridge_daily_coser';
const label = 'Coser 盲盒';
const menu = { mode: '聊天', role: '群成员', sections: [],
  actions: [{ name: '/coser', label, buttonId }] };

test('Coser appears as a button for group callbacks or command input', async () => {
  const platform = qq();
  for (const [isDirect, intents, action] of [
    [false, 1 << 26, { type: 1, data: buttonId }],
    [false, 0, { type: 2, data: '/coser', enter: false }],
    [true, 1 << 26, { type: 2, data: '/coser', enter: true }],
  ]) {
    let sent;
    const capture = async (_, body) => { sent = body; return { id: 'reply' }; };
    const session = { isDirect, channelId: 'target', messageId: 'incoming', timestamp: Date.now(),
      bot: { config: { intents }, internal: { sendMessage: capture, sendPrivateMessage: capture } } };
    assert.ok(await platform.sendHelpMenu(session, menu));
    const content = sent.markdown.content;
    assert.equal(content.includes(label), false);
    const [button] = sent.keyboard.content.rows.at(-1).buttons;
    assert.deepEqual(button, { id: buttonId, render_data: { label, visited_label: label, style: 1 },
      action: { ...action, permission: { type: 2 } } });
    await platform.sendHelpMenu(session, { ...menu, actions: [] });
    assert.equal(sent.markdown.content, content);
    assert.equal(sent.keyboard.content.rows.length, 0);
  }
});

test('QQ help stops downloading an oversized banner and still sends the keyboard', async t => {
  const chunk = new Uint8Array(1024 * 1024);
  chunk.set([0xff, 0xd8, 0xff]);
  let chunks = 0, cancelled = false, message;
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    pull(controller) {
      if (++chunks > 14) controller.close();
      else controller.enqueue(chunk);
    },
    cancel() { cancelled = true; },
  })));
  const bot = {
    http: { get: async () => ({ images: [] }), post: assert.fail },
    internal: { sendMessage: async (_, body) => { message = body; return { id: 'sent' }; } },
  };
  const session = { channelId: 'group', messageId: 'incoming', timestamp: Date.now(), bot };
  assert.equal(await qq().sendHelpMenu(session, menu), true);
  assert.equal(cancelled, true);
  assert.doesNotMatch(message.markdown.content, /!\[/);
  assert.equal(message.keyboard.content.rows[0].buttons[0].id, buttonId);
});

test('QQ help banner respects helpBanner: false and caches fetch failures to avoid repeated stalls', async t => {
  let fetches = 0, cancelled = false, message;
  t.mock.method(globalThis, 'fetch', async () => {
    fetches++;
    return { ok: false, status: 503, body: { cancel: async () => { cancelled = true; } } };
  });
  const bot = {
    http: { get: async () => ({}), post: assert.fail },
    internal: { sendMessage: async (_, body) => { message = body; return { id: 'sent' }; } },
  };
  const session = { channelId: 'group', messageId: 'incoming', timestamp: Date.now(), bot };
  const disabled = createQQPlatform({ allowedUsers: ['*'], helpBanner: false });
  assert.equal(await disabled.sendHelpMenu(session, menu), true);
  assert.equal(fetches, 0);
  assert.doesNotMatch(message.markdown.content, /!\[/);

  const enabled = createQQPlatform({ allowedUsers: ['*'], helpBanner: true });
  assert.equal(await enabled.sendHelpMenu(session, menu), true);
  assert.equal(fetches, 1);
  assert.equal(cancelled, true);
  // Second call within negative-cache cooldown must not refetch Bing.
  assert.equal(await enabled.sendHelpMenu(session, menu), true);
  assert.equal(fetches, 1);
});

function interaction() {
  const events = [];
  const session = {
    platform: 'qq', isDirect: false, userId: 'clicker', channelId: 'group', timestamp: Date.now(),
    qq: { t: 'INTERACTION_CREATE', id: 'event', d: { id: 'interaction', type: 11, group_member_openid: 'clicker', group_openid: 'group' } },
    event: { button: { id: buttonId, data: buttonId } },
    bot: { config: { manualAcknowledge: true }, internal: {
      acknowledgeInteraction: async (...args) => events.push(['ack', ...args]),
      sendMessage: async (...args) => { events.push(['send', ...args]); return { id: 'reply' }; },
    } },
    send: async elements => { events.push(['elements', elements]); return ['id']; },
  };
  return { events, session };
}

test('group draw silently acknowledges the button and routes a later failure text to the same event', async () => {
  const platform = qq();
  const { session, events } = interaction();
  await platform.handleHelpButton(session, assert.fail, () => async actor => {
    assert.equal(actor, session);
    events.push(['draw', actor.userId]);
  });
  assert.deepEqual(events, [
    ['ack', 'interaction', { code: 0 }],
    ['draw', 'clicker'],
  ]);
  await platform.send(session, '图片生成失败', 1000);
  const [passive, content] = events[2][1];
  assert.equal(passive.type, 'passive');
  assert.deepEqual(passive.attrs, { eventId: 'event', seq: 1 });
  assert.equal(content.type, 'text');
  assert.equal(session.messageId, undefined);
});

test('foreign and stale button events cannot start a daily draw', async () => {
  const platform = qq();
  for (const modify of [
    s => { s.event.button.id = 'unrelated'; }, s => { s.qq.d.group_openid = 'different'; },
    s => { s.qq.d.group_member_openid = 'other'; }, s => { s.qq.t = 'MESSAGE_CREATE'; },
    s => { delete s.qq.id; }, s => { s.timestamp -= 600000; }, s => { s.isDirect = true; },
  ]) {
    const { session, events } = interaction();
    modify(session);
    await platform.handleHelpButton(session, assert.fail, assert.fail);
    assert.deepEqual(events, []);
  }
});

function drawImage(t, platform) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qq-draw-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'result-0.gif'), Buffer.from('R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=', 'base64'));
  return platform.render({ type: 'image', asset: 0, mime: 'image/gif', imageReply: true }, { dir });
}

test('group callback and commands mention the requester next to the image, while private commands send plain text', async t => {
  const platform = qq(), card = drawImage(t, platform);
  const caption = '博丽灵梦 · 《东方 Project》';
  const description = platform.render({ type: 'text', text: caption, imageReply: true });
  for (const source of ['button', 'group', 'private']) {
    const { session, events } = interaction();
    const api = session.bot.internal;
    session.bot.http = { post: assert.fail, delete: assert.fail };
    session.messageId = 'incoming';
    if (source === 'button') await platform.handleHelpButton(session, assert.fail, () => () => undefined);
    if (source === 'private') {
      session.isDirect = true;
      session.channelId = session.userId;
      api.sendPrivateMessage = api.sendMessage;
      api.sendMessage = assert.fail;
    }
    api[session.isDirect ? 'sendFilePrivate' : 'sendFileGuild'] = async (id, body) => {
      assert.equal(id, session.channelId);
      assert.equal(body.file_type, 1);
      assert.equal(body.srv_send_msg, false);
      assert.match(body.file_name, /^bridge-image-[a-f0-9-]+\.gif$/);
      assert.deepEqual(Buffer.from(body.file_data, 'base64'), card.bytes);
      return { file_info: 'uploaded' };
    };
    await platform.send(session, card, 1000);
    await platform.send(session, description, 1000);
    const target = source === 'button' ? { event_id: 'event' } : { msg_id: 'incoming' };
    const result = session.isDirect ? { msg_type: 0, content: caption }
      : { msg_type: 2, markdown: { content: `<qqbot-at-user id="${session.userId}" /> ${caption}` } };
    assert.deepEqual(events.filter(e => e[0] !== 'ack'), [
      ['send', session.channelId, { msg_type: 7, media: { file_info: 'uploaded' }, content: '', ...target, msg_seq: 1 }],
      ['send', session.channelId, { ...result, ...target, msg_seq: 2 }],
    ]);
  }
});

test('a rejected mention falls back to plain text, while a pending mention sends no duplicate', async () => {
  const platform = qq();
  const { session } = interaction();
  session.messageId = 'incoming';
  const caption = '角色 · 《作品[1]》 <qqbot-at-everyone />';
  const reply = platform.render({ type: 'text', text: caption, imageReply: true });
  const requests = [];
  session.bot.internal.sendMessage = async (_channel, body) => {
    requests.push(body);
    if (requests.length === 1) return { code: 40034001 };
    if (requests.length === 3) return { audit_id: 'pending' };
    return { id: 'sent' };
  };
  await platform.send(session, reply, 1000);
  await assert.rejects(platform.send(session, reply, 1000), { code: 'delivery_uncertain' });
  assert.deepEqual(requests.map(body => [body.msg_type, body.msg_seq]), [[2, 1], [0, 2], [2, 3]]);
  assert.equal(requests[0].markdown.content,
    '<qqbot-at-user id="clicker" /> 角色 · 《作品\\[1\\]》 &lt;qqbot-at-everyone /&gt;');
  assert.equal(requests[1].content, caption);
});

test('captioned delivery distinguishes a real rejection from uncertain sends and pending audits', async t => {
  const platform = qq(), card = drawImage(t, platform);
  const { session } = interaction();
  session.bot.internal.sendFileGuild = async () => ({ file_info: 'uploaded' });
  session.messageId = 'incoming';
  const rejected = Object.assign(Error('rejected'), { response: { status: 400, data: { code: 40035010 } } });
  session.bot.internal.sendMessage = async () => { throw rejected; };
  await assert.rejects(platform.send(session, card, 1000), err => err === rejected);
  for (const result of [undefined, { audit_id: 'audit' }, { code: 304023, data: { message_audit: { audit_id: 'audit' } } },
    Object.assign(Error('pending'), { response: { status: 400, data: { code: 304023 } } }),
    Object.assign(Error('gateway'), { response: { status: 502 } }), Error('connection reset')]) {
    session.bot.internal.sendMessage = async () => { if (result instanceof Error) throw result; return result; };
    await assert.rejects(platform.send(session, card, 1000), { code: 'delivery_uncertain' });
  }
});

test('native media requires an upload receipt before sending the image', async t => {
  const platform = qq(), card = drawImage(t, platform);
  for (const direct of [false, true]) {
    const { session, events } = interaction();
    session.messageId = 'message';
    session.isDirect = direct;
    if (direct) session.channelId = session.userId;
    const api = session.bot.internal;
    const method = direct ? 'sendFilePrivate' : 'sendFileGuild';
    if (direct) { api.sendPrivateMessage = api.sendMessage; api.sendMessage = assert.fail; }
    api[method] = async () => ({});
    await assert.rejects(platform.send(session, card, 1000), /上传凭据/);
    assert.equal(events.length, 0);
    api[method] = async (id, payload) => {
      assert.equal(id, session.channelId);
      assert.equal(payload.srv_send_msg, false);
      assert.equal(payload.file_data, card.bytes.toString('base64'));
      return { file_info: 'uploaded' };
    };
    assert.equal(await platform.send(session, card, 1000), 'reply');
    assert.deepEqual(events, [['send', session.channelId, { msg_type: 7, media: { file_info: 'uploaded' }, content: '',
      msg_id: 'message', msg_seq: 1 }]]);
  }
});

test('timeout during upload prevents a late send, whereas timeout after submission preserves uncertainty', async t => {
  const platform = qq(), card = drawImage(t, platform);
  const { session, events } = interaction();
  session.messageId = 'message';
  let finish;
  session.bot.internal.sendFileGuild = () => new Promise(resolve => { finish = resolve; });
  await assert.rejects(platform.send(session, card, 5), /上传超时/);
  finish({ file_info: 'late' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(events, []);
  session.bot.internal.sendFileGuild = async () => ({ file_info: 'uploaded' });
  session.bot.internal.sendMessage = () => new Promise(resolve => { finish = resolve; });
  await assert.rejects(platform.send(session, card, 5), { code: 'delivery_uncertain' });
  finish({ id: 'sent' });
});
