'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { App } = require('koishi');
const plugin = require('..');

test('Coser alone registers with the optional bridge and unregisters on disposal', async t => {
  const app = new App();
  t.after(() => app.stop());
  const commands = new Map();
  let draw = app.plugin(plugin, {});
  await app.start();
  app.plugin(ctx => ctx.set('chatgptBridge', { dataDir: process.cwd(), registerImageCommand(spec) {
    commands.set(spec.name, spec);
    return () => commands.delete(spec.name);
  } }));
  await app.lifecycle.flush();
  assert.deepEqual([...commands.keys()], ['/coser']);
  assert.equal(commands.get('/coser').buttonId, 'bridge_daily_coser');
  await draw.dispose();
  assert.equal(commands.size, 0);
  draw = app.plugin(plugin, { enableCoser: false });
  await app.lifecycle.flush();
  assert.equal(commands.size, 0);
  await draw.dispose();
});
