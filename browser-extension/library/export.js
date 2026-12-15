'use strict';

const site = 'https://chatgpt.com';
// Keep v1 batch paths stable. ChatGPT redirects /library (including /d/<id>)
// to /space on newer accounts. Only accept the exact same folder on that origin.
let libraryRoot = '/library';
function libraryPath(url) {
 if (!url?.startsWith(site + '/')) return null;
 return new URL(url).pathname.replace(/\/$/, '').replace(/^\/space(?=\/|$)/, '/library');
}
const byId = id => document.getElementById(id);
function report(message, tone = '') {
 const status = byId('status');
 status.textContent = message;
 status.className = tone;
}
const lastOwnerKey = 'libraryBatches.lastOwner';
let pause = false;

class LibraryReader {
 async release() {
  const id = this.tab;
  this.tab = null;
  if (id != null && !this.keep) {
   try { await chrome.tabs.remove(id); }
   catch (err) { if (!/No tab with id/i.test(err.message)) throw err; }
  }
 }

 async fresh(path, owner) {
  await this.release();
  return this.open(path, owner);
 }

 async open(path, owner, active = true) {
  if (this.tab != null && this.path === path && (!owner || this.owner === owner)) return;
  await this.release();
  if (path !== '/library' && !/^\/library\/d\/libdir_[\w-]+$/.test(path)) throw Error('资料空间目录地址无效。');
  const progress = await chrome.tabs.getCurrent();
  const url = site + path.replace(/^\/library/, libraryRoot) + '?tab=all';
  const tab = await chrome.tabs.create({ url, active, windowId: progress.windowId, openerTabId: progress.id });
  this.tab = tab.id;
  this.path = path;
  this.keep = false;
  this.downloadAfter = 0;
  this.offset = 0;
  this.view = null;
  this.documentId = null;
  this.owner = owner;
  const deadline = Date.now() + 45000;
  for (;;) {
   const current = await chrome.tabs.get(tab.id);
   if (current.status === 'complete' && libraryPath(current.url) === path) {
    this.pagePath = new URL(current.url).pathname.replace(/\/$/, '');
    libraryRoot = this.pagePath.split('/d/')[0];
    break;
   }
   if (Date.now() >= deadline) throw Error('未能打开资料空间，请在此浏览器登录 ChatGPT。');
   // The progress page is usually in the background, where timer polling
   // alone can sleep long past the navigation's completion.
   await new Promise(resolve => {
    const updated = (id, change) => { if (id === tab.id && change.status === 'complete') done(); };
    function done() {
     chrome.tabs.onUpdated?.removeListener(updated);
     clearTimeout(timer);
     resolve();
    }
    const timer = setTimeout(done, 200);
    chrome.tabs.onUpdated?.addListener(updated);
   });
  }
  this.owner = (await this.run('identity')).owner;
 }

 // The injected script keeps the same selected rows and user-input listeners
 // while only this export page can recheck the browser's download records.
 async trash(args, verify) {
  const { tab, documentId } = this;
  const nonce = crypto.randomUUID();
  const match = () => this.tab === tab && this.documentId === documentId;
  const check = (message, sender, reply) => {
   if (message?.type !== 'library.verify-trash' || message.nonce !== nonce || !match()
    || !documentId || sender.documentId !== documentId || sender.tab?.id !== tab || sender.frameId !== 0) return;
   verify().then(valid => reply(valid && match() ? nonce : null), () => reply(null));
   return true;
  };
  chrome.runtime.onMessage.addListener(check);
  try { return await this.run('delete', { ...args, trashNonce: nonce }); }
  finally { chrome.runtime.onMessage.removeListener(check); }
 }

