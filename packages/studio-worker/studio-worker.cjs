'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomUUID } = require('node:crypto');

const studioRoute = '/api/studio/worker';
const isUuid = value => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value);
const timeout = 7 * 60 * 1000;
const ASSET_LIMIT = 20 * 1024 * 1024;
const MAX_ASSETS = 10;
const EXTENSIONS = Object.freeze({ 'image/png': 'png', 'image/gif': 'gif', 'image/jpeg': 'jpg', 'image/webp': 'webp' });
const failureReasons = new Set(['offline', 'login', 'failed', 'no_image', 'interrupted']);
const corruptRecord = error => error instanceof SyntaxError || ['image_invalid', 'ENOENT', 'ENOTDIR', 'EISDIR', 'ELOOP'].includes(error.code);
const isGeneratedImage = part => part?.type === 'image' && !part.webReference;

function writeAtomic(file, value) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx', 0o600);
    fs.writeFileSync(descriptor, value);
    fs.closeSync(descriptor); descriptor = undefined;
    fs.renameSync(temporary, file);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    try { fs.unlinkSync(temporary); } catch {}
  }
}

function replyAssetPath(dir, index, mime = 'image/png') {
  const ext = EXTENSIONS[mime];
  if (typeof mime !== 'string' || !Object.hasOwn(EXTENSIONS, mime) || !Number.isInteger(index) || index < 0 || index >= MAX_ASSETS) {
    throw Object.assign(Error('回复图片格式或序号无效'), { code: 'image_invalid' });
  }
  return path.join(dir, `result-${index}.${ext}`);
}

