'use strict';
const { toSegments } = require('./message.cjs');
const { submissionText } = require('../../core/message.cjs');
const { ROOT_COMMANDS, KOISHI_COMMANDS } = require('../../core/command-catalog.cjs');

const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function prefixPattern(spec) {
  const candidates = [...new Set([spec.canonical, ...(spec.aliases || []), spec.name]
    .map(item => String(item || '').replace(/^\//, '').trim())
    .filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  const body = candidates.map(item => item.split(/\s+/).map(escapeRegex).join('\\s+')).join('|');
  return new RegExp(`^\\/?(?:${body})(?=\\s|$)`, 'i');
}

function normalizeToCanonical(raw, spec) {
  const trimmed = String(raw || '').trim();
  const rest = trimmed.replace(prefixPattern(spec), '').trim();
  return rest ? `${spec.canonical} ${rest}` : spec.canonical;
}

/**
 * Registers Bridge's commands natively onto Koishi Commander with zero access
 * to private Commander internals. Bare words without a leading `/` yield via
 * `argv.next()` so ordinary chat (e.g. "chat with me") still reaches the web AI
 * even when Koishi enables an empty prefix `""`.
 */
function registerKoishiCommands(scope, commands) {
  for (const spec of KOISHI_COMMANDS) {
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

module.exports = { registerKoishiCommands, ROOT_COMMANDS, KOISHI_COMMANDS };