 async run(action, args = {}) {
  const target = { tabId: this.tab };
  if (this.documentId) target.documentIds = [this.documentId];
  const [execution] = await chrome.scripting.executeScript({ target, func: libraryPageAction,
   args: [{ path: this.pagePath, owner: this.owner ?? null, action, previousView: this.view, ...args }] });
  if (!execution?.result) throw Error('资料空间标签页已关闭或刷新。请核对当前批次后继续。');
  const result = execution.result;
  if (result.error) {
   const err = Error(result.error);
   err.beforeClick = result.beforeClick === true; // Page validation errors are returned before issuing the native action.
   throw err;
  }
  this.documentId = execution.documentId;
  if (action === 'scan' && !result.reopen) {
   this.view = result.view;
   for (const folder of result.folders) folder.path = libraryPath(site + folder.path);
  }
  return result;
 }
}
const reader = new LibraryReader();

const labels = {
 ready: '等待下载', failed: '下载前失败', uncertain: '下载结果待核对', requested: '已请求下载',
 saved: '已确认保存', deletePending: '回收站待核对', absent: '已移至回收站', unverified: '已保留原图',
};
function textElement(tag, text, className) {
 const element = document.createElement(tag);
 element.textContent = text;
 if (className) element.className = className;
 return element;
}

function render(state) {
 const list = byId('batches');
 list.replaceChildren();
 const batches = state.batches.slice(state.start ?? 0);
 byId('history').hidden = !batches.length;
 byId('batch-count').textContent = batches.length + ' 批';
 for (const batch of batches) {
  const row = document.createElement('details'), title = document.createElement('summary');
  const info = document.createElement('span');
  info.className = 'batch-info';
  const purpose = batch.cleanupOnly ? '核对旧图' : '下载图片';
  info.append(textElement('strong', '第 ' + batch.number + ' 批 · ' + purpose));
  info.append(textElement('span', (batch.folderName || batch.path) + ' · ' + batch.files.length + ' 张', 'folder'));
  if (batch.error) info.append(textElement('span', batch.error, 'batch-note'));
  title.append(info);
  title.append(textElement('span', labels[batch.status], 'batch-status ' + batch.status));
  row.append(title);
  row.ontoggle = () => {
   if (!row.open) return;
   row.ontoggle = null;
   const files = document.createElement('ul');
   files.className = 'files';
   for (const file of batch.files) files.append(textElement('li', file.name));
   row.append(files);
  };
  list.prepend(row);
 }
}

function summary(state) {
 let requested = 0, saved = 0, removed = 0, pending = state.deferred, reused = 0;
 for (const batch of state.batches.slice(state.start)) {
  const size = batch.files.length;
  if (!batch.cleanupOnly) {
   requested += size;
   if (batch.downloadIds && batch.status !== 'unverified') saved += size;
  } else if (batch.status !== 'unverified') reused += size;
  if (state.autoDelete) {
   const left = batch.status === 'absent' ? 0 : batch.remaining?.length ?? size;
   pending += left;
   removed += size - left;
  } else if (state.canVerify && batch.status !== 'saved') pending += size;
 }
 const parts = [];
 if (pause) parts.push('已暂停。');
 if (!state.canVerify) parts.push('未授权核对下载记录，仅请求下载新图片。');
 if (requested && !state.canVerify) parts.push('已请求下载 ' + requested + ' 张图片。');
 if (saved) parts.push('已确认保存 ' + saved + ' 张图片。');
 if (reused) parts.push('已核实 ' + reused + ' 张旧图，无需重复下载。');
 if (removed) parts.push('已移至回收站 ' + removed + ' 张。');
 if (pending) parts.push('还有 ' + pending + ' 张未确认完成，请稍后再运行。');
 if (state.skipped) parts.push((state.canVerify ? '已核实并跳过 ' : '跳过历史记录中的 ') + state.skipped + ' 张。');
 if (!requested && !reused && !pending && !state.skipped && !pause) parts.push('未发现可导出的图片。');
 if (!state.autoDelete && (requested || state.skipped)) parts.push('原图已保留。');
 return { message: parts.join(''), warning: pending > 0 };
}

