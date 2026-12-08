'use strict';
const { h } = require('koishi');
const { groupKey, speakerId, clip } = require('./memory.cjs');

const PROVIDERS = Object.freeze(['chatgpt', 'gemini', 'deepseek', 'lmstudio']);
const safeReason = message => String(message || '未知错误').replace(/\s+/g, ' ').trim().slice(0, 200);
const escapeText = value => h.escape(String(value || ''));

function groupMessageInfo(session) {
  const raw = session.event?._data?.d || session.qq?.d;
  const selfId = session.selfId || session.bot?.selfId;
  const elements = session.elements || [];
  return {
    mentioned: !!session.stripped?.appel || elements.some(e => e.type === 'at' && selfId && e.attrs?.id === selfId)
      || raw?.mentions?.some(user => user.is_you === true) === true,
    isBot: session.event?.user?.isBot === true || raw?.author?.bot === true || (!!selfId && session.userId === selfId),
    isAdmin: session.event?.member?.roles?.some(role => ['admin', 'owner'].includes(role.id)) === true,
  };
}

function isFreshQQ(session, now = Date.now) {
  return Number.isFinite(session?.timestamp) && now() - session.timestamp < 298000;
}

function readMessageText(session) {
  const parts = [];
  const quote = session.quote || session.event?.message?.quote;
  if (quote?.content) parts.push(`[引用] ${String(quote.content).trim()}`);
  const elements = session.elements || [];
  for (const el of elements) {
    if (!el) continue;
    if (el.type === 'text') {
      const content = String(el.attrs?.content ?? el.attrs?.text ?? '').trim();
      if (content) parts.push(content);
    } else if (el.type === 'img' || el.type === 'image') {
      parts.push('[图片，未解析内容]');
    } else if (el.type !== 'at') {
      parts.push('[非文本消息，未解析内容]');
    }
  }
  return parts.join('\n').trim();
}

function splitReply(text, maxChars = 1500, maxParts = 4) {
  const clean = String(text || '').trim();
  if (!clean) return [];
  const chunks = [];
  let cursor = 0;
  while (cursor < clean.length && chunks.length < maxParts) {
    const end = Math.min(clean.length, cursor + maxChars);
    let slice = clean.slice(cursor, end);
    if (end < clean.length && /[\uD800-\uDBFF]$/.test(slice)) {
      slice = slice.slice(0, -1);
    }
    chunks.push(slice);
    cursor += slice.length;
  }
  return chunks;
}

class GroupFriend {
  constructor(config, { memory, submit, cancel = () => {}, logger, now = Date.now, random = Math.random, localHistoryChars = () => 12000 }) {
    Object.assign(this, { config, memory, submit, cancel, logger, now, random, localHistoryChars });
    this.groups = new Set(config.groups || []);
    this.admins = new Set(config.admins || []);
    this.active = new Map();
  }

  accepts(session) {
    return session.platform === 'qq' && !session.isDirect && this.groups.has(session.channelId);
  }

  canManage(session, info) {
    return info?.isAdmin === true || this.admins.has(session.userId);
  }

  current(request) {
    const value = this.memory.get(request.key);
    return value.enabled && value.epoch === request.epoch;
  }

  finished(request) {
    if (this.active.get(request.key) === request) this.active.delete(request.key);
  }

  delivered(id, request, item, index) {
    if (!this.current(request)) return;
    this.memory.append(request.key, {
      id: `reply:${id}:${index}`,
      time: this.now(),
      speaker: '机器人（你）',
      text: item.type === 'text' ? item.text : '[机器人发送了图片]',
    });
  }

