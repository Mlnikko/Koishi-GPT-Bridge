'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { h } = require('koishi');
const { writeAtomic, writeJson } = require('../../src/lib/state.cjs');
const { skillContext } = require('../../src/core/skills.cjs');

const LM_STUDIO_PRESET_PREFIX = 'lmstudio/';

function normalizeBaseUrl(baseUrl = 'http://127.0.0.1:1234/v1') {
  const url = new URL(baseUrl || 'http://127.0.0.1:1234/v1');
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
    || url.pathname.replace(/\/$/, '') !== '/v1') {
    throw Error('LM Studio 地址必须是本机回环 HTTP 和 /v1 路径');
  }
  return url.href.replace(/\/$/, '');
}

function readDesktopPresets(dir) {
  if (!dir || !fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    if (!entry.isFile() || !entry.name.endsWith('.preset.json')) return [];
    try {
      const doc = JSON.parse(fs.readFileSync(path.join(dir, entry.name), 'utf8'));
      if (!doc?.name) return [];
      const fields = new Map((doc.operation?.fields || []).map(f => [f?.key, f?.value]));
      const prompt = String(fields.get('llm.prediction.systemPrompt') || '').trim();
      const request = {};
      const map = [
        ['temperature', 'temperature'],
        ['topKSampling', 'top_k'],
        ['topPSampling', 'top_p', 1],
        ['repeatPenalty', 'repeat_penalty', 1],
        ['llama.presencePenalty', 'presence_penalty', 0],
        ['llama.frequencyPenalty', 'frequency_penalty', 0],
        ['maxPredictedTokens', 'max_tokens'],
        ['stopStrings', 'stop'],
        ['seed', 'seed'],
      ];
      for (const [k, out, disabled] of map) {
        const raw = fields.get('llm.prediction.' + k);
        const val = raw === false || raw?.checked === false ? disabled
          : raw?.checked === true ? raw.value : raw;
        if (val !== undefined) request[out] = val;
      }
      return [{ name: LM_STUDIO_PRESET_PREFIX + doc.name, prompt, request }];
    } catch { return []; }
  });
}

