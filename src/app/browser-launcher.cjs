'use strict';
const { setTimeout: sleep } = require('node:timers/promises');

const failure = (code, message) => Object.assign(Error(message), { code });
const browserLabel = target => target.browserType === 'edge' ? 'Edge' : 'Chrome';

// Start candidates only before submission. Shared waiters own the attempt:
// once all leave, cancellation prevents any later fallback from opening.
class BrowserLauncher {
  constructor({ enabled = false, targets = [{ browserType: 'chrome' }], timeoutMs = 30000,
    health, launch, selectBrowser = () => {} }, { probeMs = 3000, pollMs = 100, cooldownMs = 60000 } = {}) {
    Object.assign(this, { enabled, targets, timeoutMs, health, launch, selectBrowser, probeMs, pollMs, cooldownMs });
    this.totalTimeoutMs = timeoutMs * targets.length + probeMs + pollMs * 2;
    this.controller = new AbortController();
    this.closed = false;
  }
  async waitUntil(predicate, deadline, signal) {
    for (;;) {
      if (signal.aborted) throw signal.reason;
      if (predicate()) return true;
      const left = deadline - Date.now();
      if (left <= 0) return false;
      try { await sleep(Math.min(this.pollMs, left), undefined, { signal }); }
      catch (err) { if (signal.aborted) throw signal.reason; throw err; }
    }
  }
  attempt(budget) {
    if (this.pending && !this.pending.controller.signal.aborted) return this.pending;
    if (this.lastFailure && Date.now() - this.lastFailure.at < this.cooldownMs) throw this.lastFailure.error;
    const operation = { controller: new AbortController(), waiters: new Set(), settled: false };
    const signal = AbortSignal.any([this.controller.signal, operation.controller.signal]);
    const deadline = Date.now() + Math.min(budget, this.timeoutMs * this.targets.length);
    operation.promise = Promise.resolve().then(async () => {
      const errors = [];
      for (const [index, target] of this.targets.entries()) {
        signal.throwIfAborted();
        const browserDeadline = Math.min(deadline, Date.now() + Math.min(this.timeoutMs,
          Math.max(0, (deadline - Date.now()) / (this.targets.length - index))));
        if (browserDeadline <= Date.now()) break;
        // A candidate's late extension poll must not claim another browser's task.
        await this.selectBrowser(target.browserType);
        signal.throwIfAborted();
        const seen = this.health().lastSeen || 0;
        operation.progress = (index ? '首选浏览器不可用，正在尝试 ' : '正在启动 ')
          + browserLabel(target) + '，等待浏览器扩展连接';
        for (const waiter of operation.waiters) { try { waiter.onProgress(operation.progress); } catch {} }
        signal.throwIfAborted();
        try {
          await this.launch(target);
          signal.throwIfAborted();
          const connected = await this.waitUntil(() => {
            const health = this.health();
            return health.online && health.lastSeen > seen;
          }, browserDeadline, signal);
          if (!connected) throw failure('browser_connect_timeout',
            '扩展未连接，请检查用户配置、扩展启用状态，并重新导出加载当前扩展');
          this.lastFailure = undefined;
          return;
        } catch (error) {
          signal.throwIfAborted();
          errors.push({ target, error });
        }
      }
      throw failure(errors.length && errors.every(item => item.error.code === 'browser_launch') ? 'browser_launch' : 'browser_connect_timeout',
        '浏览器均不可用：' + (errors.map(({ target, error }) => browserLabel(target) + '：' + error.message).join('；') || '等待期限已到'));
    }).catch(error => {
      if (!signal.aborted) this.lastFailure = { at: Date.now(), error };
      throw error;
    }).finally(() => {
      operation.settled = true;
      if (this.pending === operation) this.pending = undefined;
    });
    this.pending = operation;
    return operation;
  }
  async ensureConnected({ signal, timeoutMs = this.totalTimeoutMs, fresh = true, onProgress = () => {} } = {}) {
    if (!this.enabled) return;
    if (signal?.aborted) throw signal.reason;
    if (this.closed) throw this.controller.signal.reason;
    const budget = Math.min(timeoutMs, this.totalTimeoutMs);
    if (!(budget > 0)) throw failure('browser_connect_timeout', '等待浏览器连接的任务期限已到');
    const deadline = Date.now() + budget;
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(failure('browser_connect_timeout',
      '等待浏览器扩展连接超时，请检查首选和后备浏览器的扩展及用户配置后重新发送')), budget);
    const combined = AbortSignal.any([this.controller.signal, timeout.signal, ...(signal ? [signal] : [])]);
    let abort, release;
    try {
      if (!this.pending || this.pending.controller.signal.aborted) {
        const { online, lastSeen = 0 } = this.health();
        if (online && !fresh) { this.lastFailure = undefined; return; }
        const connected = await this.waitUntil(() => {
          const health = this.health();
          return health.online && health.lastSeen > lastSeen;
        }, Date.now() + Math.min(this.probeMs, budget / 4), combined);
        if (connected) { this.lastFailure = undefined; return; }
      }
      combined.throwIfAborted();
      if (this.pending?.progress && !this.pending.controller.signal.aborted) onProgress(this.pending.progress);
      combined.throwIfAborted();
      const operation = this.attempt(deadline - Date.now());
      const waiter = { onProgress };
      operation.waiters.add(waiter);
      release = () => {
        if (operation.waiters.delete(waiter) && !operation.waiters.size && !operation.settled)
          operation.controller.abort(failure('cancelled', '已停止等待浏览器连接，不再尝试后备浏览器'));
      };
      const cancelled = new Promise((_, reject) => {
        abort = () => { release(); reject(combined.reason); };
        combined.addEventListener('abort', abort, { once: true });
        if (combined.aborted) abort();
      });
      await Promise.race([operation.promise, cancelled]);
    } finally {
      clearTimeout(timer);
      if (abort) combined.removeEventListener('abort', abort);
      if (release) release();
    }
  }
  close() {
    this.closed = true;
    this.controller.abort(failure('interrupted', '插件已停用，已停止等待浏览器连接'));
  }
}

module.exports = { BrowserLauncher };
