'use strict';
const { Platforms } = require('../../src/core/platforms.cjs');
const { Providers } = require('../../src/core/providers.cjs');
const { createWebProvider } = require('../../src/adapters/providers/web.cjs');
const { createLMStudioProvider } = require('../../src/adapters/providers/lmstudio.cjs');
const { createQQPlatform } = require('../../src/adapters/platforms/qq.cjs');
const { version } = require('../../package.json');
function adapters({ chats, web, local, config = { allowedUsers: ['alice'] } }) {
  return { platforms: new Platforms([createQQPlatform(config)]), providers: new Providers([
    createWebProvider('chatgpt', { web, chats }), createLMStudioProvider({ getLocal: () => local, version }),
  ], { onClose: () => web.close() }) };
}
module.exports = { adapters };
