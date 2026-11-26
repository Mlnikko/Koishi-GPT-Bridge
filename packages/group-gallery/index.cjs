'use strict';
const path = require('node:path');
const { Schema } = require('koishi');
const { GalleryUpload } = require('./gallery-upload.cjs');

exports.name = 'group-gallery';
exports.Config = Schema.object({
  dataDir: Schema.string().default('data/codex-image-local')
    .description('上传配置和待传队列目录。相对路径从 Koishi 实例目录解析。升级时填旧桥接实例的数据目录。'),
  url: Schema.string().description('画廊 HTTPS 发布地址，路径为 /api/koishi/publish。以下三项同时留空时读取 gallery-upload.json。'),
  groupId: Schema.string().description('允许自动发布图片的 QQ 群 channelId。'),
  key: Schema.string().role('secret').description('画廊签发的上传密钥。'),
});
exports.apply = (ctx, config) => {
  const root = path.resolve(ctx.baseDir || process.cwd(), config.dataDir || 'data/codex-image-local');
  const gallery = new GalleryUpload(root, ctx.logger('group-gallery'), { config });
  if (!gallery.spool) return;
  ctx.on('chatgpt-bridge/generated-images', payload => gallery.enqueue(payload));
  ctx.on('dispose', () => gallery.close());
  ctx.setInterval(() => gallery.flush(), 10000);
  void gallery.flush();
};
