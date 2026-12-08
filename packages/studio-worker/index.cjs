'use strict';
const path = require('node:path');
const { Schema } = require('koishi');
const { StudioWorker } = require('./studio-worker.cjs');

exports.name = 'studio-worker';
exports.inject = { optional: ['chatgptBridge'] };
exports.Config = Schema.object({
  dataDir: Schema.string().default('data/chatgpt-bridge')
    .description('工作台配置与任务收据目录。相对路径从 Koishi 实例目录解析；默认沿用主桥数据目录。'),
  url: Schema.string().default('')
    .description('工作台 HTTPS 轮询地址，路径须为 /api/studio/worker。留空时读取 dataDir/studio-worker.json。'),
  key: Schema.string().role('secret').default('')
    .description('工作台签发的 Worker 密钥（studio_ 前缀）。与 url 同时留空时读取 studio-worker.json。'),
  pollIntervalMs: Schema.number().step(1).min(1000).max(60000).default(5000)
    .description('轮询工作台的时间间隔（毫秒）。'),
});

exports.apply = (ctx, config = {}) => {
  const root = path.resolve(ctx.baseDir || process.cwd(), config.dataDir || 'data/chatgpt-bridge');
  const intervalMs = Number.isSafeInteger(config.pollIntervalMs) && config.pollIntervalMs >= 1000
    ? config.pollIntervalMs : 5000;
  const logger = ctx.logger('studio-worker');

  ctx.inject(['chatgptBridge'], scope => {
    const web = scope.chatgptBridge?.web;
    if (!web || typeof web.health !== 'function' || typeof web.run !== 'function') {
      logger.warn('当前 chatgpt-bridge 版本不支持 web 运行时接口，站点生图后台未启动。');
      return;
    }
    const worker = new StudioWorker(root, web, logger, {
      config,
      otherWork: () => Boolean(web.hasPendingWork?.()),
    });
    if (!worker.config) return;
    scope.setInterval(() => { void worker.tick(); }, intervalMs);
    void worker.tick();
    scope.on('dispose', () => worker.close());
  });
};
