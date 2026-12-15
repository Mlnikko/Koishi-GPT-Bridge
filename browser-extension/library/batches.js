'use strict';

const rootFolder = () => ({ name: '资料空间', path: '/library' });
const stateKey = owner => 'libraryBatches.v1.' + owner;
// Chromium can drop the 11th download in a one-second burst from the same frame.
const batchSize = 10;
const downloadIntervalMs = 1100;

// The page identifies a download link by its name. Keep equal names in
// separate requests so that every marker can refer to exactly one file.
function distinctNameGroups(files) {
 const groups = [], occurrences = new Map();
 for (const file of files) {
  const index = occurrences.get(file.name) || 0;
  (groups[index] ??= []).push(file);
  occurrences.set(file.name, index + 1);
 }
 return groups;
}

class LibraryBatches {
 constructor(state, reader, save, report, autoDelete, canVerify) {
  this.state = state;
  this.reader = reader;
  this.save = save;
  this.report = report;
  this.autoDelete = autoDelete;
  this.canVerify = canVerify;
  // Only freshly scanned images can enter the queue. Never replay an old
  // folder cursor or a whole legacy batch, which may include non-images.
  this.folders = [rootFolder()];
  this.seen = new Set();
  this.queue = [];
  this.previous = new Map();
  this.failures = [];
  // A cleanup-only row is a receipt for the previous run, not new proof.
  state.batches = state.batches.filter(batch => !batch.cleanupOnly);
  for (const batch of state.batches) {
   for (const file of batch.files) this.previous.set(file.id, { batch, file });
  }
  state.start = state.batches.length;
  state.autoDelete = autoDelete;
  state.canVerify = canVerify;
  state.skipped = 0;
  state.deferred = 0;
  state.error = '';
  state.summary = '';
 }

 async plan(folder, files) {
  const downloads = [], saved = [], checks = new Map(), proofs = new Map();
  for (const file of files) {
   this.seen.add(file.id);
   const old = this.previous.get(file.id);
   if (!old || old.batch.status === 'ready' || old.batch.status === 'failed') {
    downloads.push(file);
    continue;
   }
   // If the browser denied history access, only export new images.
   if (!this.canVerify) {
    this.state.skipped++;
    continue;
   }
   const { batch } = old;
   if (!checks.has(batch)) {
    let deferred = false;
    const defer = () => { deferred = true; };
    const ids = await verifiedLibraryDownloads(batch, defer, defer);
    // Never treat an interrupted page handshake as authorization to delete.
    const verified = ids && batch.status !== 'uncertain' && batch.traced !== false
     && new Set(batch.files.map(entry => entry.id)).size === batch.files.length;
    checks.set(batch, { verified, deferred, ids });
   }
   const check = checks.get(batch);
   if (check.deferred) this.state.deferred++;
   else if (!check.verified || old.file.name !== file.name) downloads.push(file);
   else if (!this.autoDelete) this.state.skipped++;
   else {
    saved.push(file);
    proofs.set(batch, check.ids);
   }
  }
  const groups = this.canVerify ? distinctNameGroups(downloads) : [downloads];
  for (const group of groups) if (group.length) this.queue.push({ folder, files: group });
  if (saved.length) this.queue.unshift({ folder, files: saved, proofs });
 }

 async scan(folder) {
  const { reader, state } = this;
  this.report('正在读取' + folder.name + '，已找到 ' + this.seen.size + ' 张图片。');
  let page;
  try {
   await reader.open(folder.path, state.owner);
   const args = { limit: batchSize, ids: [...this.seen], imagesOnly: true };
   page = await reader.run('scan', { ...args, offset: reader.offset, clearSelection: reader.downloadAfter > 0 });
   if (page.reopen) {
    await reader.fresh(folder.path, state.owner);
    page = await reader.run('scan', args);
   }
  } catch (err) {
   folder.done = true;
   this.failures.push(folder.name + '，' + err.message);
   await reader.release();
   return;
  }
  if (page.warning) this.failures.push(folder.name + '，' + page.warning);
  for (const child of page.folders) {
   if (!this.folders.some(f => f.path === child.path))
    this.folders.push({ path: child.path, name: folder.name + ' / ' + child.name });
  }
  folder.done = page.done || !!page.warning;
  reader.offset = page.offset;
  await this.plan(folder, page.files);
  if (this.queue.length) this.queue[0].start = page.start;
 }

 async next() {
  const { state } = this;
  for (;;) {
   if (!this.queue.length) {
    const folder = this.folders.find(f => !f.done);
    if (!folder) {
     if (this.failures.length) throw Error(this.failures.join('。'));
     return false;
    }
    await this.scan(folder);
    continue;
   }
   const { folder, files, proofs, start } = this.queue.shift();
   const batch = { number: state.batches.length - state.start + 1, path: folder.path, folderName: folder.name,
    imagesOnly: true, files, status: proofs ? 'saved' : 'ready' };
   state.batches.push(batch);
   if (proofs) {
    batch.cleanupOnly = true;
    await this.remove(batch, proofs);
   } else {
    const split = await this.download(batch, start);
    if (split) {
     // The site rejected a multi-selection before clicking Download.
     state.batches.pop();
     const mid = Math.ceil(files.length / 2);
     this.queue.unshift({ folder, files: files.slice(0, mid) }, { folder, files: files.slice(mid) });
     await this.save();
     continue;
    }
   }
   return batch;
  }
 }

