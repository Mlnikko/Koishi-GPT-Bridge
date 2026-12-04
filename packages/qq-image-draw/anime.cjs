'use strict';
const { setTimeout: delay } = require('node:timers/promises');
const { h } = require('koishi');

const archiveEnd = '2017-01-01';
const randomPost = 'https://danbooru.donmai.us/posts/random.json?tags=' + encodeURIComponent(`rating:g date:<${archiveEnd}`);
const userAgent = 'Koishi-GPT-Bridge (https://github.com/Mlnikko/Koishi-GPT-Bridge)';
const mediaUrl = /^https:\/\/cdn\.donmai\.us\/(?:original|sample)\/[\w/-]+\.(?:jpe?g|png)$/i;
const maxImageBytes = 5_000_000;
const pngHeader = Buffer.from('89504e470d0a1a0a', 'hex');
const retryableStatus = new Set([408, 500, 502, 503, 504]);

function originalCredit(art) {
  if (Number.isSafeInteger(art.pixiv_id) && art.pixiv_id > 0) return `Pixiv 作品 ${art.pixiv_id}`;
  const post = /^https:\/\/(?:twitter\.com|x\.com)\/\w+\/status\/(\d+)(?:[/?#]|$)/i.exec(art.source || '');
  if (post) return `X 帖文 ${post[1]}`;
}

async function request(url, deadline, read, allowMissing = false) {
  const host = new URL(url).hostname;
  for (let attempt = 0; ; attempt++) {
    const timeLeft = Math.ceil(deadline - performance.now());
    if (timeLeft <= 0) throw Error(host + ' 请求超时');
    try {
      const response = await fetch(url, {
        headers: { 'User-Agent': userAgent }, cache: 'no-store', redirect: 'error',
        signal: AbortSignal.timeout(Math.min(5000, timeLeft)),
      });
      if (response.ok) return await read(response);
      await response.body?.cancel();
      if (allowMissing && (response.status === 404 || response.status === 410)) return;
      throw Object.assign(Error('HTTP ' + response.status), { status: response.status });
    } catch (err) {
      const wait = 250 * (attempt + 1);
      const retryable = retryableStatus.has(err.status) || err.name === 'TimeoutError' || err.name === 'AbortError'
        || (err.name === 'TypeError' && err.cause?.message !== 'unexpected redirect');
      if (!retryable || attempt >= 2 || performance.now() + wait >= deadline) {
        const detail = err.cause?.code || err.cause?.message || err.message;
        throw Error(host + ' ' + String(detail).replace(/\s+/g, ' ').slice(0, 140), { cause: err });
      }
      await delay(wait);
    }
  }
}

async function readImage(response) {
  if (Number(response.headers.get('content-length')) > maxImageBytes) {
    await response.body?.cancel();
    return;
  }
  if (!response.body) return;
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxImageBytes) return;
    chunks.push(chunk);
  }
  if (size < 32) return;
  const bytes = Buffer.concat(chunks, size);
  if (bytes.subarray(0, 8).equals(pngHeader)) return { bytes, mime: 'image/png' };
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { bytes, mime: 'image/jpeg' };
}

async function fetchArtwork() {
  const deadline = performance.now() + 15000;
  for (let attempt = 0; attempt < 3; attempt++) {
    const art = await request(randomPost, deadline, response => response.json());
    if (art?.rating !== 'g' || !Number.isSafeInteger(art.id) || !(Date.parse(art.created_at) < Date.parse(archiveEnd))
      || art.is_deleted || art.is_banned || art.is_pending || /(?:^|\s)ai[-_](?:generated|assisted)(?:\s|$)/i.test(art.tag_string || '')) continue;
    const url = [art.large_file_url, art.file_url].find(value => typeof value === 'string' && mediaUrl.test(value));
    if (!url) continue;
    const image = await request(url, deadline, readImage, true);
    if (!image) continue;
    const artist = typeof art.tag_string_artist === 'string'
      ? art.tag_string_artist.replace(/[_<>@\p{Cc}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) : '';
    const caption = [artist && `画师 ${artist}`, originalCredit(art), `Danbooru 图号 ${art.id}`].filter(Boolean).join(' · ');
    return { ...image, caption };
  }
  throw Error('图库未返回可发送的全年龄向插画');
}

async function sendStandaloneImage(session, bytes, mime) {
  const ids = await session.send(h.image(bytes, mime));
  if (!ids?.length) throw Error('QQ 未确认图片发送');
}

async function drawAnime(session, logger, sendImage = sendStandaloneImage) {
  let art;
  try {
    art = await fetchArtwork();
  } catch (err) {
    logger.warn('随机二次元图库查询失败：' + err.message);
    return '二次元图库暂时不可用，请稍后再抽。';
  }
  try {
    // The image and its credit use distinct QQ replies. Wait for the image receipt first.
    await sendImage(session, art.bytes, art.mime);
    return h.escape(art.caption);
  } catch (err) {
    const code = Number(err.response?.data?.code);
    logger.warn('随机二次元图发送失败：' + (Number.isSafeInteger(code) ? `QQ 错误码 ${code}` : err.message));
    return 'QQ 未确认图片发送，请稍后再抽。';
  }
}

module.exports = { drawAnime };
