'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Schema, h } = require('koishi');
const { GroupMemory } = require('./memory.cjs');
const { GroupFriend, PROVIDERS, isFreshQQ, splitReply, safeReason, escapeText } = require('./group-friend.cjs');

exports.name = 'group-friend';
exports.inject = { optional: ['chatgptBridge', 'lmstudio'] };

const integer = (min, max = 2147483647) => Schema.number().step(1).min(min).max(max);

exports.Config = Schema.object({
  groups: Schema.array(Schema.string().pattern(/^\S+$/)).default([])
    .description('启用群友模式的 QQ 群 channelId / openid，不支持 *。需开启 QQ 全量消息。'),
  admins: Schema.array(Schema.string().pattern(/^\S+$/)).default([])
    .description('可管理群友模式的用户 openid（群主和群管理员默认可管理），不支持 *。'),
  provider: Schema.union(PROVIDERS).default('chatgpt')
    .description('默认后台。选择 lmstudio 时可脱离 chatgpt-bridge 独立运行。'),
  probability: Schema.number().min(0).max(1).default(0.02)
    .description('普通群消息随机回复概率；0 表示仅在 @ 机器人时回复。'),
  cooldownMs: integer(0).default(60000).description('随机插话冷却时间（毫秒）。'),
  hourlyLimit: integer(0, 1000).default(10).description('每群每小时随机回复上限；0 禁止随机回复。'),
  historyMessages: integer(1, 1000).default(100).description('每群保留的最近消息条数。'),
  historyHours: integer(1, 720).default(24).description('群消息保留小时数。'),
  contextChars: integer(1000, 64000).default(10000).description('群友上下文总字符预算。'),
  maxTextChars: integer(64, 8000).default(1500).description('单段记录与单段回复字符上限。'),
  replyTimeoutMs: integer(5000).default(240000).description('单次生成超时时间（毫秒）。'),
  dataDir: Schema.string().default('data/chatgpt-bridge/group-memory')
    .description('群记忆目录（相对 Koishi 的 baseDir 解析；默认沿用旧版主桥群记忆目录）。'),
});

const EXTENSIONS = Object.freeze({ 'image/png': 'png', 'image/gif': 'gif', 'image/jpeg': 'jpg', 'image/webp': 'webp' });

