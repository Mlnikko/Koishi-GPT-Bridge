'use strict';
const { toMessages, markDeliveredIfComplete } = require('../lib/reply.cjs');
const { textMessage, safeReason } = require('../lib/feedback.cjs');
const defaultRetryCommand = id => `/task retry ${id}`;

// Shared reply ordering and durable cursors. Platform policy owns wire formats,
// confirmation deadlines and the lifetime of a reply session; optional delivery
// policies customize message planning and failure feedback for specialized jobs.
class Delivery {
  constructor({ platforms, save, status, maxChars, maxTotal, sendTimeoutMs, mediaSendTimeoutMs, retryCommand = defaultRetryCommand }) {
    Object.assign(this, { platforms, save, status, maxChars, maxTotal, sendTimeoutMs, mediaSendTimeoutMs, retryCommand });
    this.locks = new Set(); this.tails = new Map(); this.closed = false;
    this.replySlots = new WeakMap();
  }
  remaining(session, platform) {
    return this.replySlots.get(session) ?? platform.maxPassiveReplies ?? Infinity;
  }
  async send(session, content, timeoutMs = this.sendTimeoutMs) {
    if (this.closed) throw Error('桥接服务正在关闭，未继续发送');
    const platform = this.platforms.forSession(session);
    // Count acceptance and progress too. A timed-out request may still arrive.
    const remaining = this.remaining(session, platform);
    if (remaining <= 0) throw Error('本次回复条数已达上限');
    if (Number.isFinite(remaining)) this.replySlots.set(session, remaining - 1);
    return platform.send(session, content, timeoutMs);
  }

  async deliver(job, session, { beforeSend, beforePart, onPart, policy } = {}) {
    if (this.locks.has(job.id)) return policy?.onBusy ? policy.onBusy(job) : '正在发送，请稍候';
    if (job.status !== 'ready') return this.status(job);
    const platform = this.platforms.forSession(session);
    this.locks.add(job.id);
    const channel = job.conversation, previous = this.tails.get(channel) || Promise.resolve();
    let release; const tail = new Promise(resolve => { release = resolve; });
    this.tails.set(channel, tail);
    let allConfirmed = false;
    try {
      // Waiting for this channel is already an active delivery: protect its
      // media from retention cleanup before yielding to the previous reply.
      let messages = job.deliveryPlan || toMessages(job.output || [], {
        maxChars: this.maxChars, maxTotal: this.maxTotal,
        maxInlineMessages: this.remaining(session, platform),
      }).messages;
      if (!messages.length) throw Error('回复内容为空');
      if (policy?.plan) messages = policy.plan(job, messages);
      if (job.delivery === 'sent' || job.deliveryCursor >= messages.length) job.deliveryCursor = 0;
      job.deliveryPlan = messages; job.delivery = 'sending'; this.save(job);
      await previous;
      if (beforeSend) await beforeSend;
      for (let index = job.deliveryCursor || 0; index < messages.length; index++) {
        if (this.closed) throw Error('桥接服务正在关闭，未继续发送');
        platform.assertFresh(session);
        // Keep the complete plan across retries. The continuation notice uses
        // a reply slot but never counts as a confirmed part of that plan.
        if (this.remaining(session, platform) === 1 && index + 1 < messages.length) {
          const reason = `还有 ${messages.length - index} 段未发送`;
          await this.send(session, textMessage(`${reason}，请发送「${this.retryCommand(job.id)}」继续。`));
          job.delivery = 'failed'; job.deliveryErrorCode = 'reply_limit'; job.deliveryError = reason;
          this.save(job);
          return;
        }
        if (beforePart) beforePart(job);
        const item = messages[index];
        await this.send(session, await platform.render(item, job, session),
          item.type === 'image' ? this.mediaSendTimeoutMs : this.sendTimeoutMs);
        job.deliveryCursor = index + 1;
        allConfirmed = markDeliveredIfComplete(job);
        try { this.save(job); }
        finally { if (onPart) await onPart(job, item, index); }
      }
    } catch (err) {
      // The final acknowledgement precedes the atomic cursor/status write.
      if (allConfirmed) {
        try { this.save(job); }
        catch (writeError) { job.persistenceError = safeReason(writeError.message).slice(0, 300); }
        return;
      }
      job.delivery = 'failed';
      job.deliveryError = safeReason(err.message).slice(0, 300);
      if (policy?.onFailure) {
        const custom = policy.onFailure(job, err, platform);
        this.save(job);
        return this.remaining(session, platform) > 0 ? custom : undefined;
      }
      delete job.deliveryErrorCode;
      this.save(job);
      if (this.remaining(session, platform) <= 0) return;
      return `任务 ${job.id} 的回复已取回，但 ${platform.label} 发送失败：${textMessage(job.deliveryError)}\n已确认 ${job.deliveryCursor || 0} 段；可发送「${this.retryCommand(job.id)}」继续，未确认的一段可能重复。`;
    } finally {
      // An early persistence failure must not let the next reply overtake the
      // preceding channel delivery when this task's tail is released.
      await previous;
      this.locks.delete(job.id); release();
      if (this.tails.get(channel) === tail) this.tails.delete(channel);
    }
  }
  close() { this.closed = true; }
}

module.exports = { Delivery, defaultRetryCommand };
