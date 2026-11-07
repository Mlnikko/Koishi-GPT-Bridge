'use strict';
const { Platforms } = require('../../src/core/platforms.cjs');
const { Providers } = require('../../src/core/providers.cjs');
const { createChatGPTProvider } = require('../../src/adapters/providers/chatgpt.cjs');
const { createLMStudioProvider } = require('../../src/adapters/providers/lmstudio.cjs');
const { createQQPlatform } = require('../../src/adapters/platforms/qq.cjs');
const { version } = require('../../package.json');
function adapters({ chats, web, local, config = { allowedUsers: ['alice'] } }) {
  return { platforms: new Platforms([createQQPlatform(config)]), providers: new Providers([
    createChatGPTProvider({ web, chats }), createLMStudioProvider({ local, version }),
  ]) };
}
module.exports = { adapters };
