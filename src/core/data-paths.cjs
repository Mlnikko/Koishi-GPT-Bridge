'use strict';
const path = require('node:path');

const DATA_NAME = 'chatgpt-bridge';

function resolveDataDir({ dataDir, baseDir = process.cwd() } = {}) {
  if (dataDir != null) {
    if (typeof dataDir !== 'string' || !dataDir.trim() || dataDir.includes('\0')) throw Error('dataDir 必须是非空路径');
    return { dataDir: path.resolve(baseDir, dataDir) };
  }
  return { dataDir: path.resolve(baseDir, 'data', DATA_NAME) };
}

module.exports = { DATA_NAME, resolveDataDir };
