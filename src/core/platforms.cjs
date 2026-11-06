'use strict';

const METHODS = ['accepts', 'owner', 'read', 'generationDeadline', 'expiredMessage', 'isFresh', 'assertFresh', 'render', 'send'];
// Koishi supplies Session objects; each platform decides authorization and
// delivery policy. Unknown platforms are denied, never routed through QQ.
class Platforms {
  constructor(adapters) {
    this.adapters = new Map();
    for (const adapter of adapters) {
      if (!/^[a-z][a-z0-9-]*$/.test(adapter.id) || this.adapters.has(adapter.id)
        || typeof adapter.label !== 'string' || METHODS.some(method => typeof adapter[method] !== 'function'))
        throw Error('无效或重复的机器人平台适配器');
      this.adapters.set(adapter.id, adapter);
    }
  }
  accepts(session) { return this.adapters.get(session.platform)?.accepts(session) === true; }
  forSession(session) {
    const adapter = this.adapters.get(session.platform);
    if (!adapter) throw Error('未安装机器人平台：' + session.platform);
    return adapter;
  }
}
module.exports = { Platforms };
