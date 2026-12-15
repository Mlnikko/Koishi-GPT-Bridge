// Injected into a dedicated ChatGPT tab. Chrome serializes this function without its closure.
async function libraryPageAction({ path, action, ids = [], owner, limit = 10, offset = 0, downloadAfter = 0,
 previousView, imagesOnly = false, clearSelection = false, trace, trashNonce, expectedNames }) {
 // Chrome can suspend scrolling, painting and intersection observers in hidden tabs.
 // Start the no-progress window afresh when the user returns, even if no timer ran while hidden.
 let clicked = false;
 let visibleSince = Date.now();
 const visibilityChanged = () => { if (!document.hidden) visibleSince = Date.now(); };
 document.addEventListener('visibilitychange', visibilityChanged);
 try {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  // React usually commits a selection in a microtask. Wake on the actual
  // DOM update, with a timer for property-only changes and missed events.
  function changed(ms = 150, root = document) {
   if (typeof MutationObserver === 'undefined') return wait(ms);
   return new Promise(resolve => {
    const observer = new MutationObserver(done);
    const timer = setTimeout(done, ms);
    function done() {
     observer.disconnect();
     clearTimeout(timer);
     if (trace) document.removeEventListener('click', done, true);
     resolve();
    }
    observer.observe(root, { subtree: true, childList: true, characterData: true,
     attributeFilter: ['aria-checked','aria-selected','aria-pressed','aria-busy','aria-disabled','disabled','data-library-selection-id'] });
    if (trace) document.addEventListener('click', done, true);
   });
  }
  async function until(test, timeout) {
   const end = Date.now() + timeout;
   while (!test()) {
    const left = end - Date.now();
    if (left <= 0) return false;
    await changed(Math.min(50, left));
   }
   return true;
  }
  async function waitForForeground() {
   while (document.hidden) await new Promise(resolve => document.addEventListener('visibilitychange', resolve, { once: true }));
  }
  const label = node => (node?.getAttribute('aria-label') || node?.textContent || '').trim();
  const checkPath = () => {
   if (location.origin !== 'https://chatgpt.com' || location.pathname.replace(/\/$/, '') !== path)
    throw Error('资料空间位置已变化，操作已停止。');
  };
  const getMain = () => {
   checkPath();
   return document.querySelector('main');
  };
  checkPath();
  const cookie = name => document.cookie.split(';').map(part => part.trim()).find(part => part.startsWith(name + '=')) || '';
  const workspace = cookie('_account'), epoch = cookie('oai-client-session-epoch');
  const bootstrap = document.getElementById('client-bootstrap');
  let session = bootstrap?.textContent && JSON.parse(bootstrap.textContent).session;
  if (!session?.user?.id || !session?.account?.id) {
   const response = await fetch('/api/auth/session', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
   if (response.ok) session = await response.json();
  }
  if (!session?.user?.id || !session?.account?.id) throw Error('无法识别当前 ChatGPT 账号和工作区，请检查登录状态。');
  const currentOwner = JSON.stringify([session.user.id, session.account.id]);
  const checkOwner = () => {
   checkPath();
   if ((owner && owner !== currentOwner) || workspace !== cookie('_account') || epoch !== cookie('oai-client-session-epoch')
    || (workspace && workspace !== '_account=personal' && workspace !== '_account=' + session.account.id))
    throw Error('ChatGPT 账号或工作区已切换，请重新打开资料空间。');
  };
  checkOwner();
  if (action === 'identity') return { owner: currentOwner };
  if (owner !== currentOwner) throw Error('无法核对批次所属账号。');
  const rootPath = path.split('/d/')[0];
  const allTab = main => [...main.querySelectorAll('[role="tab"]')].find(tab => /^(全部|所有|All)$/i.test(label(tab)));
  const onAll = tab => tab ? tab.getAttribute('aria-selected') === 'true' : path !== rootPath;
  const emptyText = /^(此文件夹为空|这个文件夹是空的|(?:你的)?资料(?:库|空间)为空|暂无文件|没有文件|未找到任何项目|This folder is empty|Your (?:library|space) is empty|No (?:files|items)(?: yet| found)?)[。.!]?$/im;
  const loading = (main, existingPager = null) => !!main.querySelector('[data-masonry-item^="loading"], [data-library-item][aria-busy="true"], [role="grid"][aria-busy="true"]')
   || [...main.querySelectorAll('[role="status"]')].some(node => node !== existingPager &&
    (node.getAttribute('aria-busy') === 'true' || /正在加载|loading/i.test(node.textContent)));
  const openDialogs = () => document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"]');
  const listControl = main => {
   const buttons = [...main.querySelectorAll('button[aria-pressed]')].filter(button =>
    /^(?:列表视图|列表檢視|List view|Switch to list view|切换到列表视图)$/i.test(label(button)) && !button.closest('[data-library-item]'));
   return buttons.length === 1 ? buttons[0] : null;
  };
  // ChatGPT may portal the selection toolbar outside the scrolling main element.
  const toolbar = () => {
   const bars = document.querySelectorAll('[role="toolbar"][aria-label="所选项目的操作"], [role="toolbar"][aria-label*="selected" i]');
   if (bars.length > 1) throw Error('发现多个文件选择工具栏，无法核对本批。');
   return bars[0];
  };
  const selectedCount = () => {
   const bar = toolbar();
   if (!bar) return 0;
   const match = bar.innerText.match(/(?:已选择|已选中)\s*([\d,]+)\s*(?:个|项)|([\d,]+)\s+(?:(?:items?|files?)\s+)?selected/i);
   return match ? Number((match[1] || match[2]).replace(/,/g, '')) : NaN;
  };
  const checkPage = main => {
   checkOwner();
   if (!main?.isConnected) throw Error('资料空间页面已刷新，请重试。');
   if (main.querySelector('input[type="search"], input[placeholder*="搜索"], input[placeholder*="Search" i]')?.value)
    throw Error('资料空间搜索条件已变化，请重新读取文件。');
  };
  const scope = main => {
   checkPage(main);
   if (!onAll(allTab(main))) throw Error('资料空间已离开「全部」分区，操作已停止。');
  };
  async function ready() {
   let switched = false, listRequestedAt = null, pending = false;
   const started = Date.now();
   for (;;) {
    if (pending) await changed();
    pending = true;
    await waitForForeground();
    if (Date.now() - Math.max(started, visibleSince) >= 45000)
     throw Error('无法读到完整的 ChatGPT 资料空间，请检查登录状态和页面是否加载成功。');
    const main = getMain();
    if (!main) continue;
    checkPage(main);
    if (openDialogs().length) throw Error('请先在资料空间处理已有对话框。');
    const tab = allTab(main);
    if (!onAll(tab)) {
     if (tab && !switched && selectedCount() === 0) { tab.click(); switched = true; pending = false; }
     continue;
    }
    const list = listControl(main);
    const pressed = list?.getAttribute('aria-pressed');
    if (listRequestedAt === null && pressed === 'false' && !list.disabled
     && list.getAttribute('aria-disabled') !== 'true' && selectedCount() === 0) {
     listRequestedAt = Date.now();
     list.click();
     pending = false;
     continue;
    }
    // The list itself is an ARIA grid. Wait for its rows after clicking,
    // but keep the working thumbnail layout if the toggle has no effect.
    if (!main.querySelector('[data-library-item]')) {
     if (loading(main) || !emptyText.test(main.innerText)) continue;
    } else if (listRequestedAt !== null && Date.now() - listRequestedAt < 2500
     && (pressed !== 'true' || !main.querySelector('[data-library-item] [role="row"]'))) continue;
    const view = pressed === 'true' ? 'list' : 'grid';
    if (switched || listRequestedAt !== null || (previousView && previousView !== view)) offset = 0;
    return { main, view };
   }
  }
  const scrollerFor = node => {
   for (let el = node; el; el = el.parentElement)
    if (el.clientHeight > 0 && el.scrollHeight > el.clientHeight && /auto|scroll|overlay/.test(getComputedStyle(el).overflowY)) return el;
   return document.scrollingElement;
  };
  const fileRows = main => Array.from(main.querySelectorAll('[data-library-item]'));
  const rowId = row => row.getAttribute('data-library-selection-id');
  // Only skip through contiguous rows already inspected by visit(). Stop at
  // the first gap, e.g. a virtual list spacer. Keep 1/4 viewport of overlap.
  function loadedHeight(scroll, rows) {
   if (view !== 'list' || !rows[0]?.getBoundingClientRect) return 0;
   const top = scroll === document.scrollingElement ? 0 : scroll.getBoundingClientRect().top;
   let end = top;
   for (const row of rows) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom <= top) continue;
    const header = end === top && scroll.scrollTop === 0;
    if (row.getAttribute('aria-busy') === 'true' || rect.top > (header ? top + scroll.clientHeight : end + 2)) break;
    end = Math.max(end, rect.bottom);
   }
   return end - top;
  }
  // Space usually appends list rows. If every target is already mounted,
  // selecting it needs no second scroll through the batch. Recycled rows
  // still need overlapping viewport steps, as does the thumbnail grid.
  async function walk(main, visit, allowPartial) {
   let scroll = scrollerFor(main.querySelector('[data-library-item]') || main);
   if (view === 'list' && action !== 'scan') {
    const mounted = new Set(fileRows(main).map(rowId));
    if (ids.every(id => mounted.has(id))) offset = scroll.scrollTop;
   }
   if (scroll.scrollTop !== offset) {
    scroll.scrollTop = offset;
    await wait(180);
   }
   let bottomSince = 0, previous = '', lastProgress = Date.now();
   for (;;) {
    await waitForForeground();
    scope(main);
    if (getMain() !== main) throw Error('资料空间页面已刷新，请重试。');
    const rows = fileRows(main);
    // A short first page can turn into a nested scroller as the next page mounts.
    if (rows.length) scroll = scrollerFor(rows[0]);
    if (await visit(rows) === true) return { done: false, offset: scroll.scrollTop };
    const interrupted = message => {
     if (allowPartial?.()) return { done: false, offset: scroll.scrollTop, warning: message };
     throw Error(message);
    };
    if ([...main.querySelectorAll('[role="alert"],button')].some(el => /^(重试|重新试一次|Retry|Try again)$/i.test(label(el))))
     return interrupted('资料空间加载失败，未能读完此目录。');
    const pending = loading(main) || (!rows.length && !emptyText.test(main.innerText));
    const position = scroll.scrollTop;
    const state = [position, scroll.scrollHeight, rowId(rows.at(-1) || main), rows.length, pending].join('/');
    if (state !== previous) { previous = state; lastProgress = Date.now(); bottomSince = 0; }
    const atEnd = position + scroll.clientHeight >= scroll.scrollHeight - (pending ? 0 : 2);
    if (atEnd && !pending) {
     bottomSince ||= Date.now();
     if (Date.now() - Math.max(bottomSince, visibleSince) >= 750) return { done: true, offset: scroll.scrollTop };
    } else {
     bottomSince = 0;
     if (Date.now() - Math.max(lastProgress, visibleSince) > 30000)
      return interrupted('资料空间分页在前台连续 30 秒没有进展，请检查网页能否继续加载后重试。');
     if (!atEnd) {
      const loaded = loadedHeight(scroll, rows);
      const step = Math.max(scroll.clientHeight * 0.75, loaded - scroll.clientHeight * 0.25);
      scroll.scrollTop = Math.min(scroll.scrollHeight, position + Math.max(1, Math.floor(step)));
      // Fast list: only the part already read was crossed. Let the browser
      // deliver scroll/intersection callbacks before collecting more rows.
      if (loaded >= scroll.clientHeight && scroll.scrollTop > position) await changed(16, main);
      else await wait(150);
      continue;
     }
    }
    await changed(150, main);
   }
  }
  const { main, view } = await ready();
  const enabled = button => !button.disabled && button.getAttribute('aria-disabled') !== 'true';
  const buttonFor = (bar, pattern) => [...bar.querySelectorAll('button')].filter(b => pattern.test(label(b)) && enabled(b));
  const checkBox = row => row.querySelector('[role="checkbox"],input[type="checkbox"]');
  const fileName = row => row.querySelector('[role="row"][aria-label]')?.getAttribute('aria-label')
   || label(checkBox(row)).replace(/^(?:(?:选择|选中)\s*|Select\s+)/i, '')
   || row.querySelector('a[aria-label]')?.getAttribute('aria-label') || rowId(row);
  // The site's Images tab hides subfolders. Keep All selected, and use
  // the file type in the list (or the full filename on older grids).
  const isImage = (row, name) => {
   // The filename is a link (and can itself be "Image"). The first
   // metadata field outside the link precedes the date and size.
   const cell = row.querySelector('[role="gridcell"] a[href]')?.closest('[role="gridcell"]');
   const type = cell && [...cell.querySelectorAll('span')].find(span =>
    !span.children.length && !span.closest('a') && span.textContent.trim());
   return type ? /^(图像|图片|圖像|圖片|Image)$/i.test(type.textContent.trim())
    : /\.(?:png|jpe?g|webp|gif|avif|bmp|tiff?|heic|heif|svg|ico|jxl|apng)$/i.test(name);
  };
  if (action === 'scan') {
   if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw Error('每批文件数必须为 1 至 100 的整数。');
   if (selectedCount() !== 0) {
    if (!clearSelection || openDialogs().length)
     throw Error('请先在资料空间处理已有选择或对话框。');
    // A fast download can briefly disable the toolbar. Give the same tab a
    // chance to become usable before reopening and replaying the entire folder.
    const clear = () => buttonFor(toolbar(), /^(清除选择|清除所选内容|取消选择|取消全选|Clear selection|Deselect all)$/i);
    if (!await until(() => selectedCount() === 0 || clear().length === 1, 1000)) return { reopen: true };
    if (selectedCount() !== 0) {
     scope(main);
     if (openDialogs().length) throw Error('请先在资料空间处理已有对话框。');
     clear()[0].click();
     if (!await until(() => selectedCount() === 0, 1000)) return { reopen: true };
    }
   }
   const skip = new Set(ids), files = new Map(), folders = new Map();
   const cursor = await walk(main, rows => {
    for (const row of rows) {
     const id = rowId(row);
     if (skip.has(id) || files.has(id) || folders.has(id) || row.getAttribute('aria-busy') === 'true') continue;
     // Space also renders non-selectable artifacts, e.g. published sites.
     if (!id && row.getAttribute('data-library-item') === 'true' && !checkBox(row)) continue;
     if (id?.startsWith('libfile_')) {
      const name = fileName(row);
      if (imagesOnly && !isImage(row, name)) continue;
      files.set(id, { id, name });
      if (files.size === limit) return true;
     } else if (id?.startsWith('libdir_')) {
      const link = row.querySelector('a[href]');
      const url = link && new URL(link.href);
      if (url?.origin !== location.origin || url.pathname !== rootPath + '/d/' + encodeURIComponent(id))
       throw Error('无法核对资料空间子目录地址。');
      folders.set(id, { name: label(link) || id, path: url.pathname });
     } else throw Error('资料空间包含无法识别的条目类型。');
    }
   }, () => files.size > 0 || folders.size > 0);
   return { files: [...files.values()], folders: [...folders.values()], view, start: offset, ...cursor };
  }
  if (!['download', 'delete', 'check'].includes(action) || !ids.length || !ids.every(id => typeof id === 'string' && id.startsWith('libfile_')))
   throw Error('无效的文件操作。');
  if (action === 'check') {
   const wanted = new Set(ids), found = new Set();
   await walk(main, rows => {
    for (const row of rows) if (wanted.has(rowId(row))) found.add(rowId(row));
    return found.size === wanted.size;
   });
   return { found: [...found] };
  }
  const wanted = new Set(ids), selected = new Set();
  // Scrolling a large folder or waiting for the foreground can take minutes.
  // Never infer permission to confirm from a check made before those waits.
  const verifyDownloads = async () => {
   if (!trashNonce || document.hidden) return false;
   try {
    const result = await chrome.runtime.sendMessage({ type: 'library.verify-trash', nonce: trashNonce });
    return result === trashNonce && !document.hidden;
   } catch { return false; }
  };
  let userInput = false;
  const markInput = event => { if (event.isTrusted) userInput = true; };
  if (wanted.size !== ids.length || selectedCount() !== 0) throw Error('资料空间已有其他选择，请重新打开操作。');
  document.addEventListener('click', markInput, true);
  document.addEventListener('keydown', markInput, true);
  try {
   await walk(main, async rows => {
    if (userInput) throw Error('网页选择受到手动操作影响，请重新导出。');
    for (const row of rows) {
     const id = rowId(row);
     if (!wanted.has(id) || selected.has(id)) continue;
     const liveRow = row.isConnected && rowId(row) === id ? row : fileRows(main).find(item => rowId(item) === id);
     if (!liveRow) continue;
     if (imagesOnly && !isImage(liveRow, fileName(liveRow))) throw Error('文件类型已变化，已停止本批图片操作。');
     if (expectedNames && fileName(liveRow) !== expectedNames[ids.indexOf(id)])
      throw Error('文件名已变化，已停止本批图片操作。');
     const box = checkBox(liveRow);
     if (!box || box.disabled || box.getAttribute('aria-disabled') === 'true' || box.getAttribute('aria-checked') === 'true' || box.checked)
      throw Error('文件选择状态已变化，请重新导出。');
     box.click();
     await Promise.resolve();
     // Let the site's controlled checkbox commit before acting on the next item.
     const checked = () => {
      const item = liveRow.isConnected && rowId(liveRow) === id ? liveRow : fileRows(main).find(item => rowId(item) === id);
      const live = item && checkBox(item);
      return live?.getAttribute('aria-checked') === 'true' || live?.checked;
     };
     if (!await until(checked, 600)) throw Error('网页未确认文件选择。');
     if (userInput) throw Error('网页选择受到手动操作影响，请重新导出。');
     selected.add(id);
    }
    return selected.size === wanted.size;
   });
   const operation = action === 'download' ? /^(下载|Download)$/i : /^(删除|移至回收站|移到回收站|Delete|Move to trash)$/i;
   if (selected.size === wanted.size) {
    await until(() => userInput || selectedCount() === wanted.size, 1000);
    // Wait for a busy button, but split immediately if bulk download is absent.
    if (action === 'download') await until(() => {
     const bar = toolbar();
     const button = bar && [...bar.querySelectorAll('button')].find(b => operation.test(label(b)));
     return userInput || !button || enabled(button);
    }, 1000);
   }
   // Let scanning and selection use the interval between download bursts.
   // Wait only for the remainder in the foreground tab, then recheck the selection.
   const delay = downloadAfter - Date.now();
   if (action === 'download' && delay > 0) await wait(delay);
   await waitForForeground();
   const verified = action !== 'delete' || await verifyDownloads();
   scope(getMain());
   if (userInput || getMain() !== main || selected.size !== wanted.size || selectedCount() !== wanted.size)
    throw Error('网页选择数量与清单不一致。目标 ' + wanted.size + ' 个，找到 ' + selected.size + ' 个，工具栏显示 ' + selectedCount() + ' 个。');
   if (!verified) return { unverified: true };
   const bar = toolbar();
   const buttons = buttonFor(bar, operation);
   if (!buttons.length && ids.length > 1 && action === 'download') return { split: true };
   if (buttons.length !== 1 || openDialogs().length)
    throw Error('网页没有可用的操作按钮，或有待处理的对话框。');
   if (action === 'download' && trace) {
    // Observe the native page's programmatic file links only within this selection.
    // URL fragments survive in DownloadItem.url and are never sent to the file server.
    const names = new Map(trace.names.map((name, index) => [name, index]));
    const seen = new Set();
    let ambiguous = names.size !== ids.length || names.has('');
    let progressAt = Date.now();
    const tagLink = event => {
     const link = event.target?.closest?.('a[download]');
     if (!link || event.isTrusted || ambiguous || userInput) return;
     const index = names.get(link.download);
     const url = new URL(link.href, location.href);
     if (index === undefined || seen.has(index) || url.hash ||
      !(url.protocol === 'https:' || (url.protocol === 'blob:' && url.origin === location.origin))) {
      ambiguous = true;
      return;
     }
     url.hash = trace.marker + '-' + index;
     link.href = url.href;
     seen.add(index);
     progressAt = Date.now();
    };
    document.addEventListener('click', tagLink, true);
    try {
     clicked = true;
     buttons[0].click();
     while (!ambiguous && !userInput && seen.size < ids.length && Date.now() - progressAt < 60000) {
      checkOwner();
      await changed();
     }
     checkOwner();
     return { requested: ids.length, traced: !ambiguous && !userInput && seen.size === ids.length };
    } finally { document.removeEventListener('click', tagLink, true); }
   }
   // A persistent next-page placeholder is not an in-flight trash operation.
   const pager = action === 'delete' && view === 'list' && [...main.querySelectorAll('[role="status"][aria-busy="true"]')]
    .find(node => /^(?:正在加载资料空间|Loading (?:ChatGPT )?Space)[.…]*$/i.test(label(node)));
   clicked = true;
   buttons[0].click();
   if (action === 'delete') {
    const trashButton = dialog => {
     const heading = dialog.querySelector('h1,h2,h3,[role="heading"]') || document.getElementById(dialog.getAttribute('aria-labelledby'));
     const title = label(heading);
     const count = title.match(/^(?:删除\s*(\d+)\s*个文件|Delete\s+(\d+)\s+files?)[?？]$/i);
     const fileTitle = count ? Number(count[1] || count[2]) === wanted.size : /^(?:删除文件|Delete files?)[?？]$/i.test(title);
     const confirm = buttonFor(dialog, /^(删除|Delete|Move to trash|移至回收站)$/i);
     if (fileTitle && /将移[至到]回收站|will be moved to (?:the )?trash/i.test(dialog.innerText) && confirm.length === 1)
      return confirm[0];
    };
    const deadline = Date.now() + 5000;
    do {
     checkOwner();
     const dialogs = openDialogs();
     if (!dialogs.length) { await changed(100); continue; }
     if (dialogs.length !== 1 || userInput) break;
     const dialog = dialogs[0], confirm = trashButton(dialog);
     if (confirm) {
      const stillVerified = await verifyDownloads();
      // The page or dialog can change during the extension round trip.
      scope(main);
      const current = openDialogs();
      if (userInput || Date.now() >= deadline || getMain() !== main || selectedCount() !== wanted.size
       || current.length !== 1 || current[0] !== dialog || trashButton(dialog) !== confirm) break;
      if (!stillVerified) return { unverified: true };
      confirm.click();
      // The site clears successful selections and removes their rows after the
      // trash request. Keep the tab alive if that UI transition is still pending.
      const settleBy = Date.now() + 5000;
      while (!userInput && Date.now() < settleBy) {
       checkOwner();
       if (getMain() !== main) break;
       const remaining = fileRows(main);
       if (!openDialogs().length && selectedCount() === 0 && !loading(main, remaining.length ? pager : null)
        && (remaining.length || emptyText.test(main.innerText)) && !remaining.some(row => wanted.has(rowId(row))))
        return { requested: wanted.size, trashConfirmed: true, settled: true };
       await changed();
      }
      return { requested: wanted.size, trashConfirmed: true };
     }
     await changed(100);
    } while (!userInput && Date.now() < deadline);
    return { requested: wanted.size, trashConfirmed: false };
   }
   return { requested: wanted.size };
  } finally {
   document.removeEventListener('click', markInput, true);
   document.removeEventListener('keydown', markInput, true);
  }
 } catch (err) { return { error: err.message || String(err), beforeClick: !clicked }; }
 finally { document.removeEventListener('visibilitychange', visibilityChanged); }
}
