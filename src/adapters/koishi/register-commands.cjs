'use strict';
const { Argv } = require('koishi');
const { ROOT_COMMANDS, KOISHI_COMMANDS } = require('../../core/command-catalog.cjs');

const names = new Set(KOISHI_COMMANDS.map(spec => spec.name));

// Koishi reuses commands with the same name, including their aliases and
// validation settings. Own one namespace and resolve short names per message.
function commandRouting(scope) {
  const get = name => scope.$commander?.get(name);
  const occupied = name => get(name) || get('/' + name);
  const namespace = ['bridge', 'chatgpt-bridge'].find(root =>
    !occupied(root) && !KOISHI_COMMANDS.some(spec => occupied(root + '.' + spec.name)));
  if (!namespace) throw Error('bridge 和 chatgpt-bridge 命令均被占用，请检查 Koishi 指令配置');
  const qualify = name => namespace + '.' + name;
  const taken = name => occupied(name.split('.')[0]) || occupied(name);

  scope.before?.('parse', (content, session) => {
    if (!scope.filter(session)) return;
    const token = content.split(/\s/, 1)[0];
    const slash = token.startsWith('/');
    if (!slash && !session.stripped?.prefix) return;
    const name = token.slice(slash ? 1 : 0).toLowerCase();
    if (!names.has(name)) return;
    if (!taken(name)) return Argv.parse(qualify(name) + content.slice(token.length));
    // With the default empty prefix, a sibling may only have registered the
    // unprefixed form. Still let Koishi check its scope and permissions.
    const root = name.split('.')[0];
    if (slash && !get('/' + root) && get(root)) {
      return Argv.parse(content.slice(1));
    }
    if (!slash && session.stripped.prefix === '/' && !get(root) && get('/' + root)) {
      return Argv.parse('/' + content);
    }
  });

  return {
    namespace,
    prefixes(session) {
      // A leading image hides the caption prefix from Koishi's raw parser.
      // The caption is decoded text, so use the unescaped configured values.
      const value = session.resolve?.(scope.root?.config?.prefix);
      return Array.isArray(value) ? value : [value];
    },
    normalize(text) {
      const token = text.split(/\s/, 1)[0];
      const name = token.slice(1).toLowerCase();
      if (name.startsWith(namespace + '.')) {
        const short = name.slice(namespace.length + 1);
        if (names.has(short)) return '/' + short + text.slice(token.length);
      }
      if (names.has(name) && taken(name)) return;
      if (name === 'bridge.help' && namespace !== 'bridge') return;
      return text;
    },
    help(text) {
      return text.replace(/\/([a-z.]+)\b/g, (path, name) => {
        if (name === 'bridge.help') return '/' + qualify('help');
        return names.has(name) && taken(name) ? '/' + qualify(name) : path;
      });
    },
  };
}

function registerKoishiCommands(scope, commands, routing) {
  const { namespace } = routing;
  const parent = scope.command(namespace, 'Koishi AI Chat Bridge');
  parent.alias?.('/' + namespace);
  parent.action(argv => argv.next?.());
  for (const spec of KOISHI_COMMANDS) {
    const cmd = scope.command(namespace + '.' + spec.definition, spec.description, {
      checkUnknown: false, checkArgCount: false, captureQuote: false,
    });
    cmd.action((argv, ...positional) => {
      if (!argv?.session) return;
      const fallback = [spec.canonical, ...positional.filter(value => value != null)].join(' ').trim();
      if (!argv.root && argv.command) return commands.execute(argv.session, fallback);
      return commands.dispatch(argv.session, () => argv.next?.(), { fallback });
    });
  }
}

module.exports = { commandRouting, registerKoishiCommands, ROOT_COMMANDS, KOISHI_COMMANDS };
