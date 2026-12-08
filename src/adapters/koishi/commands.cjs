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
 * Checks whether leading command text matches a command registered in Koishi's
 * Commander by another plugin (via an explicit alias or any active prefix,
 * including empty-prefix commands when direct or mentioned), without hardcoding
 * any sibling plugin names inside Bridge.
 */
function isRegisteredKoishiCommand(ctx, session, text) {
  const commander = ctx?.$commander;
  if (!commander || typeof text !== 'string') return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  const firstToken = /^(\S+)/.exec(trimmed)?.[1];
  if (!firstToken) return false;

  if (firstToken.startsWith('/')) {
    if (resolveCommand(commander, firstToken)) return true;
    if (session?.stripped?.prefix === '/' || resolvePrefixes(commander, session).includes('/')) {
      return resolveCommand(commander, firstToken.slice(1));
    }
    return false;
  }

  const prefixes = resolvePrefixes(commander, session);
  const activePrefix = session?.stripped?.prefix;
  if (typeof activePrefix === 'string' && activePrefix && trimmed.startsWith(activePrefix)) {
    const candidate = trimmed.slice(activePrefix.length).split(/\s+/)[0];
    if (resolveCommand(commander, candidate)) return true;
  }
  for (const prefix of prefixes) {
    if (prefix) {
      if (trimmed.startsWith(prefix)) {
        const candidate = trimmed.slice(prefix.length).split(/\s+/)[0];
        if (resolveCommand(commander, candidate)) return true;
      }
    } else if (session?.isDirect || session?.stripped?.appel) {
      if (resolveCommand(commander, firstToken)) return true;
    }
  }
  if (activePrefix === '' && (session?.isDirect || session?.stripped?.appel)) {
    if (resolveCommand(commander, firstToken)) return true;
  }
  return false;
}

module.exports = { isRegisteredKoishiCommand };
