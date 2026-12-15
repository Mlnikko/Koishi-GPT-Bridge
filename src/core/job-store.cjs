'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { writeJson } = require('../lib/state.cjs');
const { modeOf } = require('./modes.cjs');

// Pre-v2 image-generation jobs have different semantics and stay untouched.
const JOB_VERSION = 2;
const SUMMARY_VERSION = 1;
const FIELDS = ['version', 'id', 'owner', 'conversation', 'messageId', 'sessionId', 'topicVersion', 'createdAt', 'updatedAt',
  'finishedAt', 'status', 'delivery', 'provider', 'imageCaption'];
const fingerprint = stat => [stat.size, stat.mtimeMs, stat.ctimeMs, stat.ino];
const checksum = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const validIdentity = (job, id) => job?.version === JOB_VERSION && job.id === id && Number.isFinite(job.createdAt)
  && typeof job.owner === 'string' && typeof job.conversation === 'string';

// job.json remains authoritative. Small, disposable summaries avoid parsing and
// retaining every historical prompt/reply at startup. Only active jobs and a
// bounded LRU of requested terminal jobs keep their complete bodies in memory.
class JobStore {
  constructor(root, { cacheSize = 32, migrateJobTopic } = {}) {
    if (!Number.isSafeInteger(cacheSize) || cacheSize < 1) throw Error('任务缓存容量必须为正整数');
    this.root = root; this.cacheSize = cacheSize; this.cache = new Map(); this.uncommitted = new Set(); this.pins = new Set();
    this.migrateJobTopic = migrateJobTopic;
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  }
  metadata(job) {
    const value = { mode: modeOf(job), dir: path.join(this.root, job.id) };
    for (const field of FIELDS) if (job[field] !== undefined) value[field] = job[field];
    return value;
  }
  read(id) {
    const dir = path.join(this.root, id);
    const job = JSON.parse(fs.readFileSync(path.join(dir, 'job.json'), 'utf8'));
    if (!validIdentity(job, id) || !Array.isArray(job.input)) throw Error('任务记录格式无效');
    modeOf(job);
    return { ...job, dir };
  }
  summary(job, stat) {
    const { dir, ...metadata } = this.metadata(job);
    // A failed cache write cannot invalidate a committed job. The fingerprint
    // forces a fallback to job.json on the next startup, including after a crash.
    try {
      stat ||= fs.statSync(path.join(dir, 'job.json'));
      const snapshot = { version: SUMMARY_VERSION, source: fingerprint(stat), job: metadata };
      writeJson(path.join(dir, 'summary.json'), { ...snapshot, checksum: checksum(snapshot) });
    }
    catch {}
  }
  entries() {
    const entries = [];
    for (const entry of fs.readdirSync(this.root, { withFileTypes: true })) {
      const id = entry.name;
      if (!entry.isDirectory() || !/^[a-f0-9]{12}$/.test(id)) continue;
      try {
        const stat = fs.lstatSync(path.join(this.root, id, 'job.json'));
        if (!stat.isFile() || stat.isSymbolicLink()) continue;
        let metadata;
        try {
          const summary = JSON.parse(fs.readFileSync(path.join(this.root, id, 'summary.json'), 'utf8'));
          const snapshot = { version: summary.version, source: summary.source, job: summary.job };
          if (summary.version === SUMMARY_VERSION && validIdentity(summary.job, id)
            && JSON.stringify(summary.source) === JSON.stringify(fingerprint(stat)) && summary.checksum === checksum(snapshot)) {
            modeOf(summary.job);
            metadata = { ...summary.job, dir: path.join(this.root, id) };
          }
        } catch {}
        if (!metadata) {
          const job = this.read(id);
          this.summary(job, stat);
          metadata = this.metadata(job);
        }
        this.migrateJobTopic?.(metadata);
        entries.push(metadata);
      } catch { /* Preserve unreadable/legacy task directories without executing them. */ }
    }
    return entries.sort((a, b) => a.createdAt - b.createdAt);
  }
  get(metadata) {
    let job = this.cache.get(metadata.id);
    if (!job) {
      job = this.read(metadata.id);
      this.migrateJobTopic?.(job);
      if (job.owner !== metadata.owner || job.conversation !== metadata.conversation || job.sessionId !== metadata.sessionId
        || job.createdAt !== metadata.createdAt) throw Error('任务记录归属已变化，请检查数据后重启服务');
    }
    this.remember(job);
    return job;
  }
  remember(job) {
    if (this.newest === job.id && this.cache.get(job.id) === job) { this.trim(); return; }
    this.cache.delete(job.id); this.cache.set(job.id, job);
    this.newest = job.id;
    this.trim();
  }
  trim() {
    if (this.cache.size <= this.cacheSize) return;
    for (const [id, job] of this.cache) {
      if (this.cache.size <= this.cacheSize) break;
      if (!this.uncommitted.has(id) && !this.pins.has(id) && !['queued', 'running'].includes(job.status)
        && job.delivery !== 'sending') this.cache.delete(id);
    }
  }
  pin(job) {
    this.pins.add(job.id); this.remember(job);
    return () => { this.pins.delete(job.id); this.trim(); };
  }
  save(job) {
    this.uncommitted.add(job.id);
    try { writeJson(path.join(job.dir, 'job.json'), job); }
    catch (err) { this.remember(job); throw err; }
    this.uncommitted.delete(job.id);
    this.summary(job);
    this.remember(job);
    return this.metadata(job);
  }
  forget(id) { this.cache.delete(id); this.uncommitted.delete(id); this.pins.delete(id); }
}

module.exports = { JobStore, JOB_VERSION };
