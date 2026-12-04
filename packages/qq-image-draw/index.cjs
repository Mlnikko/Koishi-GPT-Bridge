'use strict';
const path = require('node:path');
const { Schema } = require('koishi');
const { drawCoser } = require('./coser.cjs');
const { drawAnime } = require('./anime.cjs');
const { createWikiRoster } = require('./wiki-rosters.cjs');

exports.name = 'qq-image-draw';
exports.inject = { optional: ['chatgptBridge'] };
exports.Config = Schema.object({
  allowedUsers: Schema.array(Schema.string().pattern(/\S/)).default([])
    .description('独立运行时允许私聊抽图的 QQ openid。* 表示所有用户。'),
  groupChat: Schema.boolean().default(false).description('独立运行时允许群成员 @ 机器人抽图。'),
  dataDir: Schema.string().pattern(/\S/).description('Coser 的 Wiki 角色名录缓存目录。留空时跟随主桥的数据目录。'),
  enableCoser: Schema.boolean().default(true).description('连接 ChatGPT Bridge 时启用「Coser 盲盒」按钮和 /coser 命令。'),
  enableAnime: Schema.boolean().default(true).description('启用 /anime 命令，抽取 G、S、Q 级插画。连接主桥时也显示「随机二次元图」按钮。'),
  coserWorks: Schema.array(Schema.object({
    work: Schema.string().pattern(/^[^\r\n]*\S[^\r\n]*$/u).required().description('作品名'),
    characters: Schema.string().description('手动指定角色，用顿号或逗号分隔。内置作品和支持 Wiki 的作品可留空。'),
  })).default([]).role('table').description('Coser 盲盒作品表。每行一部作品，例如「间谍过家家」或「航海王」。整张表留空时使用全部内置作品。'),
});

exports.apply = (ctx, config = {}) => {
  const base = ctx.baseDir || process.cwd();
  const logger = ctx.logger('qq-image-draw');
  const allowed = new Set((config.allowedUsers || []).map(id => id.trim()));
  ctx.middleware((session, next) => {
    if (config.enableAnime === false || ctx.chatgptBridge || session.platform !== 'qq' || !session.userId) return next();
    if (session.isDirect ? !allowed.has('*') && !allowed.has(session.userId)
      : !config.groupChat || !session.stripped?.appel) return next();
    if (session.event?.user?.isBot || session.userId === session.selfId) return next();
    const text = (session.stripped?.content ?? session.content ?? '').trim();
    const command = /^\/anime(?:\s+([\s\S]*))?$/i.exec(text);
    if (!command) return next();
    return command[1] ? '用法：/anime' : drawAnime(session, logger);
  }, true);

  ctx.inject(['chatgptBridge'], scope => {
    const bridge = scope.chatgptBridge;
    const accepts = session => session.platform === 'qq' && ctx.filter(session);
    if (config.enableCoser !== false) {
      const loadRoster = createWikiRoster(path.resolve(base, config.dataDir || bridge.dataDir), logger);
      scope.on('dispose', bridge.registerImageCommand({
        name: '/coser', label: 'Coser 盲盒', description: '随机抽取 ACGN 角色生成写实 Cosplay 图，附作品出处，每天不限次数',
        buttonId: 'bridge_daily_coser', accepts,
        run: session => drawCoser(bridge, session, config.coserWorks, undefined, loadRoster),
      }));
    }
    if (config.enableAnime !== false) {
      scope.on('dispose', bridge.registerImageCommand({
        name: '/anime', label: '随机二次元图', description: '从 Danbooru 随机抽取一张 G、S、Q 级插画，附画师信息',
        buttonId: 'bridge_daily_anime', accepts, run: session => drawAnime(session, logger, bridge.sendCommandImage),
      }));
    }
  });
};
