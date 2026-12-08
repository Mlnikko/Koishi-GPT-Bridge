'use strict';
const { toSegments } = require('./message.cjs');
const { submissionText } = require('../../core/message.cjs');

const ROOT_COMMANDS = Object.freeze([
  { name: 'bridge.help', definition: 'bridge.help [topic:text]', aliases: ['/bridge.help', '/bhelp', '/help'], description: '查看 Koishi AI Chat Bridge 帮助', canonical: '/help' },
  { name: 'chat', definition: 'chat [rest:text]', aliases: ['/chat'], description: '查看、新建、切换、重命名或关闭网页话题', canonical: '/chat' },
  { name: 'mode', definition: 'mode [rest:text]', aliases: ['/mode'], description: '切换聊天或工作模式', canonical: '/mode' },
  { name: 'task', definition: 'task [rest:text]', aliases: ['/task'], description: '查询、停止或重发网页任务', canonical: '/task' },
  { name: 'skill', definition: 'skill [rest:text]', aliases: ['/skill'], description: '管理工作模式原生 @技能', canonical: '/skill' },
  { name: 'notify', definition: 'notify [rest:text]', aliases: ['/notify'], description: '开关过程通知（on / off）', canonical: '/notify' },
  { name: 'admin', definition: 'admin [rest:text]', aliases: ['/admin'], description: '管理网页后台、网页模型与推理程度', canonical: '/admin' },
]);

function normalizeToCanonical(raw, spec) {
  const trimmed = String(raw || '').trim();
  const rest = trimmed.replace(/^\/?[a-z0-9._-]+/i, '').trim();
  return rest ? `${spec.canonical} ${rest}` : spec.canonical;
}

/**
 * Registers Bridge's commands natively onto Koishi Commander with zero access
 * to private Commander internals. Bare words without a leading `/` yield via
 * `argv.next()` so ordinary chat (e.g. "chat with me") still reaches the web AI
 * even when Koishi enables an empty prefix `""`.
 */
function registerKoishiCommands(scope, commands) {
  for (const spec of ROOT_COMMANDS) {
    const cmd = scope.command(spec.definition, spec.description, { checkUnknown: false, checkArgCount: false });
    if (typeof cmd.alias === 'function') cmd.alias(...spec.aliases);
    cmd.action(async (argv, ...positional) => {
      const session = argv?.session;
      if (!session) return;
      const segments = toSegments(session.elements);
      if (segments.some(segment => segment.type === 'image')) {
        return argv.next ? argv.next() : undefined;
      }
      const fallbackText = [spec.canonical, ...positional.filter(v => v != null && v !== '')].join(' ').trim();
      const raw = (session.stripped?.content ?? submissionText(segments) ?? fallbackText).trim();
      const effectiveRaw = raw || fallbackText;
      if (argv.next && !effectiveRaw.startsWith('/')) {
        return argv.next();
      }
      return commands.execute(session, normalizeToCanonical(effectiveRaw, spec));
    });
  }
}

module.exports = { registerKoishiCommands, ROOT_COMMANDS };
