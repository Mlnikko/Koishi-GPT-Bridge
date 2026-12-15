'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { timingSafeEqual } = require('node:crypto');
const { imagesOf } = require('../../core/message.cjs');
const { bridgeToken } = require('../../lib/bridge-token.cjs');
const { safeReason } = require('../../lib/feedback.cjs');
const { validateSegments } = require('../../lib/reply.cjs');
const {
  PROTOCOL_VERSION,
  JSON_BODY_LIMIT,
  DEFAULT_TIMEOUT_MS,
  siteOf,
  protocolError,
  matchesProvider,
  phaseMessage,
  emptyCapabilities,
  parseCapabilities,
  supportsProvider,
  assertExtensionCapabilities,
  assertRunnableJob,
  buildRequestPayload,
  webFailure,
} = require('./web-protocol.cjs');
const {
  ASSET_LIMIT,
  saveProbe,
  saveFailureArtifact,
  clearFailureArtifact,
  commitResultArtifact,
  assertValidAssetIndex,
  storeUploadedAsset,
  collectWebImages,
} = require('./web-artifacts.cjs');

function bindThread(pending, id) {
  const site = siteOf(pending.job);
  if (!site.validThread(id) || (pending.threadId && id !== pending.threadId)) {
    throw protocolError('thread_mismatch', site.label + ' 会话不匹配，已停止');
  }
  if (pending.threadId) return;
  try { pending.onThread(id); }
  catch { throw protocolError('state_write_failed', '网页会话绑定保存失败，请检查本机状态目录后重试'); }
  pending.threadId = id;
}

