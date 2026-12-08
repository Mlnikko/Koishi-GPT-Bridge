'use strict';
const fs = require('node:fs');
const { h } = require('koishi');
const { replyAssetPath } = require('../../lib/reply-assets.cjs');
const { safeReason, textMessage } = require('../../lib/feedback.cjs');
const { sessionSegments } = require('../koishi/message.cjs');
const { getHelpBanner, forgetHelpBanner } = require('./qq-help-banner.cjs');
const { sendImageReplyPart, pendingAudit, rejectedMessage } = require('./qq-captioned-image.cjs');

function groupMessageInfo(session) {
  const raw = session.event?._data?.d || session.qq?.d;
  const selfId = session.selfId || session.bot?.selfId;
  const elements = session.elements || [];
  return {
    mentioned: !!session.stripped?.appel || elements.some(e => e.type === 'at' && selfId && e.attrs?.id === selfId)
      || raw?.mentions?.some(user => user.is_you === true) === true,
    isBot: session.event?.user?.isBot === true || raw?.author?.bot === true || (!!selfId && session.userId === selfId),
    isAdmin: session.event?.member?.roles?.some(role => ['admin', 'owner'].includes(role.id)) === true,
  };
}

function isBareGroupMention(session) {
  if (session.platform !== 'qq' || session.isDirect || session.stripped?.content?.trim()
    || session.quote || session.event?.message?.quote) return false;
  const raw = session.event?._data?.d || session.qq?.d;
  // QQ can omit unsupported media from the decoded elements. Mentions can arrive as text or mixed messages.
  if (raw?.attachments?.length || raw?.msg_elements?.length || raw?.ark_data
    || (raw?.message_type != null && ![0, 1].includes(raw.message_type)) || raw?.content?.includes('<faceType=')) return false;
  const selfId = session.selfId || session.bot?.selfId;
  const content = (session.elements || []).filter(e => e?.type !== 'text' || String(e.attrs?.content ?? e.attrs?.text ?? '').trim());
  return !!selfId && content.length > 0 && content.every(e => e?.type === 'at' && e.attrs?.id === selfId)
    && !groupMessageInfo(session).isBot;
}

