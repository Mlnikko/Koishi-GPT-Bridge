'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CommandRegistry } = require('../../src/commands/registry.cjs');
const { CommandPermissions } = require('../../src/core/command-permissions.cjs');

test('a command cannot be registered without declaring its permission policy', () => {
  const registry = new CommandRegistry({ readCommand: () => [] });
  assert.throws(() => registry.command('/unclassified', '尚未分配权限'), /未声明命令权限/);
});

test('denied commands neither run their handler nor fall through to generation', async () => {
  const registry = new CommandRegistry({ readCommand: () => [] });
  registry.command('/admin provider [后台:string]', '后台设置').action(() => assert.fail('denied command executed'));
  const session = { platform: 'qq', userId: 'user', stripped: { content: '/ADMIN PROVIDER gemini' } };
  assert.match(await registry.dispatch(session, () => assert.fail('denial fell through')), /需要开发 \/ 管理权限/);
});

test('management roles use the actual platform account rather than names or group roles', () => {
  const permissions = new CommandPermissions({ adminUsers: ['admin'] });
  assert.equal(permissions.isAdmin({ platform: 'qq', userId: 'admin' }), true);
  assert.equal(permissions.isAdmin({ platform: 'other', userId: 'admin' }), false);
  assert.equal(permissions.isAdmin({ platform: 'qq', userId: 'user', username: 'admin',
    event: { member: { roles: [{ id: 'owner' }] } } }), false);
});

test('management roles resolve through injected Platforms adapters without hardcoding QQ', () => {
  const { Platforms } = require('../../src/core/platforms.cjs');
  const stub = id => ({
    id, label: id, accepts: () => true, owner: s => `${id}:${s.userId}`,
    read: () => [], generationDeadline: () => Infinity, expiredMessage: () => '',
    isFresh: () => true, assertFresh() {}, render: () => '', send: async () => {},
  });
  const platforms = new Platforms([stub('telegram')]);
  const permissions = new CommandPermissions({ adminUsers: ['telegram:boss'] }, { platforms });
  assert.equal(permissions.isAdmin({ platform: 'telegram', userId: 'boss' }), true);
  assert.equal(permissions.isAdmin({ platform: 'telegram', userId: 'guest' }), false);
  assert.equal(permissions.isAdmin({ platform: 'qq', userId: 'boss' }), false);
});
