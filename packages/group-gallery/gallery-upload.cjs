'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const configName = 'gallery-upload.json';
const deliveryPath = '/api/koishi/publish';
const retryLimit = 5 * 60 * 1000;
const PERMANENT_REJECTION_STATUSES = new Set([400, 401, 403, 413, 415]);
const queuedFile = /^[a-f0-9]{12}-result-[0-9]\.(?:png|gif|jpg|webp)$/;
const imageSizeLimit = 20 * 1024 * 1024;

function loadConfig(root, raw) {
  if (!raw.url && !raw.groupId && !raw.key) {
    const file = path.join(root, configName);
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { if (error?.code === 'ENOENT') return; throw error; }
  }
  const url = new URL(raw.url);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.pathname !== deliveryPath
    || typeof raw.groupId !== 'string' || !/^[a-z0-9_-]{1,128}$/i.test(raw.groupId)
    || typeof raw.key !== 'string' || !/^koishi_[a-f0-9]{64}$/.test(raw.key)) {
    throw Error('画廊自动上传配置无效');
  }
  return { url: url.href, origin: url.origin, groupId: raw.groupId, key: raw.key };
}

function checkImageFile(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size < 1 || stat.size > imageSizeLimit) throw Error('画廊图片文件无效');
}

// A job may live on a different volume from the plugin's upload queue.
// Stage the full copy before exposing a file that the retry loop can upload.
function queueFile(source, dest) {
  checkImageFile(source);
  try { fs.linkSync(source, dest); }
  catch (error) {
    if (error.code === 'EEXIST') return;
    if (error.code !== 'EXDEV') throw error;
    const temporary = dest + '.' + randomUUID() + '.tmp';
    try {
      fs.copyFileSync(source, temporary, fs.constants.COPYFILE_EXCL);
      fs.renameSync(temporary, dest);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
  }
}

class GalleryUpload {
  constructor(root, logger, { request = fetch, now = Date.now, config = {} } = {}) {
    Object.assign(this, { logger, request, now });
    this.retry = new Map();
    this.quarantined = new Set();
    this.flushQueued = false;
    this.closed = false;
    try {
      this.config = loadConfig(root, config);
      if (!this.config) {
        this.logger.warn('请在群画廊插件中填写上传配置，或在其数据目录放置 gallery-upload.json。');
        return;
      }
      const scope = createHash('sha256').update(JSON.stringify([this.config.url, this.config.groupId])).digest('hex');
      this.spool = path.join(root, 'gallery-outbox', scope);
      fs.mkdirSync(this.spool, { recursive: true, mode: 0o700 });
      this.logger.info('QQ 群画廊自动上传已启用。');
    } catch {
      this.config = undefined;
      this.spool = undefined;
      this.logger.warn('画廊自动上传未启用，请检查插件配置、gallery-upload.json 和上传队列目录。');
    }
  }

  enqueue(payload) {
    if (!this.spool || this.closed || payload?.provider !== 'chatgpt' || payload.platform !== 'qq'
      || payload.isDirect !== false || payload.channelId !== this.config.groupId
      || payload.conversation !== 'qq:' + this.config.groupId || !/^[a-f0-9]{12}$/.test(payload.jobId)
      || !Array.isArray(payload.files)) return;
    for (const source of payload.files) {
      try {
        if (!path.isAbsolute(source)) continue;
        const name = payload.jobId + '-' + path.basename(source);
        if (queuedFile.test(name)) queueFile(source, path.join(this.spool, name));
      } catch {
        this.logger.warn('画廊上传队列保存失败，原图仍保存在桥接任务 ' + payload.jobId + ' 中。');
      }
    }
    if (this.running) {
      this.flushQueued = true;
      return;
    }
    void this.flush();
  }

  async flush() {
    if (!this.spool || this.closed || this.running) return;
    this.running = true;
    this.flushQueued = false;
    try {
      const files = fs.readdirSync(this.spool, { withFileTypes: true });
      for (const entry of files) {
        if (this.closed) break;
        if (!entry.isFile() || !queuedFile.test(entry.name)) continue;
        if (this.quarantined.has(entry.name)) continue;
        const previous = this.retry.get(entry.name);
        if (previous?.at > this.now()) continue;
        const file = path.join(this.spool, entry.name);
        try {
          await this.upload(file);
          fs.unlinkSync(file);
          this.retry.delete(entry.name);
          this.logger.info('已自动发布一张 QQ 群生成图片到画廊。');
        } catch (error) {
          if (PERMANENT_REJECTION_STATUSES.has(error.status)) {
            this.quarantined.add(entry.name);
            this.retry.delete(entry.name);
            if (!this.closed) {
              this.logger.warn(`画廊永久拒绝上传（HTTP ${error.status}），已暂停自动重试该图片：${entry.name}，请检查密钥、群配置或图片大小。`);
            }
            continue;
          }
          const count = (previous?.count || 0) + 1;
          this.retry.set(entry.name, { count, at: this.now() + Math.min(retryLimit, 2000 * 2 ** count) });
          if (!this.closed && (!previous || count === 4)) {
            const status = Number.isInteger(error.status) ? '（HTTP ' + error.status + '）' : '';
            this.logger.warn('画廊上传暂未完成' + status + '，图片已留在本机队列中，会自动重试。');
          }
        }
      }
    } catch {
      if (!this.closed) this.logger.warn('读取本机画廊上传队列失败，稍后会重试。');
    } finally {
      this.running = false;
      if (this.flushQueued && !this.closed) {
        this.flushQueued = false;
        void this.flush();
      }
    }
  }

  async upload(file) {
    checkImageFile(file);
    const controller = new AbortController();
    this.requestController = controller;
    const timer = setTimeout(() => controller.abort(), 25000);
    try {
      const response = await this.request(this.config.url, {
        method: 'POST',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          'Authorization': 'Bearer ' + this.config.key,
          'Content-Type': 'application/octet-stream',
          'X-Koishi-Group-Id': this.config.groupId,
        },
        body: fs.readFileSync(file),
      });
      if (response.status !== 201) {
        await response.body?.cancel();
        throw Object.assign(Error('画廊未确认保存'), { status: response.status });
      }
      const { url } = await response.json();
      const target = new URL(url);
      if (target.origin !== this.config.origin || !/^\/images\/[a-f0-9]{64}$/.test(target.pathname)) {
        throw Error('画廊返回的图片地址无效');
      }
    } finally {
      clearTimeout(timer);
      this.requestController = undefined;
    }
  }

  close() {
    this.closed = true;
    this.requestController?.abort();
  }
}

module.exports = { GalleryUpload };
