'use strict';

function resolveCommand(commander, name) {
  if (!name) return false;
  return Boolean(
    commander.get?.(name)
    || commander.get?.(name.toLowerCase())
    || commander.resolve?.(name),
  );
}

function resolvePrefixes(commander, session) {
  if (typeof commander._resolvePrefixes !== 'function' || typeof session?.resolve !== 'function') return [];
  try { return commander._resolvePrefixes(session) || []; }
  catch { return []; }
}

/**
 * Checks whether a leading slash token matches a command registered in Koishi's
 * Commander by another plugin (via an explicit `/name` alias or an active `/`
 * prefix), without hardcoding any sibling plugin names inside Bridge.
 */
function isRegisteredKoishiCommand(ctx, session, text) {
  const commander = ctx?.$commander;
  if (!commander || typeof text !== 'string') return false;
  const match = /^(\/\S+)/.exec(text.trim());
  if (!match) return false;
  const token = match[1];
  if (resolveCommand(commander, token)) return true;
  if (session?.stripped?.prefix === '/' || resolvePrefixes(commander, session).includes('/')) {
    return resolveCommand(commander, token.slice(1));
  }
  return false;
}

module.exports = { isRegisteredKoishiCommand };
