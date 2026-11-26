'use strict';
const { readCapped, sniffImage } = require('../../lib/image.cjs');
const { materials, materialLimit, validReference, uploadMaterial } = require('./qq-materials.cjs');

// 古明地恋「ブランブリーローズガーデン」／乃樹坂くしお
// https://danmaku.jp/archive/card/ssr006/
const source = 'https://danmaku.jp/import/card/ssr006_img.jpg';
const fileName = 'bridge-help-koishi-ssr006.jpg';
const references = new WeakMap();

async function findOrUpload(bot) {
  const signal = AbortSignal.timeout(15000);
  const seen = new Set();
  let cursor = '';
  do {
    if (seen.has(cursor)) throw Error('QQ 图片素材分页异常');
    seen.add(cursor);
    const page = await bot.http.get(materials, { params: cursor ? { cursor } : {}, signal });
    const existing = page.images.find(image => image.file_name === fileName);
    if (existing) return existing.url;
    cursor = page.next_cursor;
  } while (cursor);

  const response = await fetch(source, { signal, redirect: 'error' });
  if (!response.ok) throw Error('横幅原图下载失败');
  const bytes = await readCapped(response, materialLimit);
  const mime = sniffImage(bytes).mime;
  if (mime !== 'image/jpeg') throw Error('横幅原图格式异常');
  const image = await uploadMaterial(bot, fileName, mime, bytes, signal);
  return image.url;
}

function getHelpBanner(bot) {
  const cached = references.get(bot);
  if (cached?.until > Date.now()) return cached.pending;
  const pending = findOrUpload(bot).then(url => {
    if (!validReference(url)) throw Error('QQ 横幅素材引用无效');
    return url;
  }).catch(error => { references.delete(bot); throw error; });
  references.set(bot, { until: Date.now() + 3600000, pending });
  return pending;
}

module.exports = { getHelpBanner, forgetHelpBanner: bot => references.delete(bot) };
