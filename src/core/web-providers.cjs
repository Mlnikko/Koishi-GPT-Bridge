'use strict';

const REASONING_LEVELS = Object.freeze(['default', 'instant', 'light', 'medium', 'high', 'xhigh', 'max', 'pro']);
const REASONING_USAGE = '/admin reasoning [' + REASONING_LEVELS.join('|') + ']（未设置时用即时，default 跟随网页）';

const REASONING_LABELS = Object.freeze({
  default: '跟随网页',
  instant: '即时',
  light: '轻度',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最高',
  pro: 'Pro',
  on: '开启深度思考',
  off: '关闭深度思考',
});

const BASE_REASONING_ALIASES = Object.freeze({
  '默认': 'default',
  '跟随网页': 'default',
  '即时': 'instant',
  '轻度': 'light',
  '低': 'low',
  '中': 'medium',
  '标准': 'medium',
  standard: 'medium',
  '高': 'high',
  '扩展': 'high',
  extended: 'high',
  '超高': 'xhigh',
  '极高': 'xhigh',
  '最高': 'max',
  heavy: 'xhigh',
  '开启': 'on',
  '开': 'on',
  '关闭': 'off',
  '关': 'off',
});

const DEEPSEEK_MODEL_ALIASES = Object.freeze({
  chat: 'off',
  'deepseek-chat': 'off',
  '普通': 'off',
  reasoner: 'on',
  'deepseek-reasoner': 'on',
  '深度思考': 'on',
});

const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

function formatReasoningLabel(level) {
  if (/^tier-[1-9]$/.test(level || '')) return '旧第 ' + level.slice(5) + ' 档，请用 /admin reasoning 重新选择';
  return REASONING_LABELS[level || 'default'];
}

function chatOnlyReasoning(levels, usageText) {
  const allowed = new Set(levels);
  return Object.freeze({
    usage: () => usageText,
    normalize(text, mode) {
      const level = BASE_REASONING_ALIASES[text] || text;
      if (mode !== 'chat' || !allowed.has(level)) throw Error('用法：' + usageText);
      return level;
    },
    label: (level, mode) => formatReasoningLabel(level, mode),
    hint: level => (level === 'default' ? '' : '\n发送前会切换并确认网页选项；账号或模型不支持时会报错。'),
  });
}

function validateModelName(model) {
  if (!model || model.length > 100 || /[\x00-\x1f\x7f]/.test(model)) {
    throw Error('用法：/admin webmodel 网页模型名称（最多 100 字），或 default');
  }
  return model;
}

function chatGPTModelLabel(model) {
  return model === 'auto' ? '网页「默认」模型' : model || '跟随网页';
}

// Single source of truth for web provider capabilities, context storage,
// reasoning/webModel policies, and protocol capability negotiation.
const WEB_PROVIDERS = Object.freeze({
  chatgpt: Object.freeze({
    id: 'chatgpt',
    label: 'ChatGPT',
    modes: Object.freeze(['chat']),
    capability: 'provider-chatgpt-unified-v1',
    settingsCapability: 'chatgpt-model-picker-v1',
    capabilities: Object.freeze({
      images: true,
      nativeSkills: true,
      reasoning: true,
      webModel: true,
      imageGeneration: true,
      collectWebImages: true,
    }),
    storage: Object.freeze({
      flatContext: true,
      threadKey: 'webThreadId',
      exclusiveAcrossModes: false,
    }),
    statusSuffix: '',
    recoveryNotice: '原网页会话已失效，正在新建会话并自动重试本条消息（仅一次）',
    validThread: id => UUID_PATTERN.test(id || ''),
    reasoning: Object.freeze({
      usage: () => REASONING_USAGE,
      normalize(text, mode) {
        const level = BASE_REASONING_ALIASES[text] || text;
        if (/^tier-[1-9]$/.test(text)) throw Error('旧数字档位已停用，请重新选择。用法：' + REASONING_USAGE);
        if (mode !== 'chat' || !REASONING_LEVELS.includes(level)) throw Error('用法：' + REASONING_USAGE);
        return level;
      },
      label: formatReasoningLabel,
      hint(level) {
        if (level === 'default') return '';
        if (level === 'instant') return '\n使用网页「默认」模型并确认「即时」。无法确认时不会发送。';
        if (level === 'pro') return '\nPro 暂不可用时使用当前最高可用档，恢复后自动使用 Pro。';
        return '\n发送前会应用网页选项；账号不支持时会报错。';
      },
    }),
    webModel: Object.freeze({
      kind: 'model',
      normalize(model) {
        return /^(auto|自动)$/i.test(model) ? 'auto' : validateModelName(model);
      },
      formatCurrent(settings) {
        const instant = settings.reasoningEffort === 'instant';
        return '当前 ChatGPT 网页模型：' + chatGPTModelLabel(instant ? 'auto' : settings.webModel)
          + (instant ? '（即时）。如需固定模型，请先用 /admin reasoning default 或选择其他强度。' : '。')
          + '\n/admin webmodel 网页完整模型名，auto 选网页「默认」模型，default 取消指定。';
      },
      formatUpdated(model, settings) {
        if (settings.reasoningEffort === 'instant') return '当前为即时聊天，将使用网页「默认」模型';
        return 'ChatGPT 网页模型已设为：' + chatGPTModelLabel(model);
      },
    }),
  }),
  gemini: Object.freeze({
    id: 'gemini',
    label: 'Gemini',
    modes: Object.freeze(['chat']),
    capability: 'provider-gemini-v1',
    settingsCapability: 'provider-gemini-settings-v1',
    capabilities: Object.freeze({
      images: true,
      reasoning: true,
      webModel: true,
      imageGeneration: true,
    }),
    storage: Object.freeze({
      flatContext: false,
      threadKey: 'threadId',
      exclusiveAcrossModes: false,
    }),
    statusSuffix: '；Gemini 网页',
    recoveryNotice: '原 Gemini 会话已失效，正在新建会话并重试本条消息（仅一次）',
    validThread: id => /^[a-f0-9]{16}$/.test(id || ''),
    reasoning: chatOnlyReasoning(['default', 'low', 'medium', 'high'], '/admin reasoning [default|low|medium|high]'),
    webModel: Object.freeze({
      kind: 'model',
      normalize: validateModelName,
      formatCurrent(settings) {
        return '当前 Gemini 网页模型：' + (settings.webModel || '跟随网页')
          + '。\n/admin webmodel 网页模型名称（按网页完整名称或模式名称匹配）；default 跟随网页。';
      },
      formatUpdated(model) {
        return 'Gemini 网页模型已设为：' + (model || '跟随网页');
      },
    }),
  }),
  deepseek: Object.freeze({
    id: 'deepseek',
    label: 'DeepSeek',
    modes: Object.freeze(['chat']),
    capability: 'provider-deepseek-v1',
    settingsCapability: 'provider-deepseek-settings-v1',
    capabilities: Object.freeze({
      images: true,
      reasoning: true,
    }),
    storage: Object.freeze({
      flatContext: false,
      threadKey: 'threadId',
      exclusiveAcrossModes: false,
    }),
    statusSuffix: '；DeepSeek 网页',
    recoveryNotice: '原 DeepSeek 会话已失效，正在新建会话并重试本条消息（仅一次）',
    validThread: id => UUID_PATTERN.test(id || ''),
    reasoning: chatOnlyReasoning(['default', 'on', 'off'], '/admin reasoning [default|on|off]'),
    webModel: Object.freeze({
      kind: 'reasoning-alias',
      normalize(model) {
        const key = model.toLowerCase();
        if (Object.hasOwn(DEEPSEEK_MODEL_ALIASES, key)) return DEEPSEEK_MODEL_ALIASES[key];
        throw Error('DeepSeek 网页没有独立模型选择器；用 /admin webmodel chat 或 reasoner 选择普通／深度思考模式，或 default 跟随网页；不选择 API 模型版本');
      },
      formatCurrent(settings) {
        return '当前 DeepSeek 模式：' + formatReasoningLabel(settings.reasoningEffort)
          + '。\n/admin webmodel chat|reasoner|default；对应普通／深度思考模式，网页不提供独立的 API 模型版本选择。';
      },
      formatUpdated(model) {
        return 'DeepSeek 网页模式已设为：' + formatReasoningLabel(model) + '（普通／深度思考开关，不选择 API 模型版本）';
      },
    }),
  }),
});

