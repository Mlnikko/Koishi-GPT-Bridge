'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CommandRegistry } = require('../../src/commands/registry.cjs');
const { CommandPermissions } = require('../../src/core/command-permissions.cjs');

function fixture(config = { commandPermissions: false }) {
  const registry = new CommandRegistry({ readCommand: () => [], permissions: new CommandPermissions(config) });
  for (const definition of ['/chat [编号:string]', '/new [名称:text]', '/rename [名称:text]', '/close [编号:string]',
    '/status [编号:string]', '/stop [编号:string]', '/retry [编号:string]', '/logs [on|off:string]',
    '/admin', '/provider [后台:string]', '/model [编号:text]', '/webmodel [名称:text]', '/reasoning [程度:string]', '/preset [名称:text]']) {
    const action = definition.split(' ')[0];
    registry.command(definition, action).action((_context, value) => ({ action, value }));
  }
  const dispatch = (text, extra = {}) => registry.dispatch({ platform: 'qq', userId: 'user', isDirect: true,
    stripped: { content: text }, ...extra }, () => assert.fail('slash command reached generation'));
  return { dispatch };
}

test('subcommands route before roots, normalize path whitespace and preserve the remaining value', async () => {
  const { dispatch } = fixture();
  for (const [text, action, value] of [
    [' /CHAT\tNEW\t工作  话题 ', '/new', '工作  话题'],
    ['/chat use abc123', '/chat', 'abc123'], ['/chat abc123', '/chat', 'abc123'],
    ['/chat rename 名称 with 空格', '/rename', '名称 with 空格'],
    ['/chat close abc123', '/close', 'abc123'], ['/chat list', '/chat', undefined],
    ['/task', '/status', undefined], ['/TASK\tSTATUS abc123', '/status', 'abc123'],
    ['/task stop abc123', '/stop', 'abc123'], ['/task retry', '/retry', undefined],
    ['/notify off', '/logs', 'off'], ['/logs on', '/logs', 'on'],
    ['/ADMIN\tPROVIDER gemini', '/provider', 'gemini'], ['/admin model local/model', '/model', 'local/model'],
    ['/admin webmodel 4 Hydrogen', '/webmodel', '4 Hydrogen'],
  ]) assert.deepEqual(await dispatch(text), { action, value }, text);
  const body = 'create 多字 名称\n保留  两个空格\n/new /stop /reasoning high\n第三行';
  assert.deepEqual(await dispatch('/preset ' + body), { action: '/preset', value: body });
});

test('required arguments, list-only routes and scalar values reject malformed input locally', async () => {
  const { dispatch } = fixture();
  for (const [text, usage] of [
    ['/chat use', '/chat use 编号'], ['/chat use one two', '/chat use 编号'],
    ['/chat list extra', '/chat'], ['/task stop one two', '/task stop [编号]'],
    ['/notify off extra', '/notify [on|off]'], ['/admin unknown', '/admin'],
  ]) assert.equal(await dispatch(text), '用法：' + usage, text);
  assert.match(await dispatch('/notacommand value'), /没有这个命令/);
});

test('canonical and compatibility routes authorize the same actions before executing handlers', async () => {
  const { dispatch } = fixture({ commandPermissions: true, adminUsers: ['manager'], groupChatShared: true });
  for (const text of ['/provider gemini', '/admin provider gemini', '/model id', '/admin model id',
    '/reasoning high', '/admin reasoning high', '/admin webmodel Hydrogen', '/webmodel Hydrogen', '/admin']) {
    assert.match(await dispatch(text), /需要开发 \/ 管理权限/, text);
  }
  for (const text of ['/new', '/chat new', '/chat id', '/chat use id', '/rename 名称', '/chat rename 名称',
    '/close', '/chat close', '/stop', '/task stop'])
    assert.match(await dispatch(text, { isDirect: false }), /共享会话.*需要开发 \/ 管理权限/, text);
  assert.deepEqual(await dispatch('/chat list', { isDirect: false }), { action: '/chat', value: undefined });
  assert.deepEqual(await dispatch('/task retry id', { isDirect: false }), { action: '/retry', value: 'id' });
  assert.deepEqual(await dispatch('/admin provider gemini', { userId: 'manager' }), { action: '/provider', value: 'gemini' });
});

test('unknown slash commands pass through to Koishi when registered by another plugin while Bridge keeps owned routes', async () => {
  const external = new Set(['/danbooru', '/anime', '/status']);
  const registry = new CommandRegistry({
    readCommand: () => [],
    permissions: new CommandPermissions({ commandPermissions: false }),
    isExternalCommand: (_session, text) => external.has(text.split(/\s+/, 1)[0].toLowerCase()),
  });
  registry.command('/status [编号:string]', '/status').action((_context, value) => ({ action: '/status', value }));

  let passed = 0;
  const run = text => registry.dispatch(
    { platform: 'qq', userId: 'user', isDirect: true, stripped: { content: text } },
    () => { passed++; return 'koishi-next'; },
  );

  assert.deepEqual(await run('/status'), { action: '/status', value: undefined });
  assert.equal(await run('/danbooru --help'), 'koishi-next');
  assert.equal(await run('/ANIME hatsune_miku'), 'koishi-next');
  assert.equal(passed, 2);
  assert.match(await run('/unknowncmd'), /没有这个命令：\/unknowncmd/);
});
