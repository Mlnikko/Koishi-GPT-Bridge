'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { writeJson } = require('./state.cjs');

const DAY = 86400000;
const RETRY = 300000;
const MAX_WIKI_BYTES = 10 * 1024 * 1024;

async function readCappedText(response, maxBytes = MAX_WIKI_BYTES) {
  const declared = Number(response.headers?.get?.('content-length') || 0);
  if (declared > maxBytes) {
    try { await response.body?.cancel?.(); } catch {}
    throw Error('Wiki 响应体超过上限');
  }
  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) throw Error('Wiki 响应体超过上限');
    return text;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body) {
    const buf = Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      try { await response.body?.cancel?.(); } catch {}
      throw Error('Wiki 响应体超过上限');
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString('utf8');
}
const wikiSources = new Map([
  ['东方 Project', { id: 'touhou', url: 'https://thbwiki.cc/官方角色列表', minimum: 150,
    names: /<a\b[^>]*\bclass="chara-cnname"[^>]*>([^<]+)<\/a>/g }],
  ['明日方舟', { id: 'arknights', url: 'https://prts.wiki/w/干员一览', minimum: 350,
    names: /<div\s+data-zh="([^"]+)"\s+data-profession="[^"]+"\s+data-rarity="\d+"/g }],
  ['碧蓝航线', { id: 'azur-lane', url: 'https://wiki.biligame.com/blhx/舰船图鉴', minimum: 800,
    names: /<span class="jntj-4"><a [^>]+>([^<]+)/g }],
  ['碧蓝档案', { id: 'blue-archive', url: 'https://gagether.wiki/zh/games/bluearchive/characters?region=jp', minimum: 200,
    names: /<span class="roster-name-text">([^<]+)<\/span>/g, total: /(\d+)<!-- -->\s*\/\s*<!-- -->(\d+)/ }],
  ['原神', { id: 'genshin', url: 'https://wiki.biligame.com/ys/角色筛选', minimum: 100,
    names: /<tr\b[^>]*\bdata-param1="\d星"[^>]*>\s*<td><a href="\/ys\/[^"]+" title="([^"]+)"/g }],
  ['绝区零', { id: 'zenless', url: 'https://wiki.biligame.com/zzz/角色图鉴', minimum: 50,
    names: /<div class="role-box divsort"[^>]*>\s*<a href="\/zzz\/[^"]+" title="([^"]+)"/g }],
]);

const entities = { amp: '&', apos: "'", quot: '"', nbsp: ' ', lt: '<', gt: '>' };
const validName = name => typeof name === 'string' && name.length > 0 && name.length <= 100
  && !/[<>\u0000-\u001f\u007f]/u.test(name);

function decodeName(value) {
  return value.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (entity, code) => {
    if (Object.hasOwn(entities, code)) return entities[code];
    if (!code.startsWith('#')) return entity;
    const hex = code[1].toLowerCase() === 'x';
    const point = parseInt(code.slice(hex ? 2 : 1), hex ? 16 : 10);
    return point <= 0x10ffff ? String.fromCodePoint(point) : entity;
  }).trim();
}

function parseRoster(work, html) {
  const source = wikiSources.get(work);
  const entries = [...html.matchAll(source.names)].map(([, name]) => decodeName(name));
  const total = source.total?.exec(html);
  const names = [...new Set(entries)];
  if (names.length < source.minimum || !names.every(validName)
    || (total && (Number(total[1]) !== entries.length || total[1] !== total[2])))
    throw Error('Wiki 返回的角色名录不完整');
  return names;
}

function createWikiRoster(root, logger, { request = fetch, now = Date.now } = {}) {
  const states = new Map();
  function stateFor(work, source) {
    if (states.has(work)) return states.get(work);
    const file = path.join(root, 'coser-wiki', source.id + '.json');
    const state = { file, lastAttempt: -Infinity };
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved.source === source.url && Number.isFinite(saved.fetchedAt)
        && Array.isArray(saved.names) && saved.names.length >= source.minimum && saved.names.every(validName)) {
        state.names = saved.names;
        state.fetchedAt = saved.fetchedAt;
      }
    } catch { /* A missing or invalid cache is refreshed on the next draw. */ }
    states.set(work, state);
    return state;
  }

  async function refresh(work, source, state) {
    const response = await request(source.url, { signal: AbortSignal.timeout(8000), redirect: 'error' });
    if (!response.ok) {
      try { await response.body?.cancel?.(); } catch {}
      throw Error('Wiki HTTP ' + response.status);
    }
    const names = parseRoster(work, await readCappedText(response));
    if (state.names && names.length < state.names.length * 0.85) throw Error('Wiki 名录条数异常下降');
    const fetchedAt = now();
    Object.assign(state, { names, fetchedAt });
    try { writeJson(state.file, { source: source.url, fetchedAt, names }); }
    catch { logger.warn(`《${work}》的 Wiki 名单已更新，本机缓存写入失败。`); }
    return names;
  }

  return async function load(work) {
    const source = wikiSources.get(work);
    const state = stateFor(work, source);
    const time = now();
    if (state.names && time - state.fetchedAt < DAY) return state.names;
    if (!state.pending && time - state.lastAttempt >= RETRY) {
      state.lastAttempt = time;
      state.pending = refresh(work, source, state)
        .catch(() => { logger.warn(`《${work}》的 Wiki 角色名录暂时无法刷新。`); })
        .finally(() => { delete state.pending; });
    }
    const names = state.names || await state.pending;
    if (!names) throw Error(`《${work}》的 Wiki 角色名录暂时不可用，请稍后再试。`);
    return names;
  };
}

module.exports = { createWikiRoster, parseRoster, wikiSources };