async function readBody(req, limit) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw protocolError('too_large', '请求体过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

class WebBridge {
  constructor({ root, port = 5141, timeoutMs = DEFAULT_TIMEOUT_MS, pluginVersion = 'development' }) {
    this.pluginVersion = pluginVersion;
    this.startedAt = Date.now();
    this.requestedPort = port;
    this.root = root;
    this.timeoutMs = timeoutMs;
    this.pendingByProvider = new Map();
    this.runningProviders = new Set();
    this.waiting = new Set();
    this.lastSeen = 0;
    this.lastResults = new Map();
    this.closed = false;
    this.capabilities = emptyCapabilities();
    fs.mkdirSync(root, { recursive: true, mode: 0o700 });
    this.token = bridgeToken(root);
    this.tokenBuffer = Buffer.from(this.token);
    this.server = http.createServer((req, res) => this.handle(req, res));
    this.ready = new Promise((resolve, reject) => {
      this.rejectReady = reject;
      this.server.once('error', reject);
      this.server.listen(port, '127.0.0.1', () => {
        if (this.closed) return this.server.close();
        this.port = this.server.address().port;
        // The listening port is recorded next to the token: with `port: 0` the OS
        // picks it, and even a fixed port is worth confirming from the outside.
        try { fs.writeFileSync(path.join(root, 'web-bridge-port'), String(this.port), { mode: 0o600 }); } catch {}
        resolve();
      });
    });
    this.ready.catch(() => {});
  }

  health() {
    return {
      version: PROTOCOL_VERSION,
      pluginVersion: this.pluginVersion,
      online: !this.closed && this.lastSeen > 0 && Date.now() - this.lastSeen <= 90000,
      lastSeen: this.lastSeen,
      busy: this.pendingByProvider.size > 0,
      uptimeMs: Date.now() - this.startedAt,
    };
  }

  connectionInfo() {
    return {
      port: this.port,
      token: this.token,
      closed: this.closed,
      ready: this.ready,
    };
  }

  selectBrowser(type) {
    if (!['chrome', 'edge'].includes(type)) throw protocolError('browser_launch', '无效的启动浏览器');
    if (this.pendingByProvider.size) throw protocolError('bridge_busy', '网页任务执行中，不能切换连接浏览器');
    if (this.browserTarget !== type) { this.browserTarget = type; this.lastSeen = 0; }
  }

  supportsProvider(id) {
    return supportsProvider(this.capabilities, id);
  }

  get pending() {
    return this.pendingByProvider.values().next().value || null;
  }

  requestInfo() {
    return buildRequestPayload(this.pending);
  }

  requestFor(id, provider) {
    const exact = this.pendingByProvider.get(provider);
    if (exact?.requestId === id) return exact;
    // Legacy input downloads omit the provider. Only resolve an unambiguous ID.
    const matches = [...this.pendingByProvider.values()].filter(pending => pending.requestId === id);
    return matches.length === 1 ? matches[0] : undefined;
  }

  isPending(request) {
    return this.pendingByProvider.get(request.provider) === request;
  }

  acknowledged(requestId, provider) {
    return this.lastResults.has(provider) && this.lastResults.get(provider) === requestId;
  }

  async handle(req, res) {
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    };
    const token = Buffer.from(String(req.headers['x-bridge-token'] || ''));
    if (token.length !== this.tokenBuffer.length || !timingSafeEqual(token, this.tokenBuffer)) {
      return send(401, { error: 'unauthorized' });
    }
    let requestPending;
    try {
      if (req.method === 'GET' && req.url === '/health') return send(200, this.health());
      // Automatic fallback can leave both browser processes alive. Only the
      // selected browser receives tasks or writes progress/assets/results.
      if (this.browserTarget && req.headers['x-bridge-browser'] !== this.browserTarget) {
        if (req.method === 'GET' && req.url === '/state') {
          return send(200, {
            version: PROTOCOL_VERSION,
            job: null,
            paused: true,
            status: req.headers['x-bridge-browser']
              ? '当前由另一个浏览器连接，后备扩展待命'
              : '浏览器自动切换需要新版扩展，请重新导出并加载当前扩展',
          });
        }
        return send(409, { error: 'browser is not selected' });
      }
      if (req.method === 'GET' && req.url === '/state') {
        this.lastSeen = Date.now();
        this.capabilities = parseCapabilities(req.headers['x-bridge-capabilities']);
        const jobs = this.capabilities.parallelProviders ? [...this.pendingByProvider.values()] : [this.pending].filter(Boolean);
        // Check each job against this poll. After an offer the original worker
        // might already have submitted, even if /progress hasn't arrived yet.
        // A stale extension may neither claim that task nor abort its recovery.
        const available = jobs.filter(pending => {
          try { assertExtensionCapabilities(this.capabilities, pending.job); }
          catch (err) {
            if (!pending.offered && !pending.submitted && !pending.assets.size) pending.finish(err);
            return false;
          }
          pending.offered = true;
          return true;
        });
        if (this.capabilities.parallelProviders) {
          this.drain();
          return send(200, { jobs: available.map(buildRequestPayload), version: PROTOCOL_VERSION });
        }
        return send(200, { job: buildRequestPayload(available[0]), version: PROTOCOL_VERSION });
      }
      const url = new URL(req.url, 'http://127.0.0.1');
      if (req.method === 'GET' && url.pathname === '/input') {
        const provider = url.searchParams.get('provider');
        const p = this.requestFor(url.searchParams.get('id'), provider);
        if (!p) return send(409, { error: 'job is no longer active' });
        if (provider !== null && provider !== p.provider) return send(409, { error: 'provider mismatch' });
        const image = imagesOf(p.job.input)[Number(url.searchParams.get('i') || 0)];
        if (!image) return send(404, { error: 'no such input image' });
        let bytes;
        try { bytes = await fs.promises.readFile(path.join(p.job.dir, path.basename(image.file))); }
        catch { return send(404, { error: 'input image missing' }); }
        res.writeHead(200, {
          'Content-Type': image.mime || 'application/octet-stream',
          'Content-Length': bytes.length,
          'Cache-Control': 'no-store',
        });
        return res.end(bytes);
      }
      if (req.method !== 'POST') return send(404, { error: 'not found' });
      if (url.pathname === '/result-asset') {
        const p = this.requestFor(url.searchParams.get('id'), req.headers['x-bridge-provider']);
        if (!p) return send(409, { error: 'job is no longer active' });
        if (!matchesProvider(p.job, req.headers['x-bridge-provider'])) return send(409, { error: 'provider mismatch' });
        requestPending = p;
        const rawIndex = url.searchParams.get('i');
        // Validate index before reading large binary bodies.
        assertValidAssetIndex(p, rawIndex);
        const bytes = await readBody(req, ASSET_LIMIT);
        if (!this.isPending(p) || p.cancelled || p.collectingWebImages) return send(409, { error: 'asset uploads closed' });
        const index = await storeUploadedAsset(p, rawIndex, bytes);
        return send(200, { ok: true, index });
      }
      const raw = await readBody(req, JSON_BODY_LIMIT);
      const body = JSON.parse(raw.toString('utf8') || '{}');
      const p = this.requestFor(body.id, body.provider);
      if (url.pathname === '/result' && (!p || p.provider !== body.provider)
        && this.acknowledged(body.id, body.provider)) return send(200, { ok: true });
      if (!p) return send(409, { error: 'job is no longer active' });
      if (!matchesProvider(p.job, body.provider)) return send(409, { error: 'provider mismatch' });
      requestPending = p;
      if (url.pathname === '/progress') {
        // A previous provider's upload can outlive the whole /state snapshot.
        // This read must not bind a thread, write evidence or advance progress.
        if (body.phase === 'before-send') return send(200, {
          ok: true, cancelled: !!p.cancelled, deadlineAt: p.deadlineAt,
          submitted: !!(p.submitted || p.assets.size || p.collectingWebImages),
        });
        if (body.phase === 'submitted' || body.phase === 'reading') p.submitted = true;
        if (body.threadId) bindThread(p, body.threadId);
        if (body.phase === 'submitted' && body.evidence && !p.submissionSaved) {
          saveProbe(p.job.dir, 'submission.json', body.evidence); p.submissionSaved = true;
        }
        saveProbe(p.job.dir, 'timing.json', body.timing);
        const phase = phaseMessage(body.phase, p.job);
        if (phase) p.onProgress(phase);
        return send(200, { ok: true, cancelled: !!p.cancelled });
      }
      if (url.pathname === '/failure') {
        saveProbe(p.job.dir, 'dom-probe.json', body.probe);
        const failure = p.cancelled || webFailure(String(body.message || '网页未返回明确原因'), siteOf(p.job).id);
        if (failure.code === 'thread_gone') {
          failure.beforeSubmission = body.beforeSubmission === true && !p.submitted && !p.assets.size;
        }
        p.finish(failure);
        return send(200, { ok: true });
      }
      if (url.pathname === '/result') {
        if (p.cancelled) { p.finish(p.cancelled); return send(409, { error: 'cancelled' }); }
        if (p.collectingWebImages) {
          await p.collectingWebImages;
          return p.resultCommitted ? send(200, { ok: true }) : send(409, { error: 'result not committed' });
        }
        bindThread(p, body.threadId);
        saveProbe(p.job.dir, 'result-probe.json', body.probe);
        const segments = validateSegments(body.segments, { uploaded: p.assets.size, assets: p.assets });
        if (siteOf(p.job).capabilities.collectWebImages === true && body.segments.some(part => part.webImageUrl)) {
          p.collectingWebImages = collectWebImages(p, body.segments, segments, () => this.isPending(p) && !p.cancelled);
          await p.collectingWebImages;
          if (!this.isPending(p) || p.cancelled) {
            if (p.cancelled) p.finish(p.cancelled);
            return send(409, { error: 'job is no longer active' });
          }
        }
        commitResultArtifact(p.job.dir, {
          id: p.job.id, provider: siteOf(p.job).id, threadId: body.threadId, segments,
        });
        this.lastResults.set(p.provider, p.requestId);
        p.resultCommitted = true;
        p.finish(null, segments);
        return send(200, { ok: true });
      }
      return send(404, { error: 'not found' });
    } catch (err) {
      // 带错误码的请求都是本连接器自己的协议错误（线程不匹配、回复不合法、图片超限），
      // 让任务立刻失败，用户才能马上看到原因，而不是空等到超时。
      // JSON 解析失败这类没有错误码的畸形请求不会波及正在跑的任务。
      if (requestPending && this.isPending(requestPending) && err.code) requestPending.finish(err);
      send(err.code === 'too_large' ? 413 : 400, { error: safeReason(err.message) });
    }
  }

  async run(job, options = {}) {
    const provider = siteOf(job).id, { signal } = options;
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(protocolError('interrupted', '网页连接器已关闭'));
      if (signal?.aborted) return reject(protocolError('cancelled', '任务已取消，未提交网页'));
      const timeoutMs = options.timeoutMs ?? this.timeoutMs;
      const deadline = Date.now() + timeoutMs;
      const expired = () => protocolError('reply_expired', '网页任务等待超时，本次未提交');
      const remaining = options.remaining || (() => {
        const left = deadline - Date.now();
        if (left <= 0) throw expired();
        return left;
      });
      const entry = {
        job, options: { ...options, remaining }, provider, resolve, reject,
        detach() {
          clearTimeout(timer);
          signal?.removeEventListener('abort', cancel);
        },
      };
      const withdraw = error => {
        if (!this.waiting.delete(entry)) return;
        entry.detach();
        reject(error);
      };
      const cancel = () => withdraw(protocolError('cancelled', '任务已取消，未提交网页'));
      const timer = setTimeout(() => withdraw(expired()), remaining());
      signal?.addEventListener('abort', cancel, { once: true });
      this.waiting.add(entry);
      this.drain();
    });
  }

  drain() {
    if (this.closed) return;
    for (const entry of this.waiting) {
      if (!this.capabilities.parallelProviders && this.runningProviders.size) break;
      if (this.runningProviders.has(entry.provider)) continue;
      this.waiting.delete(entry);
      entry.detach();
      this.runningProviders.add(entry.provider);
      const release = () => {
        this.runningProviders.delete(entry.provider);
        this.drain();
      };
      void this.runActive(entry.job, entry.options).then(
        result => { release(); entry.resolve(result); },
        err => { release(); entry.reject(err); },
      );
    }
  }

  async runActive(job, { threadId, requestId = job.id, onThread = () => {}, onProgress = () => {}, signal, timeoutMs = this.timeoutMs, remaining } = {}) {
    const site = siteOf(job);
    try { await this.ready; }
    catch (err) {
      if (err.code === 'interrupted') throw err;
      throw protocolError('bridge_unavailable', site.label + ` 网页连接器无法监听本机端口，请检查 ${this.requestedPort || '所配置的'} 端口`);
    }
    if (this.closed) throw protocolError('interrupted', '网页连接器已关闭，任务未提交');
    if (this.pendingByProvider.has(site.id)) throw protocolError('bridge_busy', site.label + ' 网页连接器正在处理其他任务');
    if (signal?.aborted) throw protocolError('cancelled', '任务已取消');
    // Platform jobs share the runner's original budget across browser startup,
    // the FIFO and thread recovery. Direct web.run() callers supply their own timeout.
    const deadlineAt = Date.now() + (remaining ? remaining() : timeoutMs);
    assertRunnableJob(job, threadId);
    if (!this.health().online) {
      throw protocolError('browser_offline', site.label + ' 网页连接器未在线。请打开安装扩展的 Chrome 或 Edge 并启用扩展，等待连接后重试');
    }
    assertExtensionCapabilities(this.capabilities, job);
    if (threadId) bindThread({ onThread, job }, threadId);
    if (this.closed) throw protocolError('interrupted', '网页连接器已关闭，任务未提交');
    if (signal?.aborted) throw protocolError('cancelled', '任务已取消');
    // Binding can synchronously persist state before we publish the request.
    if (threadId && remaining) remaining();
    const report = onProgress;
    onProgress = phase => { try { report(phase); } catch {} };
    return new Promise((resolve, reject) => {
      let done = false, timer, grace;
      const cancel = reason => {
        if (done || p.cancelled) return;
        p.cancelled = reason;
        grace = setTimeout(() => p.finish(reason), 15000);
        onProgress('正在请求网页停止生成');
      };
      const abort = () => cancel(protocolError('cancelled', '任务已取消；网页生成是否停止取决于浏览器连接状态'));
      const p = {
        job, provider: site.id, requestId, threadId, onThread, onProgress, deadlineAt, assets: new Map(),
        finish: (err, segments) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          clearTimeout(grace);
          signal?.removeEventListener('abort', abort);
          if (this.isPending(p)) this.pendingByProvider.delete(p.provider);
          if (err) {
            saveFailureArtifact(job.dir, err);
            reject(err);
          } else {
            clearFailureArtifact(job.dir);
            resolve(segments);
          }
        },
      };
      this.pendingByProvider.set(p.provider, p);
      signal?.addEventListener('abort', abort, { once: true });
      timer = setTimeout(() => cancel(protocolError('execution_stopped', site.label + ' 网页处理超时，请稍后重试')), Math.max(0, deadlineAt - Date.now()));
      if (signal?.aborted) abort();
      else onProgress('等待 ' + site.label + ' 网页接收任务');
    });
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    // A request admitted by drain() can still be waiting for listen().
    if (!this.port) this.rejectReady(protocolError('interrupted', '网页连接器已关闭，任务未提交'));
    for (const entry of this.waiting) {
      entry.detach();
      entry.reject(protocolError('interrupted', '网页连接器已关闭'));
    }
    this.waiting.clear();
    for (const pending of this.pendingByProvider.values())
      pending.finish(protocolError('interrupted', '网页连接器已关闭，任务未自动重试'));
    this.server.closeIdleConnections?.();
    this.server.closeAllConnections?.();
    this.server.close();
  }
}

module.exports = { WebBridge, webFailure, PROTOCOL_VERSION };
