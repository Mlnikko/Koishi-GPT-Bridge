'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Delivery } = require('./delivery.cjs');
const { JobQueue } = require('../core/queue.cjs');
const { submissionText, imagesOf } = require('../core/message.cjs');
const { skillContext } = require('../core/skills.cjs');
const { MAX_PROMPT_CHARS } = require('../core/image-prompts.cjs');
const { modeOf, contextOf, modeLabel, normalizeMode } = require('../core/modes.cjs');
const { providerContextOf } = require('../core/providers.cjs');
const { reasoningLabel } = require('../core/reasoning.cjs');
const { textMessage, safeReason } = require('../lib/feedback.cjs');
const { downloadImage } = require('../lib/image.cjs');
const { createRunner } = require('./engines.cjs');
const { conversation, conversationOwner, defaultChatName } = require('./session-scope.cjs');
const { toMessages } = require('../lib/reply.cjs');
const { CommandPermissions } = require('../core/command-permissions.cjs');
const { isImageJob, isCoserJob, imageJobCaption } = require('../lib/image-job.cjs');

function createBot(config, { chats, presets, skills, preferences, providers, platforms, logger, groupFriend, onGeneratedImages, imageLoader = downloadImage }) {
  const { dataDir: root, maxTextChars, maxReplyChars, maxInputImages, maxInputBytes,
    sendTimeoutMs, mediaSendTimeoutMs, replyTimeoutMs } = config;
  const sessions = new Map();
  const permissions = new CommandPermissions(config);
  const acknowledgements = new Map();
  const preparing = new Set();
  function busy(chat) {
    if (typeof chat === 'string') return [...preparing].some(item => item.id === chat) || q.busy(chat);
    return preparing.has(chat) || q.busy(chat.id, chat);
  }
  const labels = { queued: '排队中', running: '处理中', ready: '回复已取回', failed: '处理失败', cancelled: '已取消', interrupted: '服务重启，状态待确认' };
  const q = new JobQueue(path.join(root, 'jobs'), createRunner({
    chats, providers, platforms, replyTimeoutMs, groupFriend, getSession: id => sessions.get(id),
    onProgress: (job, phase) => { if (job.progress !== phase) { job.progress = phase; q.save(job); } },
  }), async j => {
    const session = sessions.get(j.id);
    if (j.status !== 'running') sessions.delete(j.id);
    if (!session) return;
    if (j.groupFriend) {
      if (j.status === 'running') return;
      try {
        if (!groupFriend.current(j.groupFriend)) return;
        if (j.status === 'ready') {
          onGeneratedImages?.(j, session);
          // Leave room below QQ's five-reply limit. Group mode is deliberately
          // concise and has no acceptance/progress notifications.
          j.deliveryPlan = toMessages(j.output || [], { maxChars: maxTextChars,
            maxTotal: Math.min(maxReplyChars, maxTextChars * 3) }).messages.slice(0, 4);
          const error = await delivery.deliver(j, session, {
            beforePart: () => { if (!groupFriend.current(j.groupFriend)) throw Error('群记忆已清空或群友设置已变化'); },
            onPart: (job, item, index) => groupFriend.delivered(job, item, index),
          });
          if (error) logger.warn('群友回复发送失败：' + j.id);
        } else if (j.status === 'failed') {
          logger.warn('群友任务失败：' + safeReason(j.error));
          if (j.groupFriend.trigger === 'mention' && fresh(session))
            await send(session, textMessage('群友回复失败：' + safeReason(j.error))).catch(() => {});
          j.feedbackDelivery = j.groupFriend.trigger === 'random' ? 'silent' : 'attempted'; q.save(j);
        }
      } finally { groupFriend.finished(j.groupFriend); }
      return;
    }
    if (j.status === 'ready') {
      if (!isImageJob(j) || isCoserJob(j)) onGeneratedImages?.(j, session);
      const message = await deliver(j, session);
      if (message) await send(session, message).catch(() => {});
    }
    else if (j.status === 'failed') {
      await acknowledgements.get(j.id);
      try {
        const heading = isImageJob(j) ? `${imageJobCaption(root, j)}\n卡图生成失败（任务 ${j.id}）` : `任务 ${j.id} 失败`;
        await send(session, textMessage(`${heading}：${safeReason(j.error)}`));
        j.feedbackDelivery = 'sent';
      }
      catch (err) {
        j.feedbackDelivery = 'failed'; j.deliveryError = String(err.message).slice(0, 300);
        try { logger.warn(`任务 ${j.id} 的失败反馈未送达，请使用「/task ${j.id}」查询。`); } catch {}
      }
      q.save(j);
    }
  }, { maxImages: maxInputImages, maxChars: maxTextChars, maxGroupChars: config.groupFriendContextChars });
  const fresh = s => platforms.forSession(s).isFresh(s);
  const userOwner = s => platforms.forSession(s).owner(s);
  const owner = s => conversationOwner(s, userOwner(s), config);
  const send = (...args) => delivery.send(...args);
  const notifications = s => preferences.enabled(userOwner(s), conversation(s));
  const executionLabel = record => {
    try { return providers.forRecord(record).label; } catch { return '模型'; }
  };
  const imagesIn = j => imagesOf(j.input);
  const status = j => `任务 ${j.id}：${j.status === 'running' ? executionLabel(j) + '处理中（' + modeLabel(j) + '）' : labels[j.status] || j.status}，已等待 ${Math.floor((Date.now()-j.createdAt)/1000)} 秒。`
    + (j.progress && j.status === 'running' ? `\n${j.progress}` : '')
    + (j.sessionId ? `\n会话：${j.sessionId}` : '\n独立任务（不绑定网页会话）')
    + (j.backend === 'lmstudio' ? `\n本地模型：${j.model}` : '')
    + (j.preset ? `\n本地预设：${j.preset.name}（版本 ${j.preset.revision.slice(0, 8)}）` : '')
    + (j.skill ? (j.backend === 'lmstudio' ? `\n技能：${j.skill.name}（版本 ${j.skill.revision.slice(0, 8)}）`
      : `\n网页技能：@${j.skill.name}`) : '')
    + (j.imagePrompt ? `\n图片模板：${j.imagePrompt.name}（版本 ${j.imagePrompt.revision.slice(0, 8)}）` : '')
    + (j.reasoningEffort ? `\n推理程度：${reasoningLabel(j.reasoningEffort, modeOf(j))}` : '')
    + (j.webModel ? `\n网页模型：${j.webModel}` : '')
    + (imagesIn(j).length ? `\n参考图片：${imagesIn(j).length} 张` : '')
    + (j.status === 'ready' ? `\n回复发送：${j.delivery === 'sent' ? '成功' : j.deliveryErrorCode === 'delivery_uncertain' ? '送达待确认' : j.delivery === 'failed' ? '失败' : '待发送'}（已确认 ${j.deliveryCursor || 0} 段）。可发送「/task retry ${j.id}」。` : '')
    + (j.deliveryError ? `\n发送详情：${textMessage(j.deliveryError)}` : '')
    + (j.error ? `\n${textMessage(j.error)}` : '');
  const delivery = new Delivery({ platforms, save: job => q.save(job), status, maxChars: maxTextChars,
    maxTotal: maxReplyChars, sendTimeoutMs, mediaSendTimeoutMs });
  const deliver = (job, session) => delivery.deliver(job, session, {
    beforeSend: acknowledgements.get(job.id), imageCaption: imageJobCaption(root, job),
  });
  // 普通消息按原顺序转发；引用回复先附上有明确边界的引用内容，图片依次作为附件。
  async function forward(session, imagePrompt) {
    let segments;
    try { segments = imagePrompt ? [{ type: 'text', text: imagePrompt.text }] : platforms.forSession(session).read(session); }
    catch (err) { return textMessage(safeReason(err.message)); }
    if (!segments.length) return;
    const text = submissionText(segments);
    const inputLimit = imagePrompt ? MAX_PROMPT_CHARS : maxTextChars;
    if (text.length > inputLimit) return `文字最多 ${inputLimit} 字，请缩短后重新发送。`;
    const sources = imagesOf(segments);
    if (sources.length > maxInputImages) return `一次最多发送 ${maxInputImages} 张图片，请减少后重新发送。`;
    // 默认就有一个持续会话：第一次发消息时自动建出来，之后所有消息都留在同一个
    // 网页会话里，所以「把刚才那张图改成蓝色」这类续聊不需要任何命令。
    // 会话数达到上限时 ensure 会抛错，必须在这里拦住 —— 它发生在下面那个 try 之外。
    let chat;
    try { chat = chats.ensure(owner(session), conversation(session), defaultChatName(session, config)); }
    catch (err) { return textMessage(safeReason(err.message)); }
    const mode = modeOf(chat), settings = structuredClone(providerContextOf(chat));
    let provider;
    try { provider = providers.forRecord(chat); } catch (err) { return textMessage(safeReason(err.message)); }
    if (imagePrompt && mode === 'local') return '图片模板通过网页后台提交，请先发送 /mode 聊天，再用 /draw 角色名。';
    let duplicate;
    try { duplicate = q.duplicate(owner(session), conversation(session), session.messageId); }
    catch (err) { return textMessage(safeReason(err.message)); }
    if (duplicate) return notifications(session) ? status(duplicate) : undefined;
    if (busy(chat)) return permissions.denial(session, '/stop')
      ? '当前会话仍在处理上一条消息，请等待完成，或联系开发/管理账号停止后再试。'
      : '当前会话仍在处理上一条消息，请等待完成，或发送「/task stop」停止后再试。';
    preparing.add(chat);
    let staging;
    try {
      const preset = mode === 'local' && settings.preset ? presets.read(settings.preset) : undefined;
      const skill = mode !== 'chat' && settings.skill ? skills.read(settings.skill) : undefined;
      const system = [preset?.prompt, skillContext(skill)].filter(Boolean).join('\n\n');
      if (mode === 'local' && system.length + text.length > config.lmStudioHistoryChars)
        throw Error('预设、技能和本次消息超出本地上下文字数上限，请缩短内容或调整 lmStudioHistoryChars');
      if (sources.length) staging = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-input-'));
      const prepared = [];
      for (const segment of segments) {
        if (segment.type === 'text') { prepared.push(segment); continue; }
        const image = await imageLoader(segment.source, staging, { maxBytes: maxInputBytes });
        prepared.push({ type: 'image', file: image.file, ext: image.ext, mime: image.mime, size: image.size });
      }
      if (!chats.get(chat.id, owner(session), conversation(session))) throw Error('会话已关闭，请重新发送消息');
      if (modeOf(chat) !== mode) throw Error('会话模式已变化，请重新发送消息');
      if (providers.forRecord(chat).id !== provider.id) throw Error('会话供应商已变化，请重新发送消息');
      providers.forTask({ mode, provider: provider.id, input: prepared, skill, preset, imagePrompt,
        webModel: mode === 'chat' ? settings.webModel : undefined,
        reasoningEffort: mode === 'local' ? undefined : settings.reasoningEffort });
      const { job, duplicate: again } = q.enqueue({ owner: owner(session), conversation: conversation(session),
        messageId: session.messageId, sessionId: chat.id, mode, provider: provider.id, reasoningEffort: mode === 'local' ? undefined : settings.reasoningEffort,
        webModel: mode === 'chat' ? settings.webModel : undefined,
        backend: mode === 'local' ? 'lmstudio' : undefined, model: settings.model, preset, skill, imagePrompt, segments: prepared });
      if (again) return notifications(session) ? status(job) : undefined;
      sessions.set(job.id, session);
      if (notifications(session)) {
        const acknowledgement = send(session, `已接收 ${job.id}。`).catch(() => {
          job.acceptanceError = '接收确认未送达';
          try { q.save(job); } catch {}
        });
        acknowledgements.set(job.id, acknowledgement);
        void acknowledgement.then(() => acknowledgements.delete(job.id));
      }
      void q.pump();
    }
    catch (err) { return textMessage(safeReason(err.message)); }
    finally { preparing.delete(chat); if (staging) { try { fs.rmSync(staging, { recursive: true, force: true }); } catch {} } }
  }

  const currentChat = session => chats.current(owner(session), conversation(session));
  const findImageJob = key => q.jobs.find(job => isImageJob(job) && job.messageId === key)?.id;
  function submitImage(session, { key, prompt, caption }) {
    if (typeof key !== 'string' || !key || typeof caption !== 'string' || !caption.trim()
      || typeof prompt !== 'string' || !prompt.trim()) throw Error('生图任务需要唯一编号、提示词和图片说明');
    const known = findImageJob(key);
    if (known) return known;
    const input = [{ type: 'text', text: prompt }];
    const task = { mode: 'chat', provider: 'chatgpt', input };
    providers.forTask(task);
    const { job, duplicate } = q.enqueue({ owner: userOwner(session), conversation: conversation(session),
      messageId: key, mode: task.mode, provider: task.provider, segments: input, imageCaption: caption });
    if (!duplicate) {
      sessions.set(job.id, session);
      setImmediate(() => q.pump());
    }
    return job.id;
  }
  async function forwardGroup(session, request, text, provider) {
    try {
      // Ambient replies must not fill the shared queue ahead of explicit work.
      if (request.trigger === 'random' && (q.active || q.pendingJobs.size)) return { accepted: false };
      const mode = provider === 'lmstudio' ? 'local' : 'chat';
      const model = mode === 'local' ? await providers.forRecord({ mode }).resolveModel(config.lmStudioModel) : undefined;
      if (!groupFriend.current(request)) throw Error('群友设置或记忆已变化，请重新发送');
      if (request.trigger === 'random' && (q.active || q.pendingJobs.size)) return { accepted: false };
      const input = [{ type: 'text', text }];
      providers.forTask({ mode, provider, input });
      const { job, duplicate } = q.enqueue({ owner: userOwner(session), conversation: conversation(session),
        messageId: 'group:' + request.key + ':' + session.messageId, sessionId: 'group:' + request.key, mode, provider, model,
        groupFriend: request, segments: input });
      if (duplicate) return { accepted: false };
      sessions.set(job.id, session);
      void q.pump();
      return { accepted: true };
    } catch (err) { return { accepted: false, error: textMessage(safeReason(err.message)) }; }
  }
  const ensureChat = session => chats.ensure(owner(session), conversation(session), defaultChatName(session, config));
  const currentJob = (session, id) => {
    const channel = conversation(session), chatOwner = owner(session);
    const job = q.find(id, chatOwner, channel, currentChat(session)?.id);
    if (job || !id || chatOwner === userOwner(session)) return job;
    const personal = q.find(id, userOwner(session), channel);
    return isImageJob(personal) ? personal : undefined;
  };
  const modeChanges = new Map();
  async function switchMode(session, target, selectedModel) {
    const mode = normalizeMode(target);
    if (selectedModel && mode !== 'local') throw Error('仅本地模式可指定模型编号');
    const chat = chats.ensure(owner(session), conversation(session), defaultChatName(session, config));
    if (busy(chat)) throw Error('当前会话正在处理任务，请等待完成或用 /task stop 停止后再切换模式');
    const request = Symbol();
    modeChanges.set(chat, request);
    try {
      const before = JSON.stringify({ mode: modeOf(chat), contexts: chat.contexts });
      const model = mode === 'local'
        ? await providers.forRecord({ mode, contexts: chat.contexts }).resolveModel(selectedModel || contextOf(chat, 'local').model || config.lmStudioModel) : undefined;
      if (currentChat(session)?.id !== chat.id || busy(chat) || modeChanges.get(chat) !== request
        || before !== JSON.stringify({ mode: modeOf(chat), contexts: chat.contexts }))
        throw Error('当前会话或模式选择状态已变化，请重试切换模式');
      chats.setMode(chat, mode, model);
      return '已切换到' + modeLabel(chat) + (model ? '：' + model : '') + '。直接发消息即可。'
        + '\n聊天、工作、本地模型的上下文分别保留；/chat new 开启新话题。';
    } finally {
      if (modeChanges.get(chat) === request) modeChanges.delete(chat);
    }
  }
  async function connectionStatus(session, id) {
    const job = currentJob(session, id);
    if (id) return job ? status(job) : '未找到你的任务';
    const chat = currentChat(session) || { contexts: { chat: { provider: config.defaultWebProvider } } }, mode = modeOf(chat), settings = providerContextOf(chat);
    let connection;
    try { connection = await providers.forRecord(chat).status(settings); }
    catch (err) { connection = safeReason(err.message); }
    return textMessage('当前模式：' + modeLabel(chat) + '\n' + connection
      + (mode === 'chat' ? '' : '\n当前技能：' + (settings.skill || '未启用')))
      + '\n' + (job ? status(job) : '当前会话暂无任务');
  }
  function taskStatus(session, id) {
    const job = currentJob(session, id);
    return job ? status(job) : id ? '未找到你的任务' : '当前会话暂无任务';
  }
  function logs(session, value) {
    const option = value?.trim().toLowerCase();
    if (option) {
      if (!['on', 'off', '开启', '关闭', '开', '关'].includes(option)) return '用法：/notify [on|off]';
      try { preferences.set(userOwner(session), conversation(session), ['on', '开启', '开'].includes(option)); }
      catch { return '通知设置保存失败，请稍后重试。'; }
    }
    return notifications(session) ? '过程通知已开启。' : '过程通知已关闭。';
  }
  async function notifyProgress() {
    const j = q.active?.job, s = j && sessions.get(j.id);
    if (!j || j.groupFriend || isImageJob(j) || j.status !== 'running' || !s || j.progressNotified || !notifications(s)
      || Date.now() - j.startedAt < 60000 || !fresh(s)) return;
    j.progressNotified = true;
    await send(s, `任务 ${j.id} 仍在处理。`).catch(() => {});
  }
  return {
    forward, forwardGroup, findImageJob, submitImage, busy, status, owner, userOwner, currentChat, ensureChat, currentJob, notifications, connectionStatus, taskStatus, switchMode, logs, notifyProgress,
    cancelGroup(key) {
      for (const job of q.pendingJobs) {
        if (job.groupFriend?.key !== key) continue;
        q.cancel(job);
        if (job.status === 'cancelled') { sessions.delete(job.id); groupFriend.finished(job.groupFriend); }
      }
    },
    duplicateMessage: session => q.duplicate(owner(session), conversation(session), session.messageId),
    models: session => providers.forRecord({ mode: 'local', contexts: currentChat(session)?.contexts }).models(),
    stop(session, id) {
      const job = currentJob(session, id);
      if (!job) return '未找到你的任务';
      if (job.groupFriend) return '群友任务由管理员通过 /groupfriend off 停止；个人 /task stop 不影响群友。';
      const result = q.cancel(job);
      if (job.status === 'cancelled') sessions.delete(job.id);
      return result;
    },
    retry(session, id) {
      const job = currentJob(session, id);
      if (job?.groupFriend) return '群友回复不支持重发旧任务，请重新 @ 机器人；本群共享记忆会用于新回复。';
      return job ? deliver(job, session) : '未找到你的任务';
    },
    prune() {
      if (!config.retentionDays) return;
      try { const removed = q.prune(config.retentionDays); if (removed) logger.info('已清理 ' + removed + ' 个过期任务'); }
      catch (err) { logger.warn('任务清理失败：' + safeReason(err.message)); }
    },
    hasPendingWork: () => q.pendingJobs.size > 0,
    close() { delivery.close(); q.close(); providers.close(); },
  };
}
module.exports = { createBot };
