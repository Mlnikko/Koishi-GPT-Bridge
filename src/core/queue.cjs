'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { MAX_INPUT_IMAGES } = require('../lib/image.cjs');
const { submissionText, imagesOf, isEmpty } = require('./message.cjs');
const { validateSegments, markDeliveredIfComplete } = require('../lib/reply.cjs');
const { recoverAssets } = require('../lib/reply-assets.cjs');
const { JobStore, JOB_VERSION } = require('./job-store.cjs');
const { normalizeReasoning } = require('./reasoning.cjs');
const { normalizeWebModel } = require('./web-model.cjs');
const { validatePresetSnapshot } = require('./presets.cjs');
const { validateSkillSnapshot } = require('./skills.cjs');
const { providerOf } = require('./providers.cjs');
const { modeOf, normalizeMode, MODES } = require('./modes.cjs');
const { validateImagePrompt, MAX_PROMPT_CHARS } = require('./image-prompts.cjs');
const { isImageJob } = require('../lib/image-job.cjs');

const MAX_INPUT_CHARS = 1500;
const MAX_QUEUED = 5;
const pending = job => ['queued', 'running'].includes(job.status);
const key = (...parts) => JSON.stringify(parts);

function jobOutput(job, segments) {
  if (!isImageJob(job)) return segments;
  const image = segments.find(segment => segment.type === 'image');
  if (!image) throw Object.assign(Error('本次生图没有返回图片'), { code: 'no_image' });
  return [image];
}

function recoverJob(job) {
  if (pending(job)) {
    job.status = 'interrupted'; job.error = '服务重启，原任务状态待确认；未自动重试';
    try {
      const receipt = JSON.parse(fs.readFileSync(path.join(job.dir, 'result.json'), 'utf8'));
      if (receipt.id === job.id && (receipt.provider ?? (job.backend === 'lmstudio' ? 'lmstudio' : 'chatgpt')) === providerOf(job)) {
        const assets = recoverAssets(job.dir);
        job.output = jobOutput(job, validateSegments(receipt.segments, { uploaded: assets.size, assets }));
        job.threadId = receipt.threadId; job.status = 'ready'; delete job.error;
      }
    } catch (err) {
      if (err.code === 'no_image') { job.status = 'failed'; job.error = err.message; job.errorCode = err.code; }
    }
    job.finishedAt = Date.now();
  } else if (!markDeliveredIfComplete(job, job.updatedAt)) {
    job.delivery = 'failed'; job.deliveryError = '服务重启，未确认片段的送达状态不确定；可用 /task retry 继续';
    if (isImageJob(job)) job.deliveryErrorCode = 'delivery_uncertain';
  }
}

// The download staging directory and the job directory normally share a volume,
// but a configured temp path may not; fall back to copy + unlink in that case.
function moveFile(source, destination) {
  try { fs.renameSync(source, destination); }
  catch (err) {
    if (err.code !== 'EXDEV') throw err;
    fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL);
    fs.unlinkSync(source);
  }
}

