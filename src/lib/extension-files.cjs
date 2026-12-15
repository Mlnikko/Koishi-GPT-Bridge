'use strict';
// Shared by Console ZIP/export, CLI installation and package verification.
// A positive list deliberately excludes local config.js and runtime state.
const EXTENSION_FILES = Object.freeze([
  'manifest.json', 'background.js', 'bridge-client.js', 'worker-state.js', 'provider-settings.js', 'providers.js',
  'providers/deepseek/page.js', 'providers/deepseek/settings.js', 'providers/deepseek/worker.js',
  'providers/gemini/page.js', 'providers/gemini/settings.js', 'providers/gemini/worker.js',
  'providers/chatgpt/page.js', 'providers/chatgpt/worker.js', 'popup.html', 'popup.css', 'popup.js',
  'icons/bridge-16.png', 'icons/bridge-32.png', 'icons/bridge-128.png',
  'library/index.html', 'library/library.css', 'library/batches.js', 'library/downloads.js', 'library/export.js', 'library/page.js',
]);
module.exports = { EXTENSION_FILES };
