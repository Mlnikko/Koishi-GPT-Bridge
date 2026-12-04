'use strict';
const { toMessages, markDeliveredIfComplete } = require('../lib/reply.cjs');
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

  async deliver(job, session, { beforeSend, beforePart, onPart, imageCaption } = {}) {
    if (this.locks.has(job.id)) return imageCaption ? undefined : '正在发送，请稍候';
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
      let messages = job.deliveryPlan || toMessages(job.output || [], { maxChars: this.maxChars, maxTotal: this.maxTotal,
        maxInlineMessages: platform.maxPassiveReplies }).messages;
      if (!messages.length) throw Error('回复内容为空');
      if (imageCaption && !messages[0].imageReply) {
        if (messages.length !== 1 || messages[0].type !== 'image') throw Error('图片不可用');
        const { asset, mime } = messages[0];
        messages = [
          { type: 'image', asset, ...(mime ? { mime } : {}), imageReply: true },
          { type: 'text', text: imageCaption, imageReply: true },
        ];
        // Old jobs acknowledged one Markdown message. Explicit replay sends both native parts.
        job.deliveryCursor = 0;
      }
      const [image, description] = messages;
      if (imageCaption && description?.imageReply && description.text !== imageCaption) {
        messages = [image, { ...description, text: imageCaption }];
      }
      // A legacy cursor can cover an entire plan rebuilt with today's limits.
      // Explicit replay must still send the reply in that case.
      if (job.delivery === 'sent' || job.deliveryCursor >= messages.length) job.deliveryCursor = 0;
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
      job.delivery = 'failed'; job.deliveryError = safeReason(err.message).slice(0, 300);
      if (imageCaption && err.code === 'delivery_uncertain') job.deliveryErrorCode = err.code;
      else delete job.deliveryErrorCode;
      this.save(job);
      // A final QQ request with a lost acknowledgement may still have reached the chat.
      if (imageCaption && err.code === 'delivery_uncertain') return;
      if (imageCaption && job.deliveryCursor) return textMessage(`图片已送达，说明发送失败：${job.deliveryError}\n可发送 /task retry ${job.id} 补发说明。`);
      if (imageCaption) return textMessage(`${imageCaption}\n图片发送失败：${job.deliveryError}\n可发送 /task retry ${job.id} 取回图片。`);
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