function validateStudioConfig(data) {
  const url = new URL(data.url);
  // Loopback is used by the site's local acceptance environment.
  const local = url.protocol === 'http:' && url.hostname === '127.0.0.1';
  if ((!local && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash
      || url.pathname !== studioRoute || !/^studio_[a-f0-9]{64}$/.test(data.key)) {
    throw Error('无效的生图工作台配置');
  }
  return { url: url.href, key: data.key };
}

function studioConfig(root, inlineConfig) {
  const hasInline = Boolean(inlineConfig?.url || inlineConfig?.key);
  if (hasInline) {
    return validateStudioConfig({ url: inlineConfig.url, key: inlineConfig.key });
  }
  let data;
  try { data = JSON.parse(fs.readFileSync(path.join(root, 'studio-worker.json'), 'utf8')); }
  catch (error) { if (error?.code === 'ENOENT') return; throw error; }
  return validateStudioConfig(data);
}

function parseJob(job) {
  if (!job || !isUuid(job.id) || !isUuid(job.lease) || typeof job.prompt !== 'string'
      || !job.prompt || job.prompt.length > 1200
      || !['auto', '1:1', '4:3', '3:4', '16:9', '9:16'].includes(job.ratio)
      || !['auto', '摄影', '插画', '水彩', '3D 渲染'].includes(job.style)) {
    throw Error('生图任务参数无效');
  }
  return job;
}

function webPrompt(job) {
  const options = [
    job.ratio === 'auto' ? '' : '画面宽高比 ' + job.ratio + '。',
    job.style === 'auto' ? '' : '视觉风格：' + job.style + '。',
  ].filter(Boolean);
  return ['请使用网页的图像生成功能生成一张图片，直接返回生成的图片。', ...options, job.prompt].join('\n');
}

function reasonOf(error) {
  if (error?.code === 'browser_offline') return 'offline';
  if (/登录|sign.in/i.test(error?.message || '')) return 'login';
  return 'failed';
}

class StudioWorker {
  constructor(root, web, logger, { request = fetch, otherWork = () => false, config } = {}) {
    Object.assign(this, { web, logger, request, otherWork });
    this.localWarnings = new Set();
    try {
      this.config = studioConfig(root, config);
      if (!this.config) return;
      const jobs = path.join(root, 'studio-jobs');
      const site = createHash('sha256').update(this.config.url).digest('hex');
      this.root = path.join(jobs, site);
      fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
      if (fs.readdirSync(jobs, { withFileTypes: true }).some(entry => entry.isDirectory() && isUuid(entry.name))) {
        this.logger.warn('studio-jobs 中保留有缺少站点来源的旧版任务，请核对原工作台后处理。');
      }
      this.logger.info('站点生图后台已启用。');
    } catch {
      this.config = undefined;
      this.logger.warn('请检查本机 studio-worker.json 或插件配置中的生图工作台参数。');
    }
  }

  async post(body, image) {
    const isImage = Boolean(image);
    const headers = {
      Authorization: 'Bearer ' + this.config.key,
      'Content-Type': isImage ? 'application/octet-stream' : 'application/json',
    };
    if (isImage) {
      headers['X-Studio-Job'] = body.id;
      headers['X-Studio-Lease'] = body.lease;
    }
    const response = await this.request(this.config.url + (isImage ? '/result' : ''), {
      method: 'POST', redirect: 'error', headers,
      body: image || JSON.stringify(body), signal: AbortSignal.timeout(isImage ? 30000 : 10000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      // A stale lease can no longer report either an image or a failure.
      if (response.status === 409 && (isImage || body.action === 'fail')) return;
      throw Object.assign(Error('工作台请求未成功'), { status: response.status });
    }
    return await response.json();
  }

  async tick() {
    if (!this.config || this.closed || this.polling) return;
    this.polling = true;
    try {
      if (!this.active) await this.recover();
      if (this.closed) return;
      const health = this.web.health();
      const occupied = health.busy || Boolean(this.active) || this.otherWork();
      const response = await this.post({
        action: 'poll', online: health.online, busy: occupied, claim: health.online && !occupied,
      });
      if (response.job && !this.closed && !this.active) {
        const job = parseJob(response.job);
        void this.run(job);
      }
      if (this.failedPoll) {
        this.failedPoll = false;
        this.logger.info('站点生图后台已重新连接。');
      }
    } catch (error) {
      if (!this.failedPoll && !this.closed) {
        this.failedPoll = true;
        const code = Number.isInteger(error?.status) ? '（HTTP ' + error.status + '）' : '';
        this.logger.warn('站点生图后台连接暂不可用' + code + '，将自动重连。');
      }
    } finally {
      this.polling = false;
    }
  }

  async recover() {
    for (const entry of fs.readdirSync(this.root, { withFileTypes: true })) {
      if (this.closed) return;
      if (!entry.isDirectory() || !isUuid(entry.name)) continue;
      const dir = path.join(this.root, entry.name);
      let task;
      try { task = this.readTask(dir, entry.name); }
      catch { this.warnLocal(entry.name); continue; }
      if (task) await this.finish(task, dir);
    }
  }

  warnLocal(id) {
    if (this.localWarnings.has(id)) return;
    this.localWarnings.add(id);
    this.logger.warn('本机生图任务 ' + id + ' 文件暂不可用，已保留并将在后续轮询重试。');
  }

  readTask(dir, id) {
    let task;
    try { task = this.readJson(path.join(dir, 'task.json')); }
    catch (error) { if (!corruptRecord(error)) throw error; }
    if (task?.id === id && isUuid(task.lease)) return task;
    fs.renameSync(dir, dir + '.invalid-' + randomUUID());
    this.localWarnings.delete(id);
    this.logger.warn('已隔离无法识别租约的本机生图任务 ' + id + '，请检查原始文件。');
  }

  readJson(file) {
    try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) { if (error?.code === 'ENOENT') return; throw error; }
  }

  async run(task) {
    const dir = path.join(this.root, task.id);
    const controller = new AbortController();
    this.active = controller;
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
      writeAtomic(path.join(dir, 'task.json'), JSON.stringify({ id: task.id, lease: task.lease }));
      const job = {
        id: task.id, dir, provider: 'chatgpt', mode: 'chat',
        input: [{ type: 'text', text: webPrompt(task) }],
      };
      let reason = 'no_image';
      let lastPhase;
      try {
        await this.web.run(job, {
          timeoutMs: timeout,
          signal: controller.signal,
          onProgress: (message) => {
            const phase = /已提交|生成|收集|读取/.test(message) ? 'generating' : 'connecting';
            if (lastPhase === phase) return;
            lastPhase = phase;
            void this.post({ action: 'progress', id: task.id, lease: task.lease, phase }).catch(() => {});
          },
        });
      } catch (error) {
        reason = this.closed ? 'interrupted' : reasonOf(error);
      }
      writeAtomic(path.join(dir, 'state.json'), JSON.stringify({ reason }));
      if (!this.closed) await this.finish(task, dir);
    } catch {
      if (!this.closed) this.logger.warn('站点生图结果暂未回传，任务记录保留在本机。');
    } finally {
      this.active = undefined;
    }
  }

  readResult(task, dir) {
    const receipt = this.readJson(path.join(dir, 'result.json'));
    if (receipt === undefined) {
      const state = this.readJson(path.join(dir, 'state.json'));
      if (state === undefined) return { reason: 'interrupted' };
      return { reason: failureReasons.has(state?.reason) ? state.reason : 'failed' };
    }
    if (receipt?.id !== task.id || receipt?.provider !== 'chatgpt' || !Array.isArray(receipt.segments)) return { reason: 'failed' };
    const media = receipt.segments.find(isGeneratedImage);
    if (!media) return { reason: 'no_image' };
    const file = replyAssetPath(dir, media.asset, media.mime || 'image/png');
    const stat = fs.lstatSync(file);
    if (!stat.isFile() || !stat.size || stat.size > ASSET_LIMIT) return { reason: 'failed' };
    return { image: fs.readFileSync(file) };
  }

  async finish(task, dir) {
    let result;
    try { result = this.readResult(task, dir); }
    catch (error) {
      // A missing asset or malformed receipt cannot be uploaded. The lease can
      // still report failure. Other read errors leave the task available to retry.
      if (!corruptRecord(error)) { this.warnLocal(task.id); return; }
      result = { reason: 'failed' };
    }
    const base = { id: task.id, lease: task.lease };
    if (result.image) {
      try {
        await this.post(base, result.image);
      } catch (error) {
        if (error?.status !== 415 && error?.status !== 413) throw error;
        await this.post({ ...base, action: 'fail', reason: 'failed' });
      }
    } else {
      await this.post({ ...base, action: 'fail', reason: result.reason });
    }
    try {
      fs.rmSync(dir, { force: true, recursive: true });
      this.localWarnings.delete(task.id);
    } catch { this.warnLocal(task.id); }
  }

  close() {
    this.closed = true;
    this.active?.abort();
  }
}

module.exports = { StudioWorker };
