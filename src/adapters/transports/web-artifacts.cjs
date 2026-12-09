'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { saveAsset, replyAssetPath, ASSET_LIMIT, MAX_ASSETS } = require('../../lib/reply-assets.cjs');
const { fetchRemoteImage } = require('../../lib/image.cjs');
const { replyText } = require('../../lib/reply.cjs');
const { writeJson } = require('../../lib/state.cjs');
const { protocolError } = require('./web-protocol.cjs');

// 诊断快照仅用于排查网页结构，保存失败不能影响任务结果。
function saveProbe(dir, filename, probe) {
  try {
    if (probe && JSON.stringify(probe).length < 20000) {
      fs.writeFileSync(path.join(dir, filename), JSON.stringify({ at: Date.now(), ...probe }), { mode: 0o600 });
    }
  } catch {}
}

function saveFailureArtifact(dir, err) {
  try {
    fs.writeFileSync(
      path.join(dir, 'failure.json'),
      JSON.stringify({ code: err.code || 'web_failed', message: err.message, at: Date.now() }),
      { mode: 0o600 },
    );
  } catch {}
}

function clearFailureArtifact(dir) {
  try { fs.rmSync(path.join(dir, 'failure.json'), { force: true }); } catch {}
}

function commitResultArtifact(dir, { id, provider, threadId, segments }) {
  // Commit the structured reply before acknowledging receipt. Queue startup
  // can recover this if the process dies before job.json reaches ready.
  writeJson(path.join(dir, 'result.json'), { id, provider, threadId, segments });
  // Keep a plain-text copy so a truncated delivery can be replayed and so
  // a bad reply can be inspected without re-reading the web page.
  try { fs.writeFileSync(path.join(dir, 'reply.md'), replyText(segments), { mode: 0o600 }); } catch {}
}

function assertValidAssetIndex(pending, rawIndex) {
  const index = Number(rawIndex);
  // Assets are uploaded in order, so the running count is also the next index.
  if (!Number.isInteger(index) || index < 0 || index > pending.assets.size || index >= MAX_ASSETS) {
    throw protocolError('image_invalid', `回复图片序号无效（${String(rawIndex).slice(0, 12)}）`);
  }
  return index;
}

async function storeUploadedAsset(pending, rawIndex, bytes) {
  const index = assertValidAssetIndex(pending, rawIndex);
  // A lost HTTP acknowledgement must not turn a retry into task failure.
  if (pending.assets.has(index)) {
    const type = pending.assets.get(index);
    const existing = await fs.promises.readFile(replyAssetPath(pending.job.dir, index, type.mime));
    if (!existing.equals(bytes)) {
      throw protocolError('image_invalid', '同一回复图片的重试内容发生变化');
    }
    return index;
  }
  const type = saveAsset(bytes, pending.job.dir, index);
  pending.assets.set(index, { mime: type.mime, ext: type.ext });
  return index;
}

async function collectWebImages(pending, raw, segments, isStillActive) {
  // Generated files already own their asset indices. Reference images append
  // to that store, but replace their fallback text in document order.
  const slots = MAX_ASSETS - Math.max(pending.assets.size, segments.filter(s => s.type === 'image').length);
  const candidates = raw.map((part, index) => ({ url: part.webImageUrl, index }))
    .filter(({ url, index }) => segments[index].type === 'text' && typeof url === 'string' && url.length <= 8192)
    .slice(0, MAX_ASSETS);
  const deadline = Math.min(Date.now() + 20000, pending.deadlineAt - 1000);
  let saved = 0;
  for (let start = 0; start < candidates.length && saved < slots;) {
    const batch = candidates.slice(start, start + Math.min(3, slots - saved));
    const timeoutMs = Math.min(8000, deadline - Date.now());
    if (timeoutMs <= 0) break;
    const downloads = await Promise.allSettled(batch.map(({ url }) =>
      fetchRemoteImage(url, { maxBytes: ASSET_LIMIT, timeoutMs, anonymous: true })));
    if (!isStillActive()) return;
    for (const [i, download] of downloads.entries()) {
      if (download.status !== 'fulfilled') continue;
      const asset = pending.assets.size;
      try {
        const type = saveAsset(download.value, pending.job.dir, asset);
        pending.assets.set(asset, type);
        segments[batch[i].index] = { type: 'image', asset, mime: type.mime, webReference: true };
        saved++;
      } catch (err) {
        if (err.code !== 'image_invalid') throw err;
        // Bad or unavailable previews keep their original-viewer notice.
      }
    }
    start += batch.length;
  }
}

module.exports = {
  ASSET_LIMIT,
  saveProbe,
  saveFailureArtifact,
  clearFailureArtifact,
  commitResultArtifact,
  assertValidAssetIndex,
  storeUploadedAsset,
  collectWebImages,
};