// Consume the popup's short-lived opt-in once, inside the export lock.
// A bookmark, restored tab or plain URL must never enable trash.
async function authorizeTrash(nonce) {
 const { libraryTrashStart: grant } = await chrome.storage.session.get('libraryTrashStart');
 if (!nonce || grant?.nonce !== nonce || !Number.isFinite(grant.at) || Math.abs(Date.now() - grant.at) > 60000)
  throw Error('本次回收站选项已失效，请从扩展弹窗重新开始。');
 await chrome.storage.session.remove('libraryTrashStart');
}

async function start(autoDelete, nonce) {
 report('正在连接 ChatGPT 资料空间…');
 await navigator.locks.request('chatgpt-library-export', { ifAvailable: true }, async lock => {
  if (!lock) { report('已有任务正在导出图片。', 'warning'); return; }
  if (autoDelete) await authorizeTrash(nonce);
  const canVerify = await chrome.permissions.contains({ permissions: ['downloads'] });
  if (autoDelete && !canVerify) throw Error('无法核对下载记录，已取消本次导出。');
  let state, key, leaveInFront = false;
  const save = () => chrome.storage.local.set({ [key]: state, [lastOwnerKey]: state.owner });
  try {
   await reader.open('/library');
   const owner = reader.owner;
   key = stateKey(owner);
   const previous = (await chrome.storage.local.get(key))[key];
   if (previous && previous.owner !== owner) throw Error('历史记录与当前账号或工作区不一致。');
   state = previous || { owner, batches: [] };
   const job = new LibraryBatches(state, reader, save, report, autoDelete, canVerify);
   byId('mode').textContent = autoDelete ? '下载核实后移至回收站' : '保留原图';
   byId('pause').hidden = false;
   while (!pause && await job.next()) {
    byId('count').textContent = '已处理 ' + (state.batches.length - state.start) + ' 批';
   }
   const result = summary(state);
   state.summary = result.message;
   state.warning = result.warning;
   report(result.message, result.warning ? 'warning' : '');
  } catch (err) {
   leaveInFront = err.reviewTab != null && err.reviewTab === reader.tab;
   const message = '操作中断。' + err.message;
   if (state) state.error = message;
   report(message, 'warning');
  } finally {
   byId('pause').hidden = true;
   try {
    if (state) { await save(); render(state); }
   } finally {
    const progress = await chrome.tabs.getCurrent();
    const [active] = await chrome.tabs.query({ windowId: progress.windowId, active: true });
    if (!leaveInFront && (reader.tab === active?.id || active?.openerTabId === progress.id))
     await chrome.tabs.update(progress.id, { active: true });
    await reader.release();
   }
  }
 });
}

async function restore() {
 if (!(await chrome.storage.local.get(lastOwnerKey))[lastOwnerKey]) return;
 try {
  await reader.open('/library', undefined, false);
  const key = stateKey(reader.owner);
  const state = (await chrome.storage.local.get(key))[key];
  if (!state || state.owner !== reader.owner || state.start == null) return;
  render(state);
  byId('mode').textContent = '上次导出';
  report(state.error || state.summary || '上次导出未完成，请从扩展弹窗重新开始。', state.error || state.warning ? 'warning' : '');
 } finally { await reader.release(); }
}

byId('pause').onclick = async () => {
 pause = true;
 byId('pause').disabled = true;
 report('本批结束后暂停。再次点击扩展的导出按钮即可继续。');
 if (reader.tab != null) {
  try { await chrome.tabs.update(reader.tab, { active: true }); }
  catch { report('无法返回资料空间标签页。', 'warning'); }
 }
};
window.addEventListener('pagehide', () => { void reader.release(); });
const hash = location.hash;
const cleanupPrefix = '#images-trash=';
if (hash) history.replaceState(null, '', location.pathname);
const task = hash === '#images' ? start(false)
 : hash.startsWith(cleanupPrefix) ? start(true, hash.slice(cleanupPrefix.length)) : restore();
void task.catch(err => report('操作中断。' + err.message, 'warning'));
