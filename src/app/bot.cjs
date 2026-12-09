'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Delivery } = require('./delivery.cjs');
const { JobQueue } = require('../core/queue.cjs');
const { submissionText, imagesOf } = require('../core/message.cjs');
const { modeOf, modeLabel, normalizeMode } = require('../core/modes.cjs');
const { providerOf, providerContextOf } = require('../core/providers.cjs');
const { reasoningLabel } = require('../core/web-providers.cjs');
const { textMessage, safeReason } = require('../lib/feedback.cjs');
const { downloadImage } = require('../lib/image.cjs');
const { createRunner } = require('./engines.cjs');
const { conversation, conversationOwner, defaultChatName } = require('./session-scope.cjs');
const { CommandPermissions } = require('../core/command-permissions.cjs');
const { createImageJobs } = require('./image-jobs.cjs');

const STATUS_LABELS = { queued: '排队中', running: '处理中', ready: '回复已取回', failed: '处理失败', cancelled: '已取消', interrupted: '服务重启，状态待确认' };

function formatJobStatus(j, { providers }) {
  let label = '模型';
  try { label = providers.forRecord(j).label; } catch {}
  const provider = providerOf(j);
  const inputImages = imagesOf(j.input).length;
  return `任务 ${j.id}：${j.status === 'running' ? label + '处理中（' + modeLabel(j) + '）' : STATUS_LABELS[j.status] || j.status}，已等待 ${Math.floor((Date.now() - j.createdAt) / 1000)} 秒。`
    + (j.progress && j.status === 'running' ? `\n${j.progress}` : '')
    + (j.sessionId ? `\n会话：${j.sessionId}` : '\n独立任务（不绑定网页会话）')
    + (j.skill ? `\n网页技能：@${j.skill.name}` : '')
    + (j.reasoningEffort ? `\n推理程度：${reasoningLabel(j.reasoningEffort, modeOf(j), provider)}` : '')
    + (j.webModel ? `\n网页模型：${j.webModel}` : '')
    + (inputImages ? `\n参考图片：${inputImages} 张` : '')
    + (j.status === 'ready' ? `\n回复发送：${j.delivery === 'sent' ? '成功' : j.deliveryErrorCode === 'delivery_uncertain' ? '送达待确认' : j.delivery === 'failed' ? '失败' : '待发送'}（已确认 ${j.deliveryCursor || 0} 段）。可发送「/task retry ${j.id}」。` : '')
    + (j.deliveryError ? `\n发送详情：${textMessage(j.deliveryError)}` : '')
    + (j.error ? `\n${textMessage(j.error)}` : '');
}