function webProvider(value = 'chatgpt') {
  const provider = WEB_PROVIDERS[value];
  if (!Object.hasOwn(WEB_PROVIDERS, value)) throw Error('未知的网页供应商');
  return provider;
}

function normalizeWebProvider(value) {
  const id = String(value || '').trim().toLowerCase();
  if (!Object.hasOwn(WEB_PROVIDERS, id)) {
    throw Error('用法：' + Object.keys(WEB_PROVIDERS).map(item => '/admin provider ' + item).join(' 或 '));
  }
  return id;
}

function providersWithCapability(capability) {
  return Object.values(WEB_PROVIDERS).filter(site => site.capabilities[capability] === true);
}

function providersSupportingWebModelCommand() {
  return Object.values(WEB_PROVIDERS).filter(site => site.webModel.kind !== 'unsupported');
}

function reasoningUsage(mode, provider = 'chatgpt') {
  if (!Object.hasOwn(WEB_PROVIDERS, provider)) return REASONING_USAGE;
  return webProvider(provider).reasoning.usage(mode);
}

function normalizeReasoning(value, mode = 'chat', provider = 'chatgpt') {
  const text = String(value || '').trim().toLowerCase();
  if (!Object.hasOwn(WEB_PROVIDERS, provider)) throw Error('用法：' + reasoningUsage(mode, provider));
  return webProvider(provider).reasoning.normalize(text, mode);
}

function reasoningLabel(level, mode = 'chat', provider) {
  if (provider && Object.hasOwn(WEB_PROVIDERS, provider)) {
    return webProvider(provider).reasoning.label(level, mode);
  }
  return formatReasoningLabel(level, mode);
}

function reasoningHint(level, mode = 'chat', provider = 'chatgpt') {
  if (!Object.hasOwn(WEB_PROVIDERS, provider)) return '';
  return webProvider(provider).reasoning.hint(level, mode);
}

function normalizeWebModel(value, provider = 'chatgpt') {
  const model = String(value || '').trim().replace(/\s+/g, ' ');
  if (['default', '默认', '跟随网页'].includes(model.toLowerCase())) return undefined;
  const policy = webProvider(provider).webModel;
  if (policy.kind === 'unsupported') throw Error(policy.unsupportedMessage);
  return policy.normalize(model);
}

module.exports = {
  WEB_PROVIDERS,
  REASONING_LEVELS,
  REASONING_USAGE,
  formatReasoningLabel,
  webProvider,
  normalizeWebProvider,
  providersWithCapability,
  providersSupportingWebModelCommand,
  reasoningUsage,
  normalizeReasoning,
  reasoningLabel,
  reasoningHint,
  normalizeWebModel,
};
