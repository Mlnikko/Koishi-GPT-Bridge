'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { contextOf } = require('../../core/modes.cjs');
const { validatePresetSnapshot } = require('../../core/presets.cjs');
const { writeAtomic, writeJson } = require('../../lib/state.cjs');
const { safeReason } = require('../../lib/feedback.cjs');

const MAX_REPLY_CHARS = 65536;
const fail = (code, message) => Object.assign(new Error(message), { code });

function readJobInput(job, maxImageBytes) {
  if (!Array.isArray(job.input) || !job.input.length) throw fail('lmstudio_input', '消息内容不能为空');
  return job.input.map(segment => {
    if (segment.type === 'text') return { type: 'text', text: segment.text };
    if (segment.type !== 'image' || typeof segment.file !== 'string' || !/^input-\d+\.(png|jpg|gif|webp)$/.test(segment.file)) {
      throw fail('lmstudio_image', '输入图片文件名无效');
    }
    const file = path.join(job.dir, segment.file);
    let bytes;
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maxImageBytes) {
        throw fail('lmstudio_image', '本地图片文件无效或超过上限');
      }
      bytes = fs.readFileSync(file);
    } catch (err) {
      if (err.code === 'ENOENT') throw fail('lmstudio_image', '输入图片文件缺失，请重新发送');
      throw err;
    }
    return { type: 'image', bytes };
  });
}

async function runWithChatClient(client, job, { signal, timeoutMs, onProgress = () => {}, desktopPresets, maxImageBytes }) {
  if (!job.sessionId || !job.model) throw fail('lmstudio_session', '本地会话或模型未设置，请先选择本地模式和模型');
  if (signal?.aborted) throw fail('cancelled', '本地模型任务已停止');
  const preset = job.preset === undefined ? undefined : validatePresetSnapshot(job.preset, desktopPresets?.());
  const input = readJobInput(job, maxImageBytes);
  onProgress(`本地模型 ${job.model} 正在生成回复`);
  const reply = await client.chat({
    id: job.id,
    // Group-friend prompts pass a bounded group transcript per request; keep them stateless.
    conversation: job.groupFriend ? undefined : [job.owner, job.conversation, job.sessionId],
    model: job.model,
    input,
    preset,
    skill: job.skill,
    signal,
    timeoutMs,
  });
  const text = typeof reply?.text === 'string' ? reply.text : '';
  if (!text.trim()) throw fail('empty_reply', 'LM Studio 未返回可用的正文回复，请检查模型或增加生成上限');
  if (text.length > MAX_REPLY_CHARS) throw fail('reply_too_large', '本地模型回复过长');
  const output = [{ type: 'text', text }];
  writeAtomic(path.join(job.dir, 'reply.md'), text);
  writeJson(path.join(job.dir, 'result.json'), { id: job.id, segments: output });
  return output;
}

function createLMStudioProvider({ getLocal, version, desktopPresets, maxImageBytes = 10 * 1024 * 1024 }) {
  return {
    id: 'lmstudio', label: 'LM Studio', modes: ['local'],
    capabilities: { images: true, localSkills: true, presets: true },
    run(job, { chat, signal, remaining, onProgress }) {
      if (contextOf(chat).model !== job.model) throw Error('本地会话配置已变化，任务未提交');
      const client = getLocal();
      const timeoutMs = remaining();
      return typeof client.run === 'function'
        ? client.run(job, { signal, timeoutMs, onProgress })
        : runWithChatClient(client, job, { signal, timeoutMs, onProgress, desktopPresets, maxImageBytes });
    },
    resolveModel: model => getLocal().resolveModel(model),
    models: () => getLocal().models(),
    async status(settings) {
      try {
        await getLocal().resolveModel(settings.model);
        return '桥接 ' + version + '；LM Studio 已连接；当前模型：' + settings.model
          + '\n当前本地预设：' + (settings.preset || '未启用');
      } catch (err) { return '桥接 ' + version + '；LM Studio：' + safeReason(err.message); }
    },
  };
}
module.exports = { createLMStudioProvider };
