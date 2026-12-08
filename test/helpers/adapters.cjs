'use strict';
const { Platforms } = require('../../src/core/platforms.cjs');
const { Providers } = require('../../src/core/providers.cjs');
const { createWebProvider } = require('../../src/adapters/providers/web.cjs');
const { createQQPlatform } = require('../../src/adapters/platforms/qq.cjs');
function adapters({ chats, web, config = { allowedUsers: ['alice'] } }) {
  return {
    platforms: new Platforms([createQQPlatform(config)]),
    providers: new Providers([
      createWebProvider('chatgpt', { web, chats }),
    ], { onClose: () => web.close() }),
  };
}
module.exports = { adapters };