function createBot(config, { chats, skills, preferences, providers, platforms, logger, onGeneratedImages, permissions = new CommandPermissions(config, { platforms }), imageLoader = downloadImage }) {
  const { dataDir: root, maxTextChars, maxReplyChars, maxInputImages, maxInputBytes,
    sendTimeoutMs, mediaSendTimeoutMs, replyTimeoutMs } = config;
  const sessions = new Map();
  const acknowledgements = new Map();
  const preparing = new Set();
  function busy(chat) {
    if (typeof chat === 'string') return [...preparing].some(item => item.id === chat) || q.busy(chat);
    return preparing.has(chat) || q.busy(chat.id, chat);
  }
  const q = new JobQueue(path.join(root, 'jobs'), createRunner({
    chats, providers, platforms, replyTimeoutMs, getSession: id => sessions.get(id),
    onProgress: (job, phase) => { job.progress = phase; },
  }), async j => {
    const session = sessions.get(j.id);
    if (j.status !== 'running') sessions.delete(j.id);
    if (!session) return;
    if (j.status === 'ready') {
      if (imageJobs.shouldPublish(j)) onGeneratedImages?.(j, session);
      const message = await deliver(j, session);
      if (message) await send(session, message).catch(() => {});
    } else if (j.status === 'failed') {
      await acknowledgements.get(j.id);
      try {
        await send(session, textMessage(`${imageJobs.failureHeading(j)}：${safeReason(j.error)}`));
        j.feedbackDelivery = 'sent';
      } catch (err) {
        j.feedbackDelivery = 'failed'; j.deliveryError = String(err.message).slice(0, 300);
        try { logger.warn(`任务 ${j.id} 的失败反馈未送达，请使用「/task ${j.id}」查询。`); } catch {}
      }
      q.save(j);
    }
  }, { maxImages: maxInputImages, maxChars: maxTextChars });

  const fresh = s => platforms.forSession(s).isFresh(s);
  const userOwner = s => platforms.forSession(s).owner(s);
  const owner = s => conversationOwner(s, userOwner(s), config);
  const imageJobs = createImageJobs({ queue: q, providers, sessions, userOwner, conversation });
  const send = (...args) => delivery.send(...args);
  const notifications = s => preferences.enabled(userOwner(s), conversation(s));
  const status = j => formatJobStatus(j, { providers });
  const delivery = new Delivery({ platforms, save: job => q.save(job), status, maxChars: maxTextChars,
    maxTotal: maxReplyChars, sendTimeoutMs, mediaSendTimeoutMs });
  const deliver = (job, session) => delivery.deliver(job, session, {
    beforeSend: acknowledgements.get(job.id),
    policy: imageJobs.deliveryPolicy(job),
  });

  async function forward(session) {
    let segments;
    try { segments = platforms.forSession(session).read(session); }
    catch (err) { return textMessage(safeReason(err.message)); }
    if (!segments.length) return;
    const text = submissionText(segments);
    if (text.length > maxTextChars) return `文字最多 ${maxTextChars} 字，请缩短后重新发送。`;
    const sources = imagesOf(segments);
    if (sources.length > maxInputImages) return `一次最多发送 ${maxInputImages} 张图片，请减少后重新发送。`;
    let chat;
    try { chat = chats.ensure(owner(session), conversation(session), defaultChatName(session, config)); }
    catch (err) { return textMessage(safeReason(err.message)); }
    const mode = modeOf(chat), settings = { ...providerContextOf(chat) };
    let provider;
    try { provider = providers.forRecord(chat); } catch (err) { return textMessage(safeReason(err.message)); }
    let duplicate;
    try { duplicate = q.duplicate(owner(session), conversation(session), session.messageId); }
    catch (err) { return textMessage(safeReason(err.message)); }
    if (duplicate) return notifications(session) ? status(duplicate) : undefined;
    if (busy(chat)) return permissions.denial(session, '/task stop')
      ? '当前会话仍在处理上一条消息，请等待完成，或联系开发/管理账号停止后再试。'
      : '当前会话仍在处理上一条消息，请等待完成，或发送「/task stop」停止后再试。';
    preparing.add(chat);
    let staging;
    try {
      const skill = mode === 'work' && settings.skill ? skills.read(settings.skill) : undefined;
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
      providers.forTask({ mode, provider: provider.id, input: prepared, skill,
        webModel: mode === 'chat' ? settings.webModel : undefined,
        reasoningEffort: settings.reasoningEffort });
      const { job, duplicate: again } = q.enqueue({ owner: owner(session), conversation: conversation(session),
        messageId: session.messageId, sessionId: chat.id, mode, provider: provider.id, reasoningEffort: settings.reasoningEffort,
        webModel: mode === 'chat' ? settings.webModel : undefined,
        skill, segments: prepared });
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
    } catch (err) {
      return textMessage(safeReason(err.message));
    } finally {
      preparing.delete(chat);
      if (staging) { try { fs.rmSync(staging, { recursive: true, force: true }); } catch {} }
    }
  }

  const currentChat = session => chats.current(owner(session), conversation(session));
  const previewChat = session => chats.preview(owner(session), conversation(session));
  const ensureChat = session => chats.ensure(owner(session), conversation(session), defaultChatName(session, config));
  const currentJob = (session, id) => {
    const channel = conversation(session), chatOwner = owner(session);
    const job = q.find(id, chatOwner, channel, currentChat(session)?.id);
    if (job || !id || chatOwner === userOwner(session)) return job;
    const personal = q.find(id, userOwner(session), channel);
    return imageJobs.isImageJob(personal) ? personal : undefined;
  };
  async function switchMode(session, target) {
    const mode = normalizeMode(target);
    const chat = chats.ensure(owner(session), conversation(session), defaultChatName(session, config));
    if (busy(chat)) throw Error('当前会话正在处理任务，请等待完成或用 /task stop 停止后再切换模式');
    chats.setMode(chat, mode);
    return '已切换到' + modeLabel(chat) + '。直接发消息即可。'
      + '\n聊天与工作模式的上下文分别保留；/chat new 开启新话题。';
  }
  async function connectionStatus(session, id) {
    const job = currentJob(session, id);
    if (id) return job ? status(job) : '未找到你的任务';
    const chat = previewChat(session), mode = modeOf(chat), settings = providerContextOf(chat);
    let connection;
    try { connection = await providers.forRecord(chat).status(settings); }
    catch (err) { connection = safeReason(err.message); }
    return textMessage('当前模式：' + modeLabel(chat) + '\n' + connection
      + (mode === 'work' ? '\n当前技能：' + (settings.skill || '未启用') : ''))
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
    if (!j || imageJobs.isImageJob(j) || j.status !== 'running' || !s || j.progressNotified || !notifications(s)
      || Date.now() - j.startedAt < 60000 || !fresh(s)) return;
    j.progressNotified = true;
    await send(s, `任务 ${j.id} 仍在处理。`).catch(() => {});
  }
  return {
    forward,
    findImageJob: imageJobs.findImageJob,
    submitImage: imageJobs.submitImage,
    busy, owner, userOwner, currentChat, previewChat, ensureChat, currentJob, connectionStatus, taskStatus, switchMode, logs, notifyProgress,
    stop(session, id) {
      const job = currentJob(session, id);
      if (!job) return '未找到你的任务';
      const result = q.cancel(job);
      if (job.status === 'cancelled') sessions.delete(job.id);
      return result;
    },
    retry(session, id) {
      const job = currentJob(session, id);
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
