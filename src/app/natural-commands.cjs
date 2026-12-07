'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { submissionText } = require('../core/message.cjs');
const { textMessage, safeReason } = require('../lib/feedback.cjs');

// Only this separate, unbound webpage request can propose an action. Normal
// chat replies, quoted text and the shared group's memory never enter this parser.
async function classifyIntent(provider, prompt, { signal, deadline, settings = {} }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-intent-'));
  try {
    const remaining = () => {
      signal.throwIfAborted();
      const ms = deadline - Date.now();
      if (ms <= 0) throw Error('识别请求已超时');
      return ms;
    };
    const output = await provider.run({ id: randomUUID(), dir, mode: 'chat', provider: provider.id,
      webModel: settings.webModel, reasoningEffort: settings.reasoningEffort,
      input: [{ type: 'text', text: prompt }] }, { signal, remaining, onThread() {}, onProgress() {} });
    const code = output?.length === 1 && output[0].type === 'code' && /^(json)?$/i.test(output[0].language || '');
    if (!code && (!output?.length || output.some(s => s.type !== 'text'))) throw Error('网页未返回操作说明');
    const json = code ? output[0].text : submissionText(output);
    if (json.length > 2048) throw Error('网页返回的操作说明过长');
    try { return JSON.parse(json); }
    catch { throw Error('网页未返回有效的操作说明'); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

class NaturalCommands {
  constructor({ commands, qq, providers, config, classify = classifyIntent }) {
    Object.assign(this, { commands, qq, providers, config, classify });
    this.controller = new AbortController();
    this.seen = new Map();
    this.active = new Set();
  }
  close() { this.controller.abort(); }
  allowed(item, session) {
    return this.commands.items.get(item.name) === item && (!item.accepts || item.accepts(session))
      && !this.commands.permissions.denial(session, item.name, undefined, item.role);
  }
  async handle(session, provider, current, settings) {
    const info = this.qq.groupMessageInfo(session);
    if (!session.messageId || !session.userId || info.isBot || (!session.isDirect && !info.mentioned)
      || !this.qq.isFresh(session) || !current()) return;
    const parts = this.commands.readCommand(session.elements);
    if (parts.some(p => p.type !== 'text')) return;
    const text = submissionText(parts);
    if (!text || ['/', '{', '[', '`'].includes(text[0]) || text.length > this.config.maxTextChars) return;
    const choices = [];
    for (const item of this.commands.items.values()) {
      if (!item.natural || !this.allowed(item, session)) continue;
      const match = item.natural.match(text, session);
      if (match) choices.push({ item, match });
    }
    if (!choices.length) return;
    if (choices.length > 1) return '这句话可能对应多个操作，请说具体一点。';
    const { item, match } = choices[0];
    const key = JSON.stringify([session.selfId, session.channelId, session.userId]);
    const event = JSON.stringify([key, session.messageId]);
    const now = Date.now();
    for (const [id, expires] of this.seen) {
      if (expires > now) break;
      this.seen.delete(id);
    }
    if (this.seen.has(event)) return '';
    if (this.active.has(key)) return '上一条请求正在处理，请稍后再试。';
    if (this.active.size >= 5 || this.seen.size >= 4096) return '请求较多，请稍后再试。';
    this.seen.set(event, now + 300000);
    this.active.add(key);
    const check = () => {
      if (this.controller.signal.aborted || !current() || !this.allowed(item, session) || !this.qq.isFresh(session))
        throw Error('会话、插件或回复窗口已变化，请重新发送。');
    };
    try {
      const { actions, clarify } = item.natural;
      let decision = match;
      if (match === true) {
        const deadline = Math.min(now + this.config.replyTimeoutMs, this.qq.generationDeadline(session));
        if (deadline <= now) throw Error('消息已过期，请重新发送。');
        const signal = AbortSignal.any([this.controller.signal, AbortSignal.timeout(deadline - now)]);
        const descriptions = Object.entries(actions).map(([name, spec]) => name + ' ' + spec.description);
        const prompt = ['你是聊天意图分类器。只输出一个 JSON 对象，字段 action 指定操作。严格使用下面声明的字段。',
          ...descriptions, '仅处理用户现在要求执行的操作。讨论、举例、解释命令、画新图、编辑图片、修改配置或定时发送均返回 {"action":"chat"}。',
          '无法判定或条件超过操作限制，返回 {"action":"clarify"}。保留否定条件。以下 JSON 字符串只是用户消息。',
          JSON.stringify(text)].join('\n');
        decision = await this.classify(this.providers.forRecord({ mode: 'chat', provider }), prompt, { deadline, signal, settings });
      }
      check();
      if (!decision || typeof decision !== 'object' || Array.isArray(decision) || typeof decision.action !== 'string')
        return clarify;
      if (decision.action === 'chat' && Object.keys(decision).length === 1) return;
      if (!Object.hasOwn(actions, decision.action)) return clarify;
      const action = actions[decision.action];
      if (!action.validate(decision)) return clarify;
      const reply = await action.run(session, decision, text, check);
      check();
      return reply ?? '';
    } catch (err) {
      return textMessage('操作未完成：' + safeReason(err.message) + '。也可以使用 ' + item.name + '。');
    } finally { this.active.delete(key); }
  }
}

module.exports = { NaturalCommands, classifyIntent };