 async download(batch, start) {
  const { reader, state } = this;
  const reuse = start != null && !(this.canVerify && reader.keep);
  if (!reuse) await reader.fresh(batch.path, state.owner);
  this.report('正在下载第 ' + batch.number + ' 批，共 ' + batch.files.length + ' 张图片。');
  const names = batch.files.map(file => file.name);
  if (this.canVerify) batch.marker = 'koishi-library-' + crypto.randomUUID();
  const trace = batch.marker ? { marker: batch.marker, names } : null;
  batch.status = 'uncertain';
  await this.save();
  const ids = batch.files.map(file => file.id);
  const previouslyKept = reader.keep;
  reader.keep = true;
  let result;
  try {
   result = await reader.run('download', { ids, offset: reuse ? start : 0, trace, expectedNames: names,
    imagesOnly: true, downloadAfter: reader.downloadAfter });
  } catch (err) {
   if (err.beforeClick) { reader.keep = previouslyKept; batch.status = 'failed'; }
   batch.error = err.message;
   throw err;
  }
  if (result.split && ids.length > 1) {
   reader.keep = previouslyKept;
   return true;
  }
  if (result.requested !== ids.length) throw Error('下载请求结果未知，已保留源图片。');
  reader.downloadAfter = Date.now() + downloadIntervalMs;
  batch.traced = result.traced === true;
  batch.status = 'requested';
  await this.save();
  if (!trace) return;
  if (batch.traced) {
   const title = '第 ' + batch.number + ' 批';
   let missingRecords = 0;
   this.report(title + '，正在核对 ' + ids.length + ' 张图片。');
   try {
    batch.downloadIds = await completedLibraryDownloads(batch.marker, ids.length, ({ saved, active, missing }) => {
     let message = title + '，已确认 ' + saved + '/' + ids.length + ' 张';
     if (active) message += '，' + active + ' 张下载中';
     if (missing) message += '，等待 ' + missing + ' 条下载记录';
     this.report(message + '。');
    }, missing => { missingRecords = missing; });
   } catch (err) { batch.error = '无法查询本批下载结果。' + err.message; }
   // A browser permission prompt may be blocking every subsequent download.
   // Leave this tab open and retain the marker for the next explicit export.
   if (missingRecords) {
    batch.error = title + '缺少 ' + missingRecords + ' 条下载记录，已保留本批原图。'
     + '请检查下载列表和浏览器是否允许 ChatGPT 下载多个文件，再重新导出。';
    throw Error(batch.error);
   }
  }
  if (!batch.downloadIds) {
   batch.error ||= '未能逐张确认下载完成，已保留本批源图。';
   await this.save();
   return;
  }
  batch.status = 'saved';
  await this.save();
  reader.keep = false;
  if (this.autoDelete) await this.remove(batch, new Map([[batch, batch.downloadIds]]));
 }

 async remove(batch, proofs) {
  if (!this.autoDelete) return;
  const { reader, state } = this;
  this.report('已核实本地下载，正在将 ' + batch.files.length + ' 张图片移至回收站。');
  const ids = batch.files.map(file => file.id);
  try {
   const result = await withTrashVerification(proofs, async verify => {
    await reader.fresh(batch.path, state.owner);
    if (!await verify()) return { unverified: true };
    batch.status = 'deletePending';
    await this.save();
    reader.keep = true;
    return reader.trash({ ids, expectedNames: batch.files.map(file => file.name), imagesOnly: true }, verify);
   });
   if (result.unverified) {
    batch.status = 'unverified';
    batch.error = '无法再次核实下载记录，已保留本批源图。';
    await this.save();
    // Discard an unfinished selection or dialog before any further scans.
    reader.keep = false;
    await reader.release();
    return;
   }
   if (result.requested !== ids.length || !result.trashConfirmed) {
    const err = Error('无法确认移至回收站，已停止自动操作。请检查 ChatGPT 页面。');
    err.reviewTab = reader.tab;
    throw err;
   }
   batch.trashConfirmed = true;
   if (result.settled) {
    batch.status = 'absent';
    reader.keep = false;
   } else {
    // Never close a possibly busy tab or repeat its trash action this run.
    await reader.fresh(batch.path, state.owner);
    const { found } = await reader.run('check', { ids });
    batch.remaining = found;
    if (!found.length) batch.status = 'absent';
    else batch.error = '已提交移至回收站，原目录仍有 ' + found.length + ' 张待核对。';
   }
  } catch (err) {
   if (err.beforeClick && !batch.trashConfirmed) { reader.keep = false; batch.status = 'saved'; }
   batch.error = err.message;
   throw err;
  }
  await this.save();
 }
}
