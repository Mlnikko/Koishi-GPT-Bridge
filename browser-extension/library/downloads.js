'use strict';

const libraryDownloadId = id => Number.isSafeInteger(id) && id >= 0;
const libraryDownloadSaved = item => item.state === 'complete' && item.exists === true && !item.error
 && item.fileSize !== 0 && item.bytesReceived !== 0
 && !/^(?:text\/|application\/(?:json|problem\+json|xml|xhtml\+xml|zip|pdf)\b)/i.test(item.mime || '');
const libraryDownloadsByMarker = marker => chrome.downloads.search({ urlRegex: '#' + marker + '-[0-9]+$', limit: 0 });
const missingDownloadWaitMs = 10000;
const activeDownloadIdleMs = 120000;

function libraryDownloadIndex(item, marker, count) {
 const hash = new URL(item.url).hash;
 const index = Number(hash.slice(marker.length + 2));
 return Number.isInteger(index) && index >= 0 && index < count && hash === '#' + marker + '-' + index ? index : -1;
}

// Both the live verifier and a later export require a one-to-one mapping
// from the original selection order to completed local downloads.
function libraryDownloadSnapshot(items, marker, count, tracked = new Set()) {
 const byIndex = new Map();
 let saved = 0;
 tracked.clear();
 for (const item of items) {
  const index = libraryDownloadIndex(item, marker, count);
  if (index < 0 || byIndex.has(index) || !libraryDownloadId(item.id) || tracked.has(item.id) ||
   item.state === 'interrupted' || item.error || item.state === 'complete' && !libraryDownloadSaved(item)) return null;
  byIndex.set(index, item.id);
  tracked.add(item.id);
  if (item.state === 'complete') saved++;
 }
 const ids = saved === count ? Array.from({ length: count }, (_, i) => byIndex.get(i)) : null;
 return { ids, saved };
}

// Recovery never waits for an old request or matches a file by its name.
async function verifiedLibraryDownloads(batch, onActive, onUnknown) {
 try {
  const { files, marker, downloadIds: ids } = batch;
  if (!Array.isArray(files) || !files.length ||
   marker != null && (typeof marker !== 'string' || !/^[\w-]+$/.test(marker))) return null;
  if (ids == null) {
   if (!marker) return null;
   const items = await libraryDownloadsByMarker(marker);
   if (items.some(item => item.state === 'in_progress' && libraryDownloadIndex(item, marker, files.length) >= 0)) {
    onActive?.();
    return null;
   }
   return libraryDownloadSnapshot(items, marker, files.length)?.ids ?? null;
  }
  if (!Array.isArray(ids) || ids.length !== files.length || new Set(ids).size !== ids.length ||
   !ids.every(libraryDownloadId)) return null;

  // Bound the number of simultaneous searches even for large historical batches.
  // A missing file must not hide an active transfer later in the batch.
  let saved = true;
  for (let start = 0; start < ids.length; start += 8) {
   const results = await Promise.all(ids.slice(start, start + 8).map(id => chrome.downloads.search({ id })));
   for (const [offset, matches] of results.entries()) {
    const index = start + offset;
    if (matches.length !== 1) saved = false;
    for (const item of matches) {
     if (item.id !== ids[index] || marker && libraryDownloadIndex(item, marker, files.length) !== index) {
      saved = false;
      continue;
     }
     if (item.state === 'in_progress') {
      onActive?.();
      return null;
     }
     if (!libraryDownloadSaved(item)) saved = false;
    }
   }
  }
  return saved ? ids.slice() : null;
 } catch {
  onUnknown?.();
  return null;
 }
}

// Chrome can report a removal after a search has already returned. Keep that
// veto across navigation, selection and the final confirmation dialog.
async function withTrashVerification(proofs, run) {
 const watched = new Set([...proofs.values()].flat());
 const { onChanged, onErased } = chrome.downloads || {};
 const { onRemoved } = chrome.permissions;
 let invalid = false;
 const erased = id => { if (watched.has(id)) invalid = true; };
 const changed = delta => {
  if (delta.exists?.current === false || delta.error?.current || delta.state && delta.state.current !== 'complete') erased(delta.id);
 };
 const revoked = change => { if (change.permissions?.includes('downloads')) invalid = true; };
 const verify = async () => {
  if (invalid || !watched.size) return false;
  try {
   if (!await chrome.permissions.contains({ permissions: ['downloads'] })) return false;
   for (const [batch, ids] of proofs) {
    const current = await verifiedLibraryDownloads(batch.marker ? { files: batch.files, marker: batch.marker } : batch);
    if (!current || current.length !== ids.length || current.some((id, i) => id !== ids[i])) return false;
   }
   return !invalid;
  } catch { return false; }
 };
 try {
  onChanged?.addListener(changed);
  onErased?.addListener(erased);
  onRemoved?.addListener(revoked);
  return await run(verify);
 } finally {
  onChanged?.removeListener(changed);
  onErased?.removeListener(erased);
  onRemoved?.removeListener(revoked);
 }
}

// Events only wake the verifier. Every decision uses a fresh browser search
// for the exact markers minted by this selection, including after fast events.
async function completedLibraryDownloads(marker, count, onProgress, onMissing) {
 const { onCreated, onChanged } = chrome.downloads;
 const tracked = new Set();
 let wake, dirty, lastChange = Date.now(), previous, lastSaved, lastMissing;
 const notify = () => { dirty = true; wake?.(); };
 const created = item => { if (item.url?.includes('#' + marker + '-')) notify(); };
 const changed = delta => {
  if ((tracked.size < count || tracked.has(delta.id)) && (delta.state || delta.error || delta.exists)) notify();
 };
 try {
  onCreated?.addListener(created);
  onChanged?.addListener(changed);
  for (;;) {
   dirty = false;
   const items = await libraryDownloadsByMarker(marker);
   const snapshot = libraryDownloadSnapshot(items, marker, count, tracked);
   if (!snapshot) return null;
   if (!dirty && snapshot.ids) return snapshot.ids;

   const { saved } = snapshot;
   const active = items.length - saved, missing = count - items.length;
   if (!dirty && (saved !== lastSaved || missing !== lastMissing)) {
    onProgress?.({ saved, active, missing });
    lastSaved = saved;
    lastMissing = missing;
   }
   // All links were already clicked. A missing record with no transfer in
   // flight only needs a short grace period. Slow transfers can keep going.
   const progress = items.map(item => [item.id, item.state, item.bytesReceived].join('/')).sort().join(',');
   if (progress !== previous) { previous = progress; lastChange = Date.now(); }
   const remaining = (active ? activeDownloadIdleMs : missingDownloadWaitMs) - (Date.now() - lastChange);
   if (remaining <= 0) {
    if (!active && missing) onMissing?.(missing);
    return null;
   }
   if (dirty) continue; // A change arrived while search was in flight.
   await new Promise(resolve => {
    const timer = setTimeout(resolve, Math.min(750, remaining));
    wake = () => { clearTimeout(timer); resolve(); };
   });
   wake = null;
  }
 } finally {
  onChanged?.removeListener(changed);
  onCreated?.removeListener(created);
 }
}
