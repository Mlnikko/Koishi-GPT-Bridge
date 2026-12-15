'use strict';
const { randomUUID } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { App, Bot, h } = require('koishi');
const plugin = require('../src/index.cjs');

// Use Koishi's own command parser and lifecycle. Only the QQ transport is
// simulated, so an acceptance run never needs a QQ adapter or credentials.
class SimulatedQQ extends Bot {
  async start() { this.online(); }
  async stop() {}
  async sendMessage(channelId, elements, referrer, { session }) {
    session.sent.push(elements.join(''));
    return ['simulated-' + session.sent.length];
  }
}

async function startValidationBridge({ root, port, owner, skillsDir, defaultWebProvider }) {
  if (!root || !owner) throw Error('须提供独立的验收目录与模拟账号');
  const app = new App({ prefix: '/' });
  app.baseDir = root;
  const bot = new SimulatedQQ(app, {}, 'qq');
  bot.user = { id: 'validation-bot' };
  let startupError;
  const off = app.on('internal/error', error => { startupError ||= error; });
  try {
    app.plugin(plugin, {
      allowedUsers: [owner], adminUsers: [owner], dataDir: root, webBridgePort: port,
      skillsDir, defaultWebProvider, notifyProgress: false, autoLaunchBrowser: false,
    });
    await app.start();
    if (startupError) throw startupError;
    if (!app.chatgptBridge) throw Error('验收桥接服务启动失败');
  } catch (error) {
    await app.stop();
    throw error;
  } finally { off(); }

  function session(prompt, image) {
    const elements = [h.text(prompt)];
    if (image) elements.push(h.image(image, 'image/png'));
    const message = bot.session({
      type: 'message', timestamp: Date.now(), user: { id: owner }, channel: { id: owner },
      message: { id: randomUUID(), elements },
    });
    message.isDirect = true;
    message.sent = [];
    return message;
  }
  async function dispatch(message) {
    await app.parallel(message, 'message', message);
    return message.sent[0];
  }
  async function waitForBrowser(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (!app.chatgptBridge.web.health().online) {
      if (Date.now() >= deadline) throw Error('验收扩展未连接到隔离验收桥接');
      await sleep(1000);
    }
  }
  return { session, dispatch, command: text => dispatch(session(text)), waitForBrowser, close: () => app.stop() };
}

module.exports = { startValidationBridge };
