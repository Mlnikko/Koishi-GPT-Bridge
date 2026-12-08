'use strict';
const { readCapped, sniffImage } = require('../../lib/image.cjs');
const { materials, materialLimit, validReference, uploadMaterial } = require('./qq-materials.cjs');

// 古明地恋「ブランブリーローズガーデン」／乃樹坂くしお
// https://danmaku.jp/archive/card/ssr006/
const source = 'https://danmaku.jp/import/card/ssr006_img.jpg';
const fileName = 'bridge-help-koishi-ssr006.jpg';
const SUCCESS_TTL_MS = 3600000;
const FAILURE_COOLDOWN_MS = 10 * 60 * 1000;
const references = new WeakMap();

async function findOrUpload(bot) {
  const signal = AbortSignal.timeout(15000);
  const seen = new Set();
  let cursor = '';
  do {
    if (seen.has(cursor)) throw Error('QQ 图片素材分页异常');
    seen.add(cursor);
    const page = await bot.http.get(materials, { params: cursor ? { cursor } : {}, signal });
    const list = Array.isArray(page?.images) ? page.images : [];
    const existing = list.find(image => image?.file_name === fileName);
    if (existing) return existing.url;
    cursor = page?.next_cursor || '';
  } while (cursor);

  const response = await fetch(source, { signal, redirect: 'error' });
  if (!response.ok) {
    try { await response.body?.cancel?.(); } catch {}
    throw Error('横幅原图下载失败');
  }
  const bytes = await readCapped(response, materialLimit);
  const mime = sniffImage(bytes).mime;
  if (mime !== 'image/jpeg') throw Error('横幅原图格式异常');
  const image = await uploadMaterial(bot, fileName, mime, bytes, signal);
  return image.url;
}

function getHelpBanner(bot) {
  const now = Date.now();
  const cached = references.get(bot);
  if (cached?.until > now) {
    if (cached.failed) return Promise.reject(cached.error);
    return cached.pending;
  }
  const pending = findOrUpload(bot).then(url => {
    if (!validReference(url)) throw Error('QQ 横幅素材引用无效');
    return url;
  }).catch(error => {
    references.set(bot, { until: Date.now() + FAILURE_COOLDOWN_MS, failed: true, error });
    throw error;
  });
  references.set(bot, { until: now + SUCCESS_TTL_MS, failed: false, pending });
  return pending;
}

module.exports = { getHelpBanner, forgetHelpBanner: bot => references.delete(bot) };
