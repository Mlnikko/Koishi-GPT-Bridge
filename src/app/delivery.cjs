'use strict';
const { toMessages } = require('../lib/reply.cjs');
const { textMessage, safeReason } = require('../lib/feedback.cjs');

// Shared reply ordering and durable cursors. Platform policy owns wire formats,
// confirmation deadlines and the lifetime of a reply session.
class Delivery {
  constructor({ platforms, save, status, maxChars, maxTotal, sendTimeoutMs, mediaSendTimeoutMs }) {
    Object.assign(this, { platforms, save, status, maxChars, maxTotal, sendTimeoutMs, mediaSendTimeoutMs });
    this.locks = new Set(); this.tails = new Map(); this.closed = false;
  }
  async send(session, content, timeoutMs = this.sendTimeoutMs) {
    if (this.closed) throw Error('桥接服务正在关闭，未继续发送');
    return this.platforms.forSession(session).send(session, content, timeoutMs);
  }

  async deliver(job, session, { beforeSend, beforePart, onPart } = {}) {
    if (this.locks.has(job.id)) return '正在发送，请稍候';
    if (job.status !== 'ready') return this.status(job);
    const platform = this.platforms.forSession(session);
    this.locks.add(job.id);
    const channel = job.conversation, previous = this.tails.get(channel) || Promise.resolve();
    let release; const tail = new Promise(resolve => { release = resolve; });
    this.tails.set(channel, tail);
    try {
      // Waiting for this channel is already an active delivery: protect its
      // media from retention cleanup before yielding to the previous reply.
      const messages = job.deliveryPlan || toMessages(job.output || [], { maxChars: this.maxChars, maxTotal: this.maxTotal }).messages;
      if (!messages.length) throw Error('回复内容为空');
      if (job.delivery === 'sent') job.deliveryCursor = 0;
      job.deliveryPlan = messages; job.delivery = 'sending'; this.save(job);
      await previous;
      if (beforeSend) await beforeSend;
      for (let index = job.deliveryCursor || 0; index < messages.length; index++) {
        if (this.closed) throw Error('桥接服务正在关闭，未继续发送');
        if (beforePart) beforePart(job);
        platform.assertFresh(session);
        const item = messages[index];
        await this.send(session, await platform.render(item, job, session),
          item.type === 'image' ? this.mediaSendTimeoutMs : this.sendTimeoutMs);
        job.deliveryCursor = index + 1; this.save(job);
        if (onPart) await onPart(job, item, index);
      }
      job.delivery = 'sent'; job.deliveredAt = Date.now(); delete job.deliveryError; this.save(job);
    } catch (err) {
      job.delivery = 'failed'; job.deliveryError = safeReason(err.message).slice(0, 300); this.save(job);
      return `任务 ${job.id} 的回复已取回，但 ${platform.label} 发送失败：${textMessage(job.deliveryError)}\n已确认 ${job.deliveryCursor || 0} 段；可发送「/task retry ${job.id}」继续，未确认的一段可能重复。`;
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

module.exports = { Delivery };