exports.apply = (ctx, rawConfig = {}) => {
  const config = {
    groups: [...new Set((rawConfig.groups || []).map(s => String(s).trim()).filter(s => s && s !== '*'))],
    admins: [...new Set((rawConfig.admins || []).map(s => String(s).trim()).filter(s => s && s !== '*'))],
    provider: PROVIDERS.includes(rawConfig.provider) ? rawConfig.provider : 'chatgpt',
    probability: Number.isFinite(rawConfig.probability) ? rawConfig.probability : 0.02,
    cooldownMs: Number.isSafeInteger(rawConfig.cooldownMs) ? rawConfig.cooldownMs : 60000,
    hourlyLimit: Number.isSafeInteger(rawConfig.hourlyLimit) ? rawConfig.hourlyLimit : 10,
    historyMessages: Number.isSafeInteger(rawConfig.historyMessages) ? rawConfig.historyMessages : 100,
    historyHours: Number.isSafeInteger(rawConfig.historyHours) ? rawConfig.historyHours : 24,
    contextChars: Number.isSafeInteger(rawConfig.contextChars) ? rawConfig.contextChars : 10000,
    maxTextChars: Number.isSafeInteger(rawConfig.maxTextChars) ? rawConfig.maxTextChars : 1500,
    replyTimeoutMs: Number.isSafeInteger(rawConfig.replyTimeoutMs) ? rawConfig.replyTimeoutMs : 240000,
  };
  if (!config.groups.length) return;

  const baseDir = ctx.baseDir || process.cwd();
  const root = path.resolve(baseDir, rawConfig.dataDir || 'data/chatgpt-bridge/group-memory');
  const logger = ctx.logger('group-friend');
  const memory = new GroupMemory(root, config, { flushDelayMs: 1500 });
  const controllers = new Map();
  let closed = false;

  const cancel = key => {
    const controller = controllers.get(key);
    if (controller) {
      controllers.delete(key);
      controller.abort();
    }
  };

  async function runTask(session, request, prompt, provider) {
    const controller = new AbortController();
    controllers.set(request.key, controller);
    const jobId = randomUUID().slice(0, 12);
    let tempDir;
    try {
      const deadline = Math.min(Date.now() + config.replyTimeoutMs, session.timestamp + 270000);
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw Error('QQ 回复窗口即将到期，未提交本次群友回复');

      let parts = [];
      if (provider === 'lmstudio') {
        if (!ctx.lmstudio) throw Error('本地群友模式需要安装并启用 koishi-plugin-lmstudio');
        const model = await ctx.lmstudio.resolveModel(ctx.lmstudio.config?.model || '', controller.signal);
        if (!groupFriend.current(request)) return;
        const reply = await ctx.lmstudio.chat({
          id: jobId,
          model,
          input: [{ type: 'text', text: prompt }],
          signal: controller.signal,
          timeoutMs: remaining,
        });
        const text = String(reply?.text || '').trim();
        if (!text) throw Error('本地模型未返回可用文本');
        parts = splitReply(text, config.maxTextChars, 4).map(chunk => ({ type: 'text', text: chunk }));
      } else {
        const web = ctx.chatgptBridge?.web;
        if (!web) throw Error(`网页群友模式（${provider}）需要安装并启用 koishi-plugin-chatgpt-bridge`);
        if (request.trigger === 'random' && (web.health().busy || web.hasPendingWork())) return;
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'group-friend-web-'));
        const segments = await web.run({
          id: jobId,
          dir: tempDir,
          provider,
          mode: 'chat',
          input: [{ type: 'text', text: prompt }],
        }, { timeoutMs: remaining, signal: controller.signal, ensureBrowser: true });
        if (!groupFriend.current(request)) return;

        const generatedFiles = [];
        for (const seg of segments || []) {
          if (parts.length >= 4) break;
          if (seg.type === 'text' || seg.type === 'code') {
            const content = seg.type === 'code'
              ? '```' + (seg.language || '') + '\n' + seg.text + '\n```'
              : seg.text;
            for (const chunk of splitReply(content, config.maxTextChars, 4 - parts.length)) {
              parts.push({ type: 'text', text: chunk });
            }
          } else if (seg.type === 'image' && Number.isInteger(seg.asset)) {
            const ext = EXTENSIONS[seg.mime || 'image/png'] || 'png';
            const file = path.join(tempDir, `result-${seg.asset}.${ext}`);
            if (fs.existsSync(file)) {
              const bytes = fs.readFileSync(file);
              parts.push({ type: 'image', mime: seg.mime || 'image/png', bytes, file });
              if (!seg.webReference) generatedFiles.push(file);
            }
          }
        }
        if (generatedFiles.length) {
          try {
            ctx.emit?.('chatgpt-bridge/generated-images', {
              jobId,
              provider,
              platform: session.platform,
              isDirect: false,
              channelId: session.channelId,
              conversation: `${session.platform}:${session.channelId}`,
              files: generatedFiles,
            });
          } catch {}
        }
      }

      for (const [index, part] of parts.entries()) {
        if (closed || controller.signal.aborted || !groupFriend.current(request) || !isFreshQQ(session)) break;
        const content = part.type === 'image'
          ? h.image(part.bytes, part.mime)
          : escapeText(part.text);
        const ids = await session.send(content);
        if (!ids?.length) throw Error('QQ 未确认发送成功');
        groupFriend.delivered(jobId, request, part, index);
      }
    } catch (err) {
      if (closed || controller.signal.aborted) return;
      logger.warn('群友任务失败：' + safeReason(err.message));
      if (request.trigger === 'mention' && isFreshQQ(session)) {
        await session.send(escapeText('群友回复失败：' + safeReason(err.message))).catch(() => {});
      }
    } finally {
      if (controllers.get(request.key) === controller) controllers.delete(request.key);
      groupFriend.finished(request);
      if (tempDir) { try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {} }
    }
  }

  const groupFriend = new GroupFriend(config, {
    memory,
    logger,
    localHistoryChars: () => ctx.lmstudio?.config?.historyChars || 12000,
    async submit(session, request, prompt, provider) {
      if (provider === 'lmstudio') {
        if (!ctx.lmstudio) return { accepted: false, error: '本地群友模式需要安装并启用 koishi-plugin-lmstudio。' };
      } else {
        const web = ctx.chatgptBridge?.web;
        if (!web) return { accepted: false, error: `网页群友模式（${provider}）需要安装并启用 koishi-plugin-chatgpt-bridge。` };
        if (request.trigger === 'random' && (web.health().busy || web.hasPendingWork())) return { accepted: false };
      }
      void runTask(session, request, prompt, provider);
      return { accepted: true };
    },
    cancel,
  });

  ctx.middleware((session, next) => {
    if (!groupFriend.accepts(session)) return next();
    return groupFriend.handle(session, next);
  });

  ctx.setInterval(() => {
    try { memory.prune(); } catch (err) { logger.warn('群记忆清理失败：' + safeReason(err.message)); }
  }, 60000);

  ctx.on('dispose', () => {
    closed = true;
    for (const key of [...controllers.keys()]) cancel(key);
    memory.close();
  });
};