function createClient(options = {}) {
  const baseUrl = normalizeBaseUrl(options.baseUrl);
  const apiKey = options.apiKey || '';
  const root = options.root;
  const defaultModel = options.model || '';
  const maxTokens = options.maxTokens ?? 2048;
  const historyTurns = options.historyTurns ?? 20;
  const historyChars = options.historyChars ?? 12000;
  const timeoutMs = options.timeoutMs ?? 300000;

  async function req(endpoint, { body, signal, native = false, timeout = 5000 } = {}) {
    const combined = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout);
    const res = await fetch((native ? baseUrl.replace(/\/v1$/, '') : baseUrl) + endpoint, {
      method: body ? 'POST' : 'GET',
      signal: combined,
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (res.status === 401 || res.status === 403) throw Object.assign(Error('LM Studio 需要认证'), { code: 'lmstudio_auth' });
    const text = await res.text();
    const json = JSON.parse(text);
    if (!res.ok) throw Object.assign(Error(json.error?.message || `HTTP ${res.status}`), { code: 'lmstudio_http' });
    return json;
  }

  function loc(identity) {
    const key = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
    return {
      file: path.join(root, 'history', key + '.json'),
      assets: path.join(root, 'history', key + '-images'),
    };
  }

  async function models(signal) {
    const data = await req('/models', { signal });
    return (data.data || []).filter(item => item?.id && item.type !== 'embedding' && !/embed/i.test(item.id)).map(item => item.id);
  }

  async function resolveModel(selected = defaultModel, signal) {
    const list = await models(signal);
    if (selected) {
      if (!list.includes(selected)) throw Error(`LM Studio 未提供聊天模型 ${selected}`);
      return selected;
    }
    if (!list.length) throw Error('LM Studio 尚无聊天模型');
    if (list.length > 1) throw Error('有多个本地聊天模型，请指定模型编号：\n' + list.join('\n'));
    return list[0];
  }

  function clearHistory(conversation, model = defaultModel) {
    if (!root || !conversation) return;
    const { file, assets } = loc([baseUrl, conversation, model]);
    fs.rmSync(file, { force: true });
    fs.rmSync(assets, { recursive: true, force: true });
  }

  async function chat(request = {}) {
    const model = request.model || defaultModel || await resolveModel('', request.signal);
    const identity = request.conversation ? [baseUrl, request.conversation, model] : null;
    const rawList = typeof request.input === 'string' ? [{ type: 'text', text: request.input }] : request.input;
    const hasImages = rawList.some(s => s.type === 'image');
    const historyFile = identity ? loc(identity) : null;
    const stored = historyFile && fs.existsSync(historyFile.file)
      ? JSON.parse(fs.readFileSync(historyFile.file, 'utf8')).turns
      : [];
    const systemText = [request.system, request.preset?.prompt, skillContext(request.skill)].filter(Boolean).join('\n\n');
    const currentText = rawList.filter(s => s.type === 'text').map(s => s.text).join('\n').trim();
    if (systemText.length + currentText.length > historyChars) {
      throw Object.assign(Error('预设、技能和本次消息超出本地上下文字数上限'), { code: 'lmstudio_context' });
    }
    if (hasImages || stored.some(t => t.hasImages)) {
      const nativeModels = await req('/api/v1/models', { signal: request.signal, native: true });
      const info = (nativeModels.models || []).find(item => item?.key === model || item?.loaded_instances?.some(i => i?.id === model));
      if (info?.capabilities?.vision !== true) throw Error('当前本地模型不支持图片');
    }
    const messages = [];
    if (systemText) messages.push({ role: 'system', content: systemText });
    for (const turn of stored.slice(-historyTurns)) {
      messages.push({ role: 'user', content: turn.userContent });
      messages.push({ role: 'assistant', content: turn.assistant });
    }
    const userContent = hasImages
      ? rawList.map(s => s.type === 'text' ? { type: 'text', text: s.text }
        : { type: 'image_url', image_url: { url: 'data:image/png;base64,' + s.bytes.toString('base64') } })
      : currentText;
    messages.push({ role: 'user', content: userContent });
    const body = { ...(request.preset?.request || {}), model, messages, max_tokens: Math.min(request.preset?.request?.max_tokens ?? maxTokens, maxTokens), stream: false };
    const result = await req('/chat/completions', { body, signal: request.signal, timeout: request.timeoutMs ?? timeoutMs });
    const choice = result.choices?.[0];
    const text = choice?.message?.content || '';
    if (!text.trim()) throw Object.assign(Error('LM Studio 未返回可用的正文回复'), { code: 'empty_reply' });
    if (historyFile) {
      fs.mkdirSync(path.dirname(historyFile.file), { recursive: true });
      const next = [...stored, { id: request.id, userContent, assistant: text, hasImages }].slice(-historyTurns);
      writeJson(historyFile.file, { version: 1, identity, turns: next });
    }
    return { text, truncated: choice?.finish_reason === 'length', model };
  }

  return { baseUrl, model: defaultModel, models, resolveModel, chat, clearHistory };
}

function apply(ctx, config = {}) {
  const baseDir = ctx.baseDir || process.cwd();
  const root = path.resolve(baseDir, config.dataDir || 'data/lmstudio-plugin');
  const presetsDir = config.presetsDir ? path.resolve(baseDir, config.presetsDir) : '';
  const client = createClient({ ...config, root });
  const serviceConfig = Object.freeze({
    baseUrl: client.baseUrl,
    model: client.model,
    defaultPreset: config.defaultPreset || '',
    presetsDir,
    maxTokens: config.maxTokens ?? 2048,
    historyTurns: config.historyTurns ?? 20,
    historyChars: config.historyChars ?? 12000,
    historyImages: config.historyImages ?? 4,
    historyImageBytes: config.historyImageBytes ?? 20 * 1024 * 1024,
    maxImageBytes: config.maxImageBytes ?? 10 * 1024 * 1024,
    timeoutMs: config.timeoutMs ?? 300000,
  });
  const presets = Object.freeze({
    list: () => readDesktopPresets(presetsDir).map(p => p.name),
    listDesktop: () => readDesktopPresets(presetsDir).map(p => p.name),
    read: name => {
      const match = readDesktopPresets(presetsDir).find(p => p.name === name);
      if (!match) throw Error(`未找到预设「${name}」`);
      return match;
    },
    readDesktop: name => {
      const match = readDesktopPresets(presetsDir).find(p => p.name === name);
      if (!match) throw Error(`未找到预设「${name}」`);
      return match;
    },
  });
  ctx.set('lmstudio', {
    ...client,
    config: serviceConfig,
    presets,
    createClient(options = {}) {
      const defined = Object.fromEntries(Object.entries(options || {}).filter(([, v]) => v !== undefined));
      return createClient({ ...config, root, ...defined });
    },
  });
  if (config.enableCommands === false || typeof ctx.command !== 'function') return;
  const allowed = new Set((config.allowedUsers || []).map(v => String(v || '').trim()).filter(Boolean));
  const scope = ctx.intersect(s => (!allowed.size || allowed.has('*') || allowed.has(s.userId))
    && (s.isDirect || (config.groupChat && s.stripped?.appel)));
  scope.command('lm [prompt:text]').alias('/lm').action(async ({ session }, prompt) => {
    const reply = await client.chat({ conversation: [session.userId, 'default'], input: prompt || '' });
    return h.escape(reply.text);
  });
}

module.exports = { name: 'lmstudio', createClient, apply };