  command(session, value, info = groupMessageInfo(session)) {
    const key = groupKey(session);
    const state = this.memory.get(key);
    const canManage = this.canManage(session, info);
    const [action = 'status', argument, ...extra] = (value || '').trim().split(/\s+/).filter(Boolean);
    if (action === 'status' && !argument) {
      const count = state.messages.filter(m => m.time >= this.now() - this.config.historyHours * 3600000).length;
      return `群友模式：${state.enabled ? '开启' : '关闭'}；后台：${state.provider || this.config.provider}。\n`
        + `群编号：${session.channelId}\n最近记忆：${count} 条；随机概率 ${this.config.probability * 100}%，冷却 ${this.config.cooldownMs / 1000} 秒，每小时最多 ${this.config.hourlyLimit} 次。\n`
        + (state.lastNonMentionAt ? '已收到未 @ 的群消息。' : '尚未收到未 @ 的群消息，请确认 QQ 全量消息开关与适配器。')
        + (canManage ? '\n管理员：/groupfriend on|off|clear|provider 后台。' : '\n群友设置由本群管理员或配置的群友管理员维护。');
    }
    if (!canManage) return '只有群主、群管理员或配置的群友管理员可以修改群友设置。';
    if (extra.length) return '用法：/groupfriend [status|on|off|clear|provider 后台]';
    if (['on', 'off'].includes(action) && !argument) {
      if (!this.memory.configure(key, { enabled: action === 'on' }, session.messageId)) return;
      this.cancel(key);
      return `群友模式已${action === 'on' ? '开启' : '关闭'}。`;
    }
    if (action === 'clear' && !argument) {
      if (!this.memory.clear(key, session.messageId)) return;
      this.cancel(key);
      return '已清空本群共享记忆；旧任务将不再继续发送。';
    }
    if (action === 'provider' && PROVIDERS.includes(argument)) {
      if (!this.memory.configure(key, { provider: argument }, session.messageId)) return;
      this.cancel(key);
      return `群友后台已切换为 ${argument}，共享记忆保留。`;
    }
    return '用法：/groupfriend [status|on|off|clear|provider chatgpt|gemini|deepseek|lmstudio]';
  }

  async handle(session, next = () => undefined) {
    const info = groupMessageInfo(session);
    if (info.isBot || (session.type && !['message', 'message-created'].includes(session.type))) return next();
    const plain = (session.stripped?.content ?? (session.elements || []).filter(e => e.type === 'text').map(e => e.attrs?.content || '').join('')).trim();
    const key = groupKey(session);

    try {
      const command = /^\/groupfriend(?:\s+([\s\S]*))?$/i.exec(plain);
      if (command) {
        if (!info.mentioned || !session.messageId || !Number.isFinite(session.timestamp) || !isFreshQQ(session, this.now)) return next();
        const reply = this.command(session, command[1], info);
        return reply ? escapeText(reply) : undefined;
      }

      const state = this.memory.get(key);
      if (!state.enabled) return next();
      if (!session.messageId || !Number.isFinite(session.timestamp)) return next();

      const text = readMessageText(session);
      if (!text) return next();
      const name = clip(session.username || session.event?.user?.name || '群成员', 40);
      const inserted = this.memory.append(key, {
        id: session.messageId,
        time: Math.min(session.timestamp, this.now()),
        speaker: `${name}（成员 ${speakerId(session.userId)}）`,
        text,
      }, { nonMention: !info.mentioned });
      if (!inserted || !isFreshQQ(session, this.now)) return next();

      // Commands pass straight through to Koishi Commander and sibling plugins.
      if (/^\//.test(plain)) return next();

      if (this.active.has(key)) {
        return info.mentioned ? '群友正在回复上一条消息，本条已记入群记忆，请稍后再 @ 我。' : next();
      }
      const trigger = info.mentioned ? 'mention' : 'random';
      if (trigger === 'random' && (!plain || !this.memory.canRandom(key) || this.random() >= this.config.probability)) {
        return next();
      }
      const provider = state.provider || this.config.provider;
      const request = { key, epoch: state.epoch, trigger };
      this.active.set(key, request);
      try {
        if (trigger === 'random') this.memory.reserveRandom(key);
        const budget = provider === 'lmstudio'
          ? Math.min(this.config.contextChars, this.localHistoryChars() || 12000)
          : this.config.contextChars;
        const result = await this.submit(session, request, this.memory.snapshot(key, trigger, budget), provider);
        if (!result?.accepted) {
          this.finished(request);
          return trigger === 'mention' ? result?.error : next();
        }
        // Random replies run asynchronously without blocking other listeners.
        if (trigger === 'random') return next();
      } catch (err) {
        this.finished(request);
        throw err;
      }
    } catch (err) {
      this.logger?.warn?.('群友处理失败：' + safeReason(err.message));
      return info.mentioned ? escapeText('群友处理失败：' + safeReason(err.message)) : next();
    }
  }
}

module.exports = { GroupFriend, PROVIDERS, groupMessageInfo, isFreshQQ, splitReply, safeReason, escapeText };