function createQQPlatform(config, logger) {
  const users = new Set(config.allowedUsers);
  const interactionEvents = new WeakMap();
  return {
    id: 'qq', label: 'QQ', maxPassiveReplies: 5, read: sessionSegments, groupMessageInfo, isBareGroupMention,
    accepts: session => session.platform === 'qq' && (session.isDirect
      ? users.has('*') || users.has(session.userId)
      : config.groupChat === true && !!session.stripped?.appel),
    // Keep legacy owner keys; adding another platform must namespace its owners.
    owner: session => session.userId,
    generationDeadline: session => session ? session.timestamp + 270000 : Infinity,
    expiredMessage: mode => '消息等待过久，QQ 回复窗口即将到期；本次未提交'
      + (mode === 'local' ? '本地模型' : '网页') + '，请重新发送。',
    isFresh: session => Date.now() - session.timestamp < 298000,
    assertFresh(session) {
      if (!this.isFresh(session)) throw Error('QQ 回复窗口已过期，请用「/task retry」取回回复');
    },
    render(item, job) {
      if (item.type !== 'image') return item.imageReply ? { type: 'image-reply-text', text: item.text } : textMessage(item.text);
      const mime = item.mime || 'image/png';
      const bytes = fs.readFileSync(replyAssetPath(job.dir, item.asset, mime));
      if (item.imageReply) return { type: 'image-reply-media', bytes, mime };
      return `<img src="data:${mime};base64,${bytes.toString('base64')}"/>`;
    },
    async sendHelpMenu(session, { mode, role, sections, actions = [] }) {
      const api = session.bot?.internal;
      const method = session.isDirect ? 'sendPrivateMessage' : 'sendMessage';
      if (!session.messageId || !session.channelId || !this.isFresh(session)
        || typeof api?.[method] !== 'function') return false;

      let attempted = false;
      try {
        const useCallback = !session.isDirect && (session.bot.config?.intents & (1 << 26)) !== 0;
        const all = `<qqbot-cmd-input text="${encodeURIComponent('/help all')}" show="${encodeURIComponent('全部命令')}" reference="false" />`;
        let banner;
        if (config.helpBanner !== false && session.bot.http) {
          try { banner = await getHelpBanner(session.bot); }
          catch (err) { logger?.warn?.('QQ 帮助横幅暂不可用：' + safeReason(err.message)); }
        }
        const rows = [];
        for (let i = 0; i < sections.length; i += 3) {
          rows.push({ buttons: sections.slice(i, i + 3).map(({ id, label }) => ({
            id: 'bridge_help_' + id,
            render_data: { label, visited_label: label, style: 1 },
            action: useCallback
              ? { type: 1, permission: { type: 2 }, data: 'bridge_help_' + id }
              : { type: 2, permission: { type: 2 }, data: '/help ' + label, enter: session.isDirect },
          })) });
        }
        const actionsPerRow = rows.length + actions.length > 5 ? 2 : 1;
        for (let i = 0; i < actions.length; i += actionsPerRow) {
          rows.push({ buttons: actions.slice(i, i + actionsPerRow).map(({ name, label, buttonId }) => ({
            id: buttonId,
            render_data: { label, visited_label: label, style: 1 },
            action: useCallback
              ? { type: 1, permission: { type: 2 }, data: buttonId }
              : { type: 2, permission: { type: 2 }, data: name, enter: session.isDirect },
          })) });
        }
        session.seq ||= 0;
        const send = async image => {
          const content = [
            image && `![古明地恋 #480px #270px](${image})`,
            '**Koishi AI Chat Bridge**',
            `${mode} · ${role}　|　${all}`,
          ].filter(Boolean).join('\n\n');
          attempted = true;
          const result = await api[method](session.channelId, {
            msg_type: 2, msg_id: session.messageId, msg_seq: ++session.seq,
            markdown: image ? { content, force_verify_image_resource: true } : { content },
            keyboard: { content: { rows } },
          });
          if (rejectedMessage({ data: result })) throw Object.assign(Error('QQ 拒绝帮助菜单'), { response: { data: result } });
          return result;
        };
        let result;
        try { result = await send(banner); }
        catch (err) {
          const code = Number(err.response?.data?.code);
          if (!banner || !rejectedMessage(err.response) || ![304010, 40035008, 40035009, 40035010].includes(code)) throw err;
          forgetHelpBanner(session.bot);
          logger?.warn?.('QQ 拒绝横幅素材，已改发带按钮的帮助菜单。错误码 ' + code);
          result = await send();
        }
        if (result?.id || pendingAudit(result)) return true;
        throw Error('QQ 未返回消息或审核编号');
      } catch (err) {
        if (pendingAudit(err?.response?.data)) return true;
        const uncertain = attempted && !rejectedMessage(err?.response);
        logger?.warn?.((uncertain ? 'QQ 帮助菜单送达状态不确定：' : 'QQ 帮助菜单发送失败：')
          + safeReason(err?.response?.data?.message || err?.message));
        return uncertain;
      }
    },
    async handleHelpButton(session, getHelp, findAction) {
      const raw = session.qq || session.event?._data;
      const { id, data } = session.event?.button || {};
      if (session.platform !== 'qq' || session.isDirect || !session.userId || !session.channelId
        || raw?.t !== 'INTERACTION_CREATE' || raw.d?.type !== 11 || raw.d?.group_openid !== session.channelId
        || typeof data !== 'string') return;
      const help = data.startsWith('bridge_help_');
      if (!help && (!raw.id || (id != null && id !== data)
        || (raw.d.group_member_openid && raw.d.group_member_openid !== session.userId))) return;
      const eventId = raw.id || raw.d.id;
      if (!eventId || !this.isFresh(session)) return;
      const action = !help && findAction?.(data);
      if (!help && !action) return;
      const api = session.bot.internal;
      try {
        if (session.bot.config?.manualAcknowledge) await api.acknowledgeInteraction(raw.d.id, { code: 0 });
        if (action) interactionEvents.set(session, eventId);
        const reply = action ? await action(session) : getHelp(data.slice('bridge_help_'.length));
        if (!reply) return;
        session.seq ||= 0;
        await api.sendMessage(session.channelId, { msg_type: 0, event_id: eventId, msg_seq: ++session.seq, content: h.unescape(reply) });
      } catch (err) {
        logger?.warn('QQ 帮助按钮回复失败：' + safeReason(err?.response?.data?.message || err?.message));
      }
    },
    async send(session, content, timeoutMs) {
      if (content?.type === 'image-reply-media' || content?.type === 'image-reply-text') {
        return sendImageReplyPart(this, session, content, interactionEvents.get(session), timeoutMs);
      }
      let timer;
      try {
        const eventId = interactionEvents.get(session);
        if (eventId) {
          this.assertFresh(session);
          session.seq ||= 0;
          content = [h('passive', { eventId, seq: ++session.seq }), ...h.normalize(content)];
        }
        const ids = await Promise.race([
          Promise.resolve().then(() => session.send(content)),
          new Promise((_, reject) => { timer = setTimeout(() => reject(Error('QQ 发送确认超时，送达状态不确定')), timeoutMs); }),
        ]);
        if (!ids?.length) throw Error('QQ 未确认发送成功');
      } finally { clearTimeout(timer); }
    },
  };
}
module.exports = { createQQPlatform };
