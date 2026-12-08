'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { resolveDataDir } = require('../../src/core/data-paths.cjs');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-paths-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, baseDir: path.join(root, 'instance'), packageRoot: path.join(root, 'package') };
}

test('fresh installs use the instance data/chatgpt-bridge directory without creating package state', t => {
  const input = fixture(t);
  assert.deepEqual(resolveDataDir(input), { dataDir: path.join(input.baseDir, 'data', 'chatgpt-bridge') });
  assert.deepEqual(fs.readdirSync(input.root), []);
});

test('relative and absolute dataDir values resolve cleanly and reject malformed paths', t => {
  const input = fixture(t);
  assert.deepEqual(resolveDataDir({ ...input, dataDir: 'data/custom' }), { dataDir: path.join(input.baseDir, 'data', 'custom') });
  const abs = path.join(input.root, 'external-data');
  assert.deepEqual(resolveDataDir({ ...input, dataDir: abs }), { dataDir: abs });
  for (const dataDir of ['', '  ', {}, 'invalid\0path']) assert.throws(() => resolveDataDir({ ...input, dataDir }), /dataDir/);
});
