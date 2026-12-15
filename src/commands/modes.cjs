'use strict';
const { providerOf, providerLabel, providerSettingsOf } = require('../core/providers.cjs');
const {
  normalizeWebProvider,
  webProvider,
  WEB_PROVIDERS,
  normalizeReasoning,
  reasoningLabel,
  reasoningUsage,
  reasoningHint,
  normalizeWebModel,
} = require('../core/web-providers.cjs');
const { modeOf } = require('../core/modes.cjs');

function registerModes({ command, bot, chats, manage }) {
  const providerChoices = Object.keys(WEB_PROVIDERS);
  const providerUsage = providerChoices.map(id => '/admin provider ' + id).join(' 或 ');

  command('/admin provider [后台:string]', '网页后台 ' + providerChoices.join(' / ') + '；各自保留历史').action(({ session }, value) => {
    const current = bot.previewChat(session);
    if (!value) return '当前后台：' + providerLabel(current) + '。\n' + providerUsage + ' 切换网页后台。';
    const id = normalizeWebProvider(value), chat = bot.ensureChat(session);
    if (bot.busy(chat)) throw Error('当前会话正在处理任务，请等待完成或用 /task stop 停止后再切换后台');
    chats.setProvider(chat, id);
    return '已切换到 ' + webProvider(id).label + ' 网页聊天。各后台历史分别保留；/chat new 开启新话题。';
  });

  command('/admin webmodel [模型名称:text]', 'ChatGPT、Gemini 网页模型及 DeepSeek 普通或深度思考模式').action(manage((owner, chat, value, defaultName) => {
    const current = chats.preview(owner, chat);
    const provider = providerOf(current), site = webProvider(provider);
    if (site.webModel.kind === 'unsupported') return site.webModel.unsupportedMessage;
    const settings = providerSettingsOf(current);
    if (!value) return site.webModel.formatCurrent(settings);
    const model = normalizeWebModel(value, provider);
    if (provider === 'chatgpt' && settings.reasoningEffort === 'instant' && model && model !== 'auto') {
      return '即时聊天使用网页「默认」模型。如需固定模型，请先用 /admin reasoning default 跟随网页，或选择其他推理程度。';
    }
    const s = chats.ensure(owner, chat, defaultName);
    chats.setWebModel(s.id, owner, chat, model, { normalized: true });
    return site.webModel.formatUpdated(model, settings)
      + '。下一条消息起生效，已排队或运行中的任务保持原设置。';
  }));

  command('/admin reasoning [程度:string]', '按当前网页后台选择推理程度；default 跟随网页').action(manage((owner, chat, value, defaultName) => {
    const current = chats.preview(owner, chat);
    const mode = modeOf(current), provider = providerOf(current);
    if (!value) return '当前会话推理程度：' + reasoningLabel(providerSettingsOf(current).reasoningEffort, mode, provider) + '（' + providerLabel(current) + '）。\n' + reasoningUsage(mode, provider);
    const level = normalizeReasoning(value, mode, provider), s = chats.ensure(owner, chat, defaultName);
    chats.setReasoning(s.id, owner, chat, level, { normalized: true });
    return '会话「' + s.name + '」的 ' + providerLabel(s) + ' 推理程度已设为：' + reasoningLabel(level, mode, provider)
      + '。下一条消息起生效，已排队或运行中的任务保持原设置。'
      + reasoningHint(level, mode, provider);
  }));
}

module.exports = { registerModes };
