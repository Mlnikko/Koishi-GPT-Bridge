'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { MAX_INPUT_IMAGES } = require('../lib/image.cjs');
const { submissionText, imagesOf, isEmpty } = require('./message.cjs');
const { validateSegments, markDeliveredIfComplete } = require('../lib/reply.cjs');
const { recoverAssets } = require('../lib/reply-assets.cjs');
const { JobStore, JOB_VERSION } = require('./job-store.cjs');
const { validateSkillSnapshot } = require('./skills.cjs');
const { providerOf } = require('./providers.cjs');
const { webProvider, normalizeReasoning, normalizeWebModel } = require('./web-providers.cjs');
const { normalizeMode } = require('./modes.cjs');
const { DEFAULT_JOB_POLICY } = require('./job-policy.cjs');

const MAX_INPUT_CHARS = 1500;
const MAX_QUEUED = 5;
const pending = job => ['queued', 'running'].includes(job.status);
const key = (...parts) => JSON.stringify(parts);

// A disposed queue can still receive an acknowledgement. Allow that final
// write until another queue takes over the same directory. Koishi can evict
// this module during reload, so share weak references across module copies.
function claimWriter(root) {
  const writers = globalThis[Symbol.for('koishi-plugin-chatgpt-bridge.job-writers')] ??= new Set();
  const writer = { root: fs.realpathSync.native(root), closed: false, replaced: false };
  for (const ref of writers) {
    const previous = ref.deref();
    if (previous && previous.root !== writer.root) continue;
    if (previous && !previous.closed) throw Error('任务目录正在使用，请先停用原实例或配置独立的 dataDir');
    if (previous) previous.replaced = true;
    writers.delete(ref);
  }
  writers.add(new WeakRef(writer));
  return writer;
}

