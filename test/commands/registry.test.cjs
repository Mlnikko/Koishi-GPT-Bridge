'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { CommandRegistry } = require('../../src/commands/registry.cjs');
const { CommandPermissions } = require('../../src/core/command-permissions.cjs');

function fixture(config = { commandPermissions: false }) {
  const registry = new CommandRegistry({ readCommand: () => [], permissions: new CommandPermissions(config) });
  for (const definition of ['/chat [编号:string]', '/chat new [名称:text]', '/chat rename [名称:text]', '/chat close [编号:string]',
    '/task [编号:string]', '/task stop [编号:string]', '/task retry [编号:string]', '/notify [on|off:string]',
    '/admin', '/admin provider [后台:string]', '/admin webmodel [名称:text]', '/admin reasoning [程度:string]', '/skill [名称:text]']) {
    const argStart = definition.indexOf('[');
    const action = (argStart < 0 ? definition : definition.slice(0, argStart)).trim();
    registry.command(definition, action).action((_context, value) => ({ action, value }));
  }
  const dispatch = (text, extra = {}) => registry.dispatch({ platform: 'qq', userId: 'user', isDirect: true,
    stripped: { content: text }, ...extra }, () => assert.fail('slash command reached generation'));
  return { dispatch };
}

test('subcommands route before roots, normalize path whitespace and preserve the remaining value', async () => {
  const { dispatch } = fixture();
  for (const [text, action, value] of [
    [' /CHAT\tNEW\t工作  话题 ', '/chat new', '工作  话题'],
    ['/chat.new 独立话题', '/chat new', '独立话题'],
    ['/chat.new', '/chat new', undefined],
    ['/chat use abc123', '/chat', 'abc123'], ['/chat abc123', '/chat', 'abc123'],
    ['/chat rename 名称 with 空格', '/chat rename', '名称 with 空格'],
    ['/chat close abc123', '/chat close', 'abc123'],
    ['/task', '/task', undefined],
    ['/task stop abc123', '/task stop', 'abc123'], ['/task.stop abc123', '/task stop', 'abc123'],
    ['/task retry', '/task retry', undefined], ['/task.retry abc123', '/task retry', 'abc123'],
    ['/notify off', '/notify', 'off'],
    ['/ADMIN\tPROVIDER gemini', '/admin provider', 'gemini'],
    ['/admin webmodel 4 Hydrogen', '/admin webmodel', '4 Hydrogen'],
    ['/skill summarize-text', '/skill', 'summarize-text'],
  ]) assert.deepEqual(await dispatch(text), { action, value }, text);
});

test('required arguments, scalar values and unknown legacy aliases reject malformed input locally', async () => {
  const { dispatch } = fixture();
  for (const [text, usage] of [
    ['/chat use', '/chat use 编号'], ['/chat use one two', '/chat use 编号'],
    ['/task stop one two', '/task stop [编号]'],
    ['/notify off extra', '/notify [on|off]'], ['/admin unknown', '/admin'],
  ]) assert.equal(await dispatch(text), '用法：' + usage, text);
  for (const legacy of ['/notacommand value', '/backend web', '/new topic', '/logs on', '/status']) {
    assert.match(await dispatch(legacy), /没有这个命令/, legacy);
  }
});

test('canonical routes authorize actions before executing handlers', async () => {
  const { dispatch } = fixture({ commandPermissions: true, adminUsers: ['manager'], groupChatShared: true });
  for (const text of ['/admin provider gemini', '/admin reasoning high', '/admin webmodel Hydrogen', '/admin']) {
    assert.match(await dispatch(text), /需要开发 \/ 管理权限/, text);
  }
  for (const text of ['/chat new', '/chat id', '/chat use id', '/chat rename 名称',
    '/chat close', '/task stop'])
    assert.match(await dispatch(text, { isDirect: false }), /共享会话.*需要开发 \/ 管理权限/, text);
  assert.deepEqual(await dispatch('/chat', { isDirect: false }), { action: '/chat', value: undefined });
  assert.deepEqual(await dispatch('/task retry id', { isDirect: false }), { action: '/task retry', value: 'id' });
  assert.deepEqual(await dispatch('/admin provider gemini', { userId: 'manager' }), { action: '/admin provider', value: 'gemini' });
});

test('dispatch forwards bare text to next(), runs owned routes, and reports unknown slash commands', async () => {
  const registry = new CommandRegistry({
    readCommand: () => [],
    permissions: new CommandPermissions({ commandPermissions: false }),
  });
  registry.command('/task [编号:string]', '/task').action((_context, value) => ({ action: '/task', value }));

  let passed = 0;
  const run = text => registry.dispatch(
    { platform: 'qq', userId: 'user', isDirect: true, stripped: { content: text } },
    () => { passed++; return 'koishi-next'; },
  );

  assert.equal(registry.owns({ platform: 'qq', userId: 'user', isDirect: true }, '/task'), true);
  assert.equal(registry.owns({ platform: 'qq', userId: 'user', isDirect: true }, '/unknowncmd'), false);
  assert.deepEqual(await run('/task'), { action: '/task', value: undefined });
  assert.equal(await run('task'), 'koishi-next');
  assert.equal(await run('hello world'), 'koishi-next');
  assert.equal(passed, 2);
  assert.match(await run('/unknowncmd'), /没有这个命令：\/unknowncmd/);
});
