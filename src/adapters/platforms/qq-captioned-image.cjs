'use strict';
const { randomUUID } = require('node:crypto');
const { textMessage } = require('../../lib/feedback.cjs');

const uncertain = () => Object.assign(Error('QQ 图文消息送达状态不确定'), { code: 'delivery_uncertain' });
const pendingAudit = data => data?.audit_id || data?.data?.message_audit?.audit_id || Number(data?.code) === 304023;
function rejectedMessage(response) {
  const { status, data } = response || {};
  if (pendingAudit(data)) return false;
  if (status >= 400) return status < 500 && status !== 408;
  return Number.isInteger(Number(data?.code)) && Number(data.code) > 0;
}

async function uploadMedia(session, fileName, bytes) {
  const bot = session.bot;
  const threshold = Math.min(bot.config?.uploadThreshold ?? 3000000, 5000000);
  let file;
  if (bytes.length > threshold) {
    const encoder = new bot.constructor.MessageEncoder(bot, session.channelId, undefined, { session });
    encoder.session = session;
    file = await encoder.chunkedUpload(1, fileName, bytes, false);
  } else {
    const upload = { file_type: 1, file_name: fileName, file_data: bytes.toString('base64'), srv_send_msg: false };
    file = session.isDirect ? await bot.internal.sendFilePrivate(session.userId, upload)
      : await bot.internal.sendFileGuild(session.channelId, upload);
  }
  if (!file?.file_info) throw Error('QQ 未返回图片上传凭据');
  return { file_info: file.file_info };
}

async function sendImageReplyPart(platform, session, part, eventId, timeoutMs) {
  const { bot, channelId } = session;
  const api = bot?.internal;
  const method = session.isDirect ? 'sendPrivateMessage' : 'sendMessage';
  if (!channelId || !(eventId || session.messageId) || typeof api?.[method] !== 'function') {
    throw Error('缺少 QQ 图文回复上下文');
  }
  platform.assertFresh(session);
  const controller = new AbortController();
  let submitting = false, timer;

  async function submit(body) {
    // A silent upload can finish after the caller has already reported its timeout.
    controller.signal.throwIfAborted();
    platform.assertFresh(session);
    session.seq ||= 0;
    Object.assign(body, eventId ? { event_id: eventId } : { msg_id: session.messageId }, { msg_seq: ++session.seq });
    submitting = true;
    let result;
    try { result = await api[method](channelId, body); }
    catch (err) {
      if (rejectedMessage(err.response)) throw err;
      throw uncertain();
    }
    if (result?.code && !pendingAudit(result)) throw Error('QQ 拒绝图文回复（' + result.code + '）');
    if (!result?.id || pendingAudit(result)) throw uncertain();
    return result.id;
  }

  async function send() {
    if (part.type === 'image-reply-media') {
      const extension = part.mime === 'image/jpeg' ? 'jpg' : part.mime.slice('image/'.length);
      const fileName = 'bridge-image-' + randomUUID() + '.' + extension;
      const media = await uploadMedia(session, fileName, part.bytes);
      return submit({ msg_type: 7, media, content: '' });
    }
    const plain = { msg_type: 0, content: part.text };
    const member = session.userId;
    if (session.isDirect !== false || typeof member !== 'string' || !/^[a-z0-9_-]+$/i.test(member)) return submit(plain);
    const caption = textMessage(part.text).replace(/[\\`*_~[\]!]/g, '\\$&');
    try {
      return await submit({ msg_type: 2, markdown: { content: `<qqbot-at-user id="${member}" /> ${caption}` } });
    } catch (err) {
      // An accepted or still-auditing mention must not produce a second caption.
      if (err.code === 'delivery_uncertain') throw err;
      return submit(plain);
    }
  }

  try {
    return await Promise.race([send(), new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = submitting ? uncertain() : Error('QQ 图片上传超时');
        controller.abort(error);
        reject(error);
      }, timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}

module.exports = { sendImageReplyPart, pendingAudit, rejectedMessage };