function recoverJob(job, policy) {
  if (pending(job)) {
    job.status = 'interrupted'; job.error = '服务重启，原任务状态待确认；未自动重试';
    try {
      const receipt = JSON.parse(fs.readFileSync(path.join(job.dir, 'result.json'), 'utf8'));
      if (receipt.id === job.id && (receipt.provider ?? 'chatgpt') === providerOf(job)) {
        const assets = recoverAssets(job.dir);
        const validated = validateSegments(receipt.segments, { uploaded: assets.size, assets });
        job.output = policy.transformOutput ? policy.transformOutput(job, validated) : validated;
        job.threadId = receipt.threadId; job.status = 'ready'; delete job.error;
      }
    } catch (err) {
      if (err.code === 'no_image') { job.status = 'failed'; job.error = err.message; job.errorCode = err.code; }
    }
    job.finishedAt = Date.now();
  } else if (!markDeliveredIfComplete(job, job.updatedAt)) {
    job.delivery = 'failed'; job.deliveryError = '服务重启，未确认片段的送达状态不确定；可用 /task retry 继续';
    policy.onRecoverSendingFailure?.(job);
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
  constructor(root, runner, onChange = async () => {}, { maxImages = MAX_INPUT_IMAGES, maxChars = MAX_INPUT_CHARS,
    historyCacheSize = 32, policy = DEFAULT_JOB_POLICY, migrateJobTopic } = {}) {
    this.root = root; this.runner = runner; this.onChange = onChange;
    this.maxImages = maxImages; this.maxChars = maxChars; this.policy = policy;
    this.active = new Map(); this.closed = false;
    this.byId = new Map(); this.byMessage = new Map(); this.byLookupKey = new Map(); this.latest = new Map(); this.pendingJobs = new Set();
    this.store = new JobStore(root, { cacheSize: historyCacheSize, migrateJobTopic });
    this.writer = claimWriter(root);
    try { this.restore(); }
    catch (error) { this.close(); throw error; }
  }
  restore() {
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
    if (this.awaitingRecovery.delete(job.id)) recoverJob(job, this.policy);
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
    const lookupKey = this.policy.lookupKey?.(job);
    if (lookupKey && !this.byLookupKey.has(lookupKey)) this.byLookupKey.set(lookupKey, job);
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
    if (!sessionId) return false;
    for (const j of this.pendingJobs) {
      if (j.sessionId === sessionId && pending(j)
        && (!scope || (j.owner === scope.owner && j.conversation === scope.chat))) return true;
    }
    return false;
  }
  save(j) {
    if (this.writer.replaced) return;
    j.updatedAt = Date.now();
    const metadata = this.store.save(j), existing = this.byId.get(j.id);
    if (existing) Object.assign(existing, metadata);
    if (pending(j)) this.pendingJobs.add(j); else this.pendingJobs.delete(j);
  }
  // `segments` 是入站适配器产出的有序片段；图片片段此时还指向下载暂存目录，
  // 任务目录建好之后统一搬进来，这样重启也能解析出每一张参考图。
  enqueue(request) {
    const { owner, conversation, messageId, sessionId, segments = [] } = request;
    let { mode, provider, reasoningEffort, webModel, skill } = request;
    const duplicate = this.duplicate(owner, conversation, messageId);
    if (duplicate) return { job: duplicate, duplicate: true };
    if (this.closed || this.writer.replaced) throw new Error('桥接服务正在关闭');
    mode = mode === undefined ? 'chat' : normalizeMode(mode);
    if (provider !== undefined && (typeof provider !== 'string' || !/^[a-z][a-z0-9-]*$/.test(provider))) throw Error('无效的模型供应商编号');
    if (skill && !webProvider(provider).capabilities.nativeSkills) throw Error('当前网页后台不支持原生技能');
    if (reasoningEffort !== undefined) reasoningEffort = normalizeReasoning(reasoningEffort, mode, provider);
    if (webModel !== undefined) {
      const site = webProvider(provider || 'chatgpt');
      if (site.capabilities.webModel !== true) throw Error(`${site.label} 不支持网页模型选择`);
      webModel = normalizeWebModel(webModel, site.id);
    }
    if (skill !== undefined) skill = validateSkillSnapshot(skill);
    if (this.busy(sessionId, { owner, chat: conversation })) {
      throw new Error('当前会话仍在处理上一条消息，请等待完成，或发送「/task stop」停止后再试。');
    }
    const list = Array.isArray(segments) ? segments : [];
    const text = submissionText(list);
    const maxChars = this.policy.maxInputChars ? this.policy.maxInputChars(request, this.maxChars) : this.maxChars;
    if (text.length > maxChars) throw new Error(`文字最多 ${maxChars} 字，请缩短后重新发送`);
    if (isEmpty(list)) throw new Error('消息里既没有文字也没有图片');
    if (imagesOf(list).length > this.maxImages) throw new Error(`一次最多发送 ${this.maxImages} 张图片`);
    let activeCount = 0;
    for (const j of this.pendingJobs) if (pending(j) && ++activeCount >= MAX_QUEUED) throw new Error('队列已满，请稍后再试');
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
    const extra = this.policy.extraFields ? this.policy.extraFields(request) : {};
    const j = {
      version: JOB_VERSION, id, owner, conversation, messageId, sessionId, input, mode,
      ...(sessionId && request.topicVersion ? { topicVersion: request.topicVersion } : {}),
      ...(provider === undefined ? {} : { provider }),
      ...(skill ? { skill } : {}),
      ...extra,
      ...(reasoningEffort && reasoningEffort !== 'default' ? { reasoningEffort } : {}),
      ...(webModel ? { webModel } : {}),
      status: 'queued', delivery: 'pending', createdAt: Date.now(), dir,
    };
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
  findByLookupKey(lookupKey) {
    return lookupKey ? this.byLookupKey.get(lookupKey)?.id : undefined;
  }
  async pump() {
    if (this.closed || this.writer.replaced) return;
    const started = [];
    for (const job of this.pendingJobs) {
      const provider = providerOf(job);
      if (job.status === 'queued' && !this.active.has(provider)) started.push(this.execute(job, provider));
    }
    await Promise.all(started);
  }
  async execute(job, provider) {
    const controller = new AbortController(), active = { job, controller, provider };
    this.active.set(provider, active);
    const unpin = this.store.pin(job);
    try {
      try {
        job.status = 'running'; job.startedAt = Date.now(); this.save(job);
        try {
          try { await this.onChange(job); } catch {}
          const output = await this.runner(job, controller.signal, threadId => { job.threadId = threadId; this.save(job); });
          if (controller.signal.aborted) { job.status = 'cancelled'; }
          else {
            job.output = this.policy.transformOutput ? this.policy.transformOutput(job, output) : output;
            job.status = 'ready';
          }
        } catch (err) {
          job.status = controller.signal.aborted ? 'cancelled' : 'failed';
          job.error = String(err.message).slice(0, 1000); job.errorCode = err.code || 'unknown';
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
    if (this.active.get(active.provider) !== active) return;
    this.active.delete(active.provider);
    if (!this.closed) setImmediate(() => this.pump());
  }
  cancel(j) {
    if (j.status === 'queued') { j.status = 'cancelled'; j.finishedAt = Date.now(); this.save(j); return '已取消排队任务'; }
    const active = this.active.get(providerOf(j));
    if (j.status === 'running' && active?.job.id === j.id) {
      active.controller.abort();
      return '已请求停止生成，等待网页确认';
    }
    return '任务已结束，无需取消';
  }
  // Reference images and replies are kept forever by default, because the
  // retention window is a policy decision rather than a technical one. Setting
  // retentionDays opts in: terminal jobs older than the window are removed whole.
  prune(retentionDays) {
    if (this.writer.replaced) return 0;
    const days = Number(retentionDays) || 0;
    if (days <= 0) return 0;
    const cutoff = Date.now() - days * 86400000;
    let removed = 0;
    const retained = [];
    for (const job of this.jobs) {
      const expired = !this.store.pins.has(job.id) && !this.store.uncommitted.has(job.id) && job.delivery !== 'sending'
        && ['ready', 'failed', 'cancelled', 'interrupted'].includes(job.status)
        && (job.finishedAt || job.updatedAt || job.createdAt) <= cutoff;
      if (expired) {
        try { fs.rmSync(job.dir, { recursive: true, force: true }); this.store.forget(job.id); removed++; continue; } catch {}
      }
      retained.push(job);
    }
    if (removed) {
      this.jobs = retained;
      this.byId.clear(); this.byMessage.clear(); this.byLookupKey.clear(); this.latest.clear();
      for (const job of retained) this.indexJob(job);
    }
    return removed;
  }
  close() {
    this.closed = true;
    this.writer.closed = true;
    for (const { controller } of this.active.values()) controller.abort();
  }
}
module.exports = { JobQueue, JOB_VERSION, MAX_INPUT_CHARS, MAX_QUEUED };
