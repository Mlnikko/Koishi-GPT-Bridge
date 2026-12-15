'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { Conversations, FORMAT_VERSION } = require('../src/core/conversations.cjs');

// Synthetic history only. Compare the former scan with the real indexed API;
// verify identical answers and report timing without unstable pass thresholds.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'conversations-benchmark-'));
try {
  const items = Array.from({ length: 10000 }, (_, index) => ({
    id: index.toString(16).padStart(8, '0'), owner: 'user' + Math.floor(index / 20),
    chat: 'qq:room', name: 'topic ' + index, createdAt: index, mode: 'chat',
    contexts: { chat: {} }, closed: index % 4 !== 0,
  }));
  const current = Object.fromEntries(items.filter(item => !item.closed)
    .map(item => [JSON.stringify([item.owner, item.chat]), item.id]));
  const file = path.join(root, 'conversations.json');
  fs.writeFileSync(file, JSON.stringify({ version: FORMAT_VERSION, items, current }));
  const chats = new Conversations(file), targets = chats.data.items.filter(item => !item.closed);
  const scan = (owner, chat) => chats.data.items.filter(item => item.owner === owner && item.chat === chat && !item.closed);
  function measure(query) {
    let checksum = 0;
    const samples = [];
    for (let sample = 0; sample < 7; sample++) {
      const started = performance.now();
      for (let index = 0; index < 1000; index++) checksum += query(targets[index % targets.length]).id.charCodeAt(7);
      if (sample >= 2) samples.push(performance.now() - started);
    }
    return { medianMs: +samples.sort((a, b) => a - b)[2].toFixed(3), checksum };
  }
  const comparisons = [
    ['按会话编号查询', item => scan(item.owner, item.chat).find(value => value.id === item.id),
      item => chats.get(item.id, item.owner, item.chat)],
    ['当前会话查询', item => scan(item.owner, item.chat).find(value => value.id === current[chats.key(item.owner, item.chat)]),
      item => chats.current(item.owner, item.chat)],
    ['打开的会话列表', item => scan(item.owner, item.chat).at(-1),
      item => chats.list(item.owner, item.chat).at(-1)],
  ].map(([name, before, after]) => {
    for (const target of targets) {
      if (before(target) !== after(target)) throw Error('lookup results changed: ' + name);
    }
    const previous = measure(before), indexed = measure(after);
    if (previous.checksum !== indexed.checksum) throw Error('benchmark results changed: ' + name);
    return { name, beforeMs: previous.medianMs, afterMs: indexed.medianMs };
  });
  console.log(JSON.stringify({ conversations: items.length, openConversations: targets.length,
    queriesPerSample: 1000, measuredSamples: 5, comparisons }, null, 2));
} finally { fs.rmSync(root, { recursive: true, force: true }); }
