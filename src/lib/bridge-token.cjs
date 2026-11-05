'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { writeAtomic } = require('./state.cjs');

// Setup and the server share one durable machine identity. Invalid existing
// credentials fail closed; silently replacing them would unpair the extension.
function bridgeToken(root) {
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  const file = path.join(root, 'web-bridge-token');
  if (!fs.existsSync(file)) {
    try { writeAtomic(file, randomBytes(32).toString('hex'), { exclusive: true }); }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
  }
  const token = fs.readFileSync(file, 'utf8').trim();
  if (!/^[a-f0-9]{64}$/i.test(token)) throw Error('桥接令牌文件无效或为空，请修复 dataDir/web-bridge-token 后重新生成扩展');
  return token;
}
module.exports = { bridgeToken };
