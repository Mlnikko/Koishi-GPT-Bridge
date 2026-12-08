'use strict';
const { groupKey, speakerId, clip } = require('../core/group-memory.cjs');
const { textMessage, safeReason } = require('../lib/feedback.cjs');
const { CommandPermissions } = require('../core/command-permissions.cjs');

class GroupFriend {
  constructor(config, { memory, platforms, submit, cancel = () => {}, logger, now = Date.now, random = Math.random, localHistoryChars = () => 12000 }) {
    Object.assign(this, { config, memory, platforms, submit, cancel, logger, now, random, localHistoryChars });
    this.groups = new Set(config.groupFriendGroups);
    this.permissions = new CommandPermissions(config);
    this.active = new Map();
  }
  accepts(session) {
    return session.platform === 'qq' && !session.isDirect && this.groups.has(session.channelId);
  }
  current(request) {
    const value = this.memory.get(request.key);
    return value.enabled && value.epoch === request.epoch;
  }
  finished(request) {
    if (this.active.get(request.key) === request) this.active.delete(request.key);
  }
  delivered(job, item, index) {
    if (!this.current(job.groupFriend)) return;
    this.memory.append(job.groupFriend.key, { id: `reply:${job.id}:${index}`, time: this.now(),
      speaker: '机器人（你）', text: item.type === 'text' ? item.text : '[机器人发送了图片]' });
  }
  command(session, value, info) {
    const key = groupKey(session), state = this.memory.get(key);
    const canManage = this.permissions.canManageGroup(session, info);
    const [action = 'status', argument, ...extra] = (value || '').trim().split(/\s+/).filter(Boolean);
    if (action === 'status' && !argument) {
      const count = state.messages.filter(m => m.time >= this.now() - this.config.groupFriendHistoryHours * 3600000).length;
      return `群友模式：${state.enabled ? '开启' : '关闭'}；后台：${state.provider || this.config.groupFriendProvider}。\n`
        + `群编号：${session.channelId}\n最近记忆：${count} 条；随机概率 ${this.config.groupFriendProbability * 100}%，冷却 ${this.config.groupFriendCooldownMs / 1000} 秒，每小时最多 ${this.config.groupFriendHourlyLimit} 次。\n`
        + (state.lastNonMentionAt ? '已收到未 @ 的群消息。' : '尚未收到未 @ 的群消息，请确认 QQ 全量消息开关与适配器。')
        + (canManage ? '\n管理员：/groupfriend on|off|clear|provider 后台；/chat new 不清空群记忆。' : '\n群友设置由本群管理员或开发/管理账号维护。');
    }
    if (!canManage) return '只有群主、群管理员、配置的群友管理员或开发/管理账号可以修改群友设置。';
    if (extra.length) return '用法：/groupfriend [status|on|off|clear|provider 后台]';
    if (['on', 'off'].includes(action) && !argument) {
      if (!this.memory.configure(key, { enabled: action === 'on' }, session.messageId)) return;
      this.cancel(key);
      return `群友模式已${action === 'on' ? '开启' : '关闭'}。`;
    }
    if (action === 'clear' && !argument) {
      if (!this.memory.clear(key, session.messageId)) return;
      this.cancel(key);
      return '已清空本群共享记忆；旧任务将不再继续发送。任务存档和模型网站已有记录不在此清理范围内。';
    }
    if (action === 'provider' && ['chatgpt', 'gemini', 'deepseek', 'lmstudio'].includes(argument)) {
      if (!this.memory.configure(key, { provider: argument }, session.messageId)) return;
      this.cancel(key);
      return `群友后台已切换为 ${argument}，共享记忆保留。`;
    }
    return '用法：/groupfriend [status|on|off|clear|provider chatgpt|gemini|deepseek|lmstudio]';
  }
  async handle(session, dispatch, fallback, next = () => undefined, shortcut) {
    const platform = this.platforms.forSession(session), info = platform.groupMessageInfo(session);
    if (info.isBot || (session.type && !['message', 'message-created'].includes(session.type))) return next();
    const plain = shortcut ?? (session.stripped?.content ?? (session.elements || []).filter(e => e.type === 'text').map(e => e.attrs?.content || '').join('')).trim();
    const key = groupKey(session);
    try {
      const command = /^\/groupfriend(?:\s+([\s\S]*))?$/i.exec(plain);
      if (command) {
        if (!info.mentioned || !session.messageId || !Number.isFinite(session.timestamp) || !platform.isFresh(session)) return next();
        const reply = this.command(session, command[1], info);
        if (reply) return textMessage(reply);
        return;
      }
      const state = this.memory.get(key);
      if (!state.enabled) return this.config.groupChat && info.mentioned ? dispatch(fallback) : next();
      if (!session.messageId || !Number.isFinite(session.timestamp)) return next();
      let segments;
      try { segments = platform.read(session); }
      catch { segments = [{ type: 'text', text: plain + '\n[引用内容不可用]' }]; }
      const text = shortcut || segments.map(s => s.type === 'text' ? s.text : '[图片，未解析内容]').join('\n')
        || ((session.elements || []).length ? '[非文本消息，未解析内容]' : '');
      if (!text.trim()) return next();
      const name = clip(session.username || session.event?.user?.name || '群成员', 40);
      const inserted = this.memory.append(key, { id: session.messageId, time: Math.min(session.timestamp, this.now()),
        speaker: `${name}（成员 ${speakerId(session.userId)}）`, text }, { nonMention: !info.mentioned });
      if (!inserted || !platform.isFresh(session)) return next();
      // Commands require a mention and pass through the same permission checks
      // as ordinary private/group commands. Group memory stays independent.
      // They never enter the random-reply branch.
      if (/^\//.test(plain)) return info.mentioned ? dispatch(next) : next();
      if (this.active.has(key)) return info.mentioned ? '群友正在回复上一条消息，本条已记入群记忆，请稍后再 @ 我。' : next();
      const trigger = info.mentioned ? 'mention' : 'random';
      if (trigger === 'random' && (!plain || !this.memory.canRandom(key) || this.random() >= this.config.groupFriendProbability)) return next();
      const provider = state.provider || this.config.groupFriendProvider;
      const request = { key, epoch: state.epoch, trigger };
      this.active.set(key, request);
      try {
        if (trigger === 'random') this.memory.reserveRandom(key);
        const budget = provider === 'lmstudio'
          ? Math.min(this.config.groupFriendContextChars, this.localHistoryChars() || 12000)
          : this.config.groupFriendContextChars;
        const result = await this.submit(session, request, this.memory.snapshot(key, trigger, budget), provider);
        if (!result?.accepted) {
          this.finished(request);
          return trigger === 'mention' ? result?.error : next();
        }
      } catch (err) { this.finished(request); throw err; }
    } catch (err) {
      this.logger.warn('群友处理失败：' + safeReason(err.message));
      return info.mentioned ? textMessage('群友处理失败：' + safeReason(err.message)) : next();
    }
  }
}
module.exports = { GroupFriend };
