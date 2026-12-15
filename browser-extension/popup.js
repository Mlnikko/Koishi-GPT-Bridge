'use strict';

const element = id => document.querySelector('#' + id);
const check = element('check');
const statusLine = element('status');
const failurePanel = element('failure');
const openFailure = element('open-failure');
const providerOrigins = new Map([
  ['chatgpt', 'https://chatgpt.com'],
  ['gemini', 'https://gemini.google.com'],
  ['deepseek', 'https://chat.deepseek.com'],
]);
let lastFailure;

function showFailure(failure) {
  if (!failure || failure.id !== lastFailure?.id) failurePanel.open = false;
  lastFailure = failure;
  failurePanel.hidden = !failure;
  openFailure.hidden = !Number.isInteger(failure?.tabId);
  element('failure-feedback').textContent = '';
  if (!failure) return;

  const at = new Date(failure.at);
  const time = Number.isNaN(at.getTime()) ? '' : at.toLocaleString();
  element('failure-meta').textContent = [failure.id, time].filter(Boolean).join(' · ');
  element('failure-message').textContent = failure.message || '';
}

async function refresh() {
  if (check.disabled) return;
  check.disabled = true;
  check.textContent = '检查中…';
  try {
    const result = await chrome.runtime.sendMessage({ type: 'status' });
    statusLine.textContent = result.status;
    element('environment').textContent = result.bridgeUrl === '' ? '尚未配置' : (result.bridgeUrl ?? '暂不可用');
    showFailure(result.lastFailure);
  } catch {
    statusLine.textContent = '无法连接扩展后台，请重新加载扩展后检查。';
    element('environment').textContent = '暂不可用';
    showFailure(null);
  } finally {
    check.disabled = false;
    check.textContent = '检查连接';
  }
}

openFailure.onclick = async () => {
  const failure = lastFailure;
  if (!failure) return;
  try {
    const tab = await chrome.tabs.get(failure.tabId);
    if (new URL(tab.url).origin !== providerOrigins.get(failure.provider || 'chatgpt')) {
      throw Error('故障标签页已离开对应网页');
    }
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } catch {
    element('failure-feedback').textContent = '故障标签页已关闭或已离开对应网页，请查看本机任务记录。';
  }
};

const exportImages = element('library-images');
const autoDelete = element('library-auto-delete');
const exportFeedback = element('library-feedback');
autoDelete.checked = false;
exportImages.onclick = async () => {
  if (exportImages.disabled) return;
  const cleanup = autoDelete.checked;
  exportImages.disabled = autoDelete.disabled = true;
  exportFeedback.textContent = '';
  try {
    const canVerify = await chrome.permissions.request({ permissions: ['downloads'] }).catch(() => false);
    let path = 'library/index.html#images';
    if (cleanup) {
      if (!canVerify) {
        exportFeedback.textContent = '未获准核对下载记录，本次导出已取消。';
        return;
      }
      const nonce = crypto.randomUUID();
      await chrome.storage.session.set({ libraryTrashStart: { nonce, at: Date.now() } });
      path += '-trash=' + nonce;
    }
    await chrome.tabs.create({ url: chrome.runtime.getURL(path) });
  } catch {
    exportFeedback.textContent = '无法启动图片导出，请重新打开扩展后重试。';
  } finally {
    autoDelete.checked = false;
    exportImages.disabled = autoDelete.disabled = false;
  }
};

element('version').textContent = 'v' + chrome.runtime.getManifest().version;
check.onclick = refresh;
void refresh();
