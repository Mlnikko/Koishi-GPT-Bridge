'use strict';
const path = require('node:path');
const { Schema, h } = require('koishi');
const { DailyPear, PEAR_ODDS, pearCaption } = require('./daily-pear.cjs');
const { drawCoser } = require('./coser.cjs');
const { createWikiRoster } = require('./wiki-rosters.cjs');

const description = '每日冻梨，每人每天一张；' + PEAR_ODDS;
const unfinished = new Set(['failed', 'cancelled', 'interrupted']);

function drawImage(store, bridge, session) {
  const event = session.qq || session.event?._data;
  const click = event?.t === 'INTERACTION_CREATE';
  const eventId = click ? event.d?.id || event.id : session.messageId;
  const { card, jobId, duplicate } = store.draw(session.userId, {
    requestId: eventId && JSON.stringify([session.channelId, click, eventId]),
    findJob: key => bridge.findImageJob(key),
    canRetry: id => unfinished.has(bridge.currentJob(session, id)?.status),
    submit: (card, key) => bridge.submitImage(session, { key, prompt: card.prompt, caption: pearCaption(card) }),
  });
  if (!duplicate) return;
  const job = bridge.currentJob(session, jobId);
  if (!job || job.delivery === 'sending') return;
  if (job.status === 'ready') return bridge.retry(session, jobId);
  if (unfinished.has(job.status)) {
    const reason = job.error || (job.status === 'cancelled' ? '任务已取消' : '生成中断');
    // The bridge's command dispatcher sanitizes errors before returning them to QQ.
    throw Error(pearCaption(card) + '\n卡图生成未完成：' + reason + '\n今天可在原聊天再发 /pear 补图。');
  }
}

exports.name = 'qq-image-draw';
exports.inject = { optional: ['chatgptBridge'] };
exports.Config = Schema.object({
  allowedUsers: Schema.array(Schema.string().pattern(/\S/)).default([])
    .description('独立运行时允许私聊抽卡的 QQ openid。* 表示所有用户。'),
  groupChat: Schema.boolean().default(false).description('独立运行时允许群成员 @ 机器人抽卡。'),
  dataDir: Schema.string().pattern(/\S/).description('收据保存在此目录的 daily-pear 子目录中。留空时跟随桥接或使用 data/codex-image-local。'),
  enableCoser: Schema.boolean().default(true).description('连接 ChatGPT Bridge 时启用「Coser 盲盒」按钮和 /coser 命令。'),
  coserWorks: Schema.array(Schema.object({
    work: Schema.string().pattern(/^[^\r\n]*\S[^\r\n]*$/u).required().description('作品名'),
    characters: Schema.string().description('手动指定角色，用顿号或逗号分隔。内置作品和支持 Wiki 的作品可留空。'),
  })).default([]).role('table').description('Coser 盲盒作品表。每行一部作品，例如「间谍过家家」或「航海王」。整张表留空时使用全部内置作品。'),
});

exports.apply = (ctx, config = {}) => {
  const base = ctx.baseDir || process.cwd();
  const resolveStore = root => new DailyPear(path.resolve(base, config.dataDir || root, 'daily-pear'));
  const standalone = resolveStore('data/codex-image-local');
  const allowed = new Set((config.allowedUsers || []).map(id => id.trim()));
  ctx.middleware((session, next) => {
    if (ctx.chatgptBridge || session.platform !== 'qq' || !session.userId) return next();
    if (session.isDirect ? !allowed.has('*') && !allowed.has(session.userId)
      : !config.groupChat || !session.stripped?.appel) return next();
    if (session.event?.user?.isBot || session.userId === session.selfId) return next();
    const text = (session.stripped?.content ?? session.content ?? '').trim();
    if (!/^\/pear(?:\s|$)/i.test(text)) return next();
    if (!/^\/pear$/i.test(text)) return '用法：/pear';
    try {
      const caption = pearCaption(standalone.draw(session.userId).card);
      if (session.isDirect !== false || !/^[a-z0-9_-]+$/i.test(session.userId)) return h.escape(caption);
      return h('qq:markdown', {}, h.text(`<qqbot-at-user id="${session.userId}" /> ${caption}`));
    }
    catch (err) {
      ctx.logger('qq-image-draw').warn('读取或保存每日冻梨记录失败：' + err.message);
      return '每日冻梨记录暂时不可用，请稍后再试。';
    }
  }, true);

  ctx.inject(['chatgptBridge'], scope => {
    const bridge = scope.chatgptBridge;
    const store = resolveStore(bridge.dataDir);
    const accepts = session => session.platform === 'qq' && ctx.filter(session);
    const unregister = bridge.registerImageCommand({
      name: '/pear', label: '每日冻梨', description,
      buttonId: 'bridge_daily_pear', accepts,
      run: session => drawImage(store, bridge, session),
    });
    scope.on('dispose', unregister);
    if (config.enableCoser !== false) {
      const loadRoster = createWikiRoster(path.resolve(base, config.dataDir || bridge.dataDir), ctx.logger('qq-image-draw'));
      scope.on('dispose', bridge.registerImageCommand({
        name: '/coser', label: 'Coser 盲盒', description: '随机抽取 ACGN 角色生成写实 Cosplay 图，附作品出处，每天不限次数',
        buttonId: 'bridge_daily_coser', accepts,
        run: session => drawCoser(bridge, session, config.coserWorks, undefined, loadRoster),
      }));
    }
  });
};
