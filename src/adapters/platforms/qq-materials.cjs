'use strict';
const { createHash } = require('node:crypto');

const materials = '/v2/media-images';
const materialLimit = 10 * 1024 * 1024;
const validReference = url => typeof url === 'string' && /^qqbot-media:\/\/image\/v1\/[^\s()]+$/.test(url);

async function uploadMaterial(bot, fileName, mime, bytes, signal) {
  const md5 = createHash('md5').update(bytes).digest('hex');
  const plan = await bot.http.post(materials + '/prepare', {
    file_name: fileName, file_size: bytes.length, content_type: mime,
    md5, sha1: createHash('sha1').update(bytes).digest('hex'),
  }, { signal });
  const target = new URL(plan.presigned_url);
  if (target.protocol !== 'https:') throw Error('QQ 素材上传地址无效');
  // The signed URL already authorizes the PUT. Keep bot credentials on the OpenAPI client.
  const upload = await fetch(target, { method: 'PUT', headers: { 'Content-Type': mime }, body: bytes, signal, redirect: 'error' });
  if (!upload.ok || upload.headers.get('etag')?.replaceAll('"', '').toLowerCase() !== md5) throw Error('QQ 素材上传校验失败');
  return bot.http.post(materials + '/complete', { upload_id: plan.upload_id, md5 }, { signal });
}

function deleteMaterial(bot, id) {
  return bot.http.delete(materials + '/' + encodeURIComponent(id) + '/delete', { signal: AbortSignal.timeout(10000) });
}

module.exports = { materials, materialLimit, validReference, uploadMaterial, deleteMaterial };