class JobQueue {
  constructor(root, runner, onChange = async () => {}, { maxImages = MAX_INPUT_IMAGES, maxChars = MAX_INPUT_CHARS, maxGroupChars = 10000, historyCacheSize = 32 } = {}) {
    this.root = root; this.runner = runner; this.onChange = onChange;
    this.maxImages = maxImages; this.maxChars = maxChars; this.maxGroupChars = maxGroupChars;
    this.active = null; this.closed = false;
    this.byId = new Map(); this.byMessage = new Map(); this.latest = new Map(); this.pendingJobs = new Set();
    this.store = new JobStore(root, { cacheSize: historyCacheSize });
    this.jobs = this.store.entries();
    this.awaitingRecovery = new Set();
    for (const metadata of this.jobs) {
      this.indexJob(metadata);
      if (!pending(metadata) && !(metadata.status === 'ready' && metadata.delivery === 'sending')) continue;
      this.awaitingRecovery.add(metadata.id);
      try { this.readJob(metadata); }
      catch { /* Keep the message indexed and retry reading the body on lookup. */ }
    }
  }
  readJob(metadata) {
    const job = this.store.get(metadata);
    if (this.awaitingRecovery.delete(job.id)) recoverJob(job);
    else {
      // Correct older failed records lazily, without scanning historical reply bodies.
      const repaired = job.status === 'ready' && job.delivery === 'failed' && markDeliveredIfComplete(job, job.updatedAt);
      if (!repaired && !this.store.uncommitted.has(job.id)) return job;
    }
    try { this.save(job); }
    catch {
      // JobStore pins the recovered body on write failure. Preserve its identity
      // and retry the same state write on the next lookup.
      Object.assign(metadata, this.store.metadata(job));
    }
    return job;
  }
  indexJob(job) {
    this.byId.set(job.id, job);
    if (job.messageId) {
      const messageKey = key(job.owner, job.conversation, job.messageId);
      if (!this.byMessage.has(messageKey)) this.byMessage.set(messageKey, job);
    }
    const scopes = [key(job.owner, job.conversation)];
    if (job.sessionId) scopes.push(key(job.owner, job.conversation, job.sessionId));
    for (const scope of scopes) {
      const latest = this.latest.get(scope);
      if (!latest || latest.createdAt <= job.createdAt) this.latest.set(scope, job);
    }
  }
  duplicate(owner, conversation, messageId) {
    const job = messageId && this.byMessage.get(key(owner, conversation, messageId));
    return job ? this.readJob(job) : undefined;
  }
  busy(sessionId, scope) {
    return Array.from(this.pendingJobs).some(j => j.sessionId === sessionId && pending(j)
      && (!scope || (j.owner === scope.owner && j.conversation === scope.chat)));
  }
  save(j) {
    j.updatedAt = Date.now();
    const metadata = this.store.save(j), existing = this.byId.get(j.id);
    if (existing) Object.assign(existing, metadata);
    if (pending(j)) this.pendingJobs.add(j); else this.pendingJobs.delete(j);
  }
  // `segments` 是入站适配器产出的有序片段；图片片段此时还指向下载暂存目录，
  // 任务目录建好之后统一搬进来，这样重启也能解析出每一张参考图。
  enqueue({ owner, conversation, messageId, sessionId, mode, provider, reasoningEffort, webModel, backend, model, preset, skill, imagePrompt, groupFriend, imageCaption, segments = [] }) {
    const duplicate = this.duplicate(owner, conversation, messageId);
    if (duplicate) return { job: duplicate, duplicate: true };
    if (this.closed) throw new Error('桥接服务正在关闭');
    mode = mode === undefined ? modeOf({ backend, skill }) : normalizeMode(mode);
    if (provider !== undefined && (typeof provider !== 'string' || !/^[a-z][a-z0-9-]*$/.test(provider))) throw Error('无效的模型供应商编号');
    if (backend !== undefined && backend !== MODES[mode].backend) throw Error('任务模式与执行后端不一致');
    if (mode === 'chat' && skill) throw Error('聊天模式不调用技能，请切换到工作模式');
    if (reasoningEffort !== undefined) reasoningEffort = normalizeReasoning(reasoningEffort, mode, provider);
    if (webModel !== undefined) {
      if (mode !== 'chat' || provider !== 'gemini') throw Error('网页模型选择只适用于 Gemini 聊天任务；DeepSeek 使用深度思考开关');
      webModel = normalizeWebModel(webModel, provider);
    }
    if (skill !== undefined) skill = validateSkillSnapshot(skill);
    if (preset !== undefined) {
      if (mode !== 'local') throw Error('预设只适用于本地模型任务');
      preset = validatePresetSnapshot(preset);
    }
    if (sessionId && Array.from(this.pendingJobs).some(j => j.sessionId === sessionId && j.owner === owner && j.conversation === conversation && pending(j))) {
      throw new Error('当前会话仍在处理上一条消息，请等待完成，或发送「/task stop」停止后再试。');
    }
    const list = Array.isArray(segments) ? segments : [];
    const text = submissionText(list);
    if (imagePrompt !== undefined) {
      if (mode === 'local') throw Error('图片提示词只适用于网页后台');
      imagePrompt = validateImagePrompt(imagePrompt);
      if (list.length !== 1 || list[0].type !== 'text' || text !== imagePrompt.text)
        throw Error('图片提示词与任务正文不一致');
    }
    if (groupFriend !== undefined && (!groupFriend || typeof groupFriend.key !== 'string' || typeof groupFriend.epoch !== 'string'
      || !['random', 'mention'].includes(groupFriend.trigger) || imagePrompt || preset || skill
      || list.some(segment => segment.type !== 'text')))
      throw Error('无效的群友任务');
    const maxChars = groupFriend ? this.maxGroupChars : (imagePrompt || imageCaption) ? MAX_PROMPT_CHARS : this.maxChars;
    if (text.length > maxChars) throw new Error(`文字最多 ${maxChars} 字，请缩短后重新发送`);
    if (isEmpty(list)) throw new Error('消息里既没有文字也没有图片');
    if (imagesOf(list).length > this.maxImages) throw new Error(`一次最多发送 ${this.maxImages} 张图片`);
    if (Array.from(this.pendingJobs).filter(pending).length >= MAX_QUEUED) throw new Error('队列已满，请稍后再试');
    const id = randomUUID().replaceAll('-', '').slice(0, 12);
    const dir = path.join(this.root, id);
    const input = [];
    fs.mkdirSync(dir, { mode: 0o700 });
    try {
      let index = 0;
      for (const segment of list) {
        if (segment.type !== 'image') { input.push({ type: 'text', text: segment.text }); continue; }
        const name = `input-${index}.${segment.ext}`;
        moveFile(segment.file, path.join(dir, name));
        input.push({ type: 'image', file: name, mime: segment.mime, size: segment.size });
        index++;
      }
    } catch (err) { fs.rmSync(dir, { recursive: true, force: true }); throw err; }
    const j = { version: JOB_VERSION, id, owner, conversation, messageId, sessionId, input, mode, ...(provider === undefined ? {} : { provider }),
      ...(mode === 'local' ? { backend: 'lmstudio', model } : {}),
      ...(preset ? { preset } : {}),
      ...(skill ? { skill } : {}),
      ...(imagePrompt ? { imagePrompt } : {}),
      ...(groupFriend ? { groupFriend } : {}),
      ...(imageCaption ? { imageCaption } : {}),
      ...(reasoningEffort && reasoningEffort !== 'default' ? { reasoningEffort } : {}),
      ...(webModel ? { webModel } : {}),
      status: 'queued', delivery: 'pending', createdAt: Date.now(), dir };
    try { this.save(j); } catch (err) { this.store.forget(j.id); fs.rmSync(dir, { recursive: true, force: true }); throw err; }
    const metadata = this.store.metadata(j);
    this.jobs.push(metadata);
    this.indexJob(metadata);
    return { job: j, duplicate: false };
  }
  find(id, owner, conversation, sessionId) {
    const job = id ? this.byId.get(id) : this.latest.get(sessionId ? key(owner, conversation, sessionId) : key(owner, conversation));
    return job?.owner === owner && job.conversation === conversation ? this.readJob(job) : undefined;
  }
  async pump() {
    if (this.active || this.closed) return;
    const job = Array.from(this.pendingJobs).find(j => j.status === 'queued'); if (!job) return;
    const controller = new AbortController(), active = { job, controller }; this.active = active;
    const unpin = this.store.pin(job);
    try {
      try {
        job.status = 'running'; job.startedAt = Date.now(); this.save(job);
        try {
          try { await this.onChange(job); } catch {}
          const output = await this.runner(job, controller.signal, threadId => { job.threadId = threadId; this.save(job); });
          if (controller.signal.aborted) { job.status = 'cancelled'; }
          else { job.output = jobOutput(job, output); job.status = 'ready'; }
        } catch (err) {
          job.status = controller.signal.aborted ? 'cancelled' : 'failed';
          job.error = String(err.message).slice(0,1000); job.errorCode = err.code || 'unknown';
        }
        job.finishedAt = Date.now();
        this.save(job);
      } catch (err) {
        job.persistenceError = String(err.message || err).slice(0, 300);
        if (job.status === 'running') {
          job.status = 'failed'; job.error = '任务状态保存失败，未提交网页'; job.finishedAt = Date.now();
        }
        try { this.save(job); } catch { return; }
      }
      // Notify after either successful commit, releasing the execution slot
      // first so a slow delivery does not delay the next generation.
      this.release(active);
      try { await this.onChange(job); } catch {}
    } finally {
      if (!pending(job)) this.pendingJobs.delete(job);
      this.release(active);
      unpin();
    }
  }
  release(active) {
    if (this.active !== active) return;
    this.active = null;
    if (!this.closed) setImmediate(() => this.pump());
  }
  cancel(j) {
    if (j.status === 'queued') { j.status = 'cancelled'; j.finishedAt = Date.now(); this.save(j); return '已取消排队任务'; }
    if (j.status === 'running' && this.active?.job.id === j.id) {
      this.active.controller.abort();
      return j.backend === 'lmstudio' ? '已请求停止本地模型任务' : '已请求停止生成，等待网页确认';
    }
    return '任务已结束，无需取消';
  }
  // Reference images and replies are kept forever by default, because the
  // retention window is a policy decision rather than a technical one. Setting
  // retentionDays opts in: terminal jobs older than the window are removed whole.
  prune(retentionDays) {
    const days = Number(retentionDays) || 0;
    if (days <= 0) return 0;
    const cutoff = Date.now() - days * 86400000;
    let removed = 0;
    const retained = [];
    for (const job of this.jobs) {
      const expired = this.active?.job.id !== job.id && !this.store.pins.has(job.id) && !this.store.uncommitted.has(job.id) && job.delivery !== 'sending'
        && ['ready', 'failed', 'cancelled', 'interrupted'].includes(job.status)
        && (job.finishedAt || job.updatedAt || job.createdAt) <= cutoff;
      if (expired) {
        try { fs.rmSync(job.dir, { recursive: true, force: true }); this.store.forget(job.id); removed++; continue; } catch {}
      }
      retained.push(job);
    }
    if (removed) {
      this.jobs = retained;
      this.byId.clear(); this.byMessage.clear(); this.latest.clear();
      for (const job of retained) this.indexJob(job);
    }
    return removed;
  }
  close() { this.closed = true; this.active?.controller.abort(); }
}
module.exports = { JobQueue, JOB_VERSION, MAX_INPUT_CHARS, MAX_QUEUED };
