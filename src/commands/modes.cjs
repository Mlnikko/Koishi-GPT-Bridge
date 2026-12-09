'use strict';
const { providerOf, providerContextOf } = require('../core/providers.cjs');
const {
  normalizeWebProvider,
  webProvider,
  WEB_PROVIDERS,
  providersSupportingWebModelCommand,
} = require('../core/web-providers.cjs');
const { normalizeMode, modeOf, modeLabel } = require('../core/modes.cjs');
const { normalizeReasoning, reasoningLabel, reasoningUsage, reasoningHint } = require('../core/reasoning.cjs');
const { normalizeWebModel } = require('../core/web-model.cjs');
const { textMessage } = require('../lib/feedback.cjs');

function registerModes({ command, bot, chats, manage, defaultWebProvider, permissions }) {
  const providerChoices = Object.keys(WEB_PROVIDERS);
  const providerUsage = providerChoices.map(id => '/admin provider ' + id).join(' 或 ');
  const webModelLabels = providersSupportingWebModelCommand().map(site => site.label).join(' 和 ');

  command('/admin provider [后台:string]', '网页后台 ' + providerChoices.join(' / ') + '；各自保留历史').action(({ session }, value) => {
    const current = bot.currentChat(session) || { contexts: { chat: { provider: defaultWebProvider } } };
    if (!value) return '当前后台：' + providerOf(current) + '。\n' + providerUsage + ' 切换到该网页聊天；/mode 工作 使用 ChatGPT Work。';
    const id = normalizeWebProvider(value), chat = bot.ensureChat(session);
    if (bot.busy(chat)) throw Error('当前会话正在处理任务，请等待完成或用 /task stop 停止后再切换后台');
    chats.setProvider(chat, id);
    return '已切换到 ' + webProvider(id).label + ' 网页聊天。各后台历史分别保留；/chat new 开启新话题。';
  });

  command('/mode [模式:text]', '切换聊天或工作模式；各自保留上下文').action(async ({ session }, value) => {
    if (!value) {
      const chat = bot.currentChat(session);
      if (!permissions.canManage(session)) return textMessage('当前模式：' + modeLabel(chat) + '。'
        + (permissions.shared(session) ? '\n本群共享会话的模式由开发/管理账号设置。'
          : '\n/mode 聊天 或 /mode 工作 切换模式；各自保留历史。\n后台和网页模型由开发/管理账号设置。'));
      return textMessage('当前模式：' + modeLabel(chat)
        + '\n/mode 聊天 或 /mode 工作 切换模式，各自保留历史。'
        + '\n/admin 设置后台、网页模型与推理程度；/chat new 开启新话题。');
    }
    const [target, ...args] = value.split(/\s+/), mode = normalizeMode(target);
    if (args.length) throw Error('用法：/mode 聊天 或 /mode 工作');
    return textMessage(await bot.switchMode(session, mode));
  });

  command('/admin webmodel [模型名称:text]', 'Gemini 网页模型；DeepSeek chat/reasoner 对应普通／深度思考模式').action(manage((owner, chat, value, defaultName) => {
    const current = chats.current(owner, chat) || { contexts: { chat: { provider: defaultWebProvider } } };
    const provider = providerOf(current), site = webProvider(provider);
    if (modeOf(current) !== 'chat' || site.webModel.kind === 'unsupported') {
      return `网页模型选择适用于 ${webModelLabels} 聊天模式；${site.webModel.unsupportedMessage || '其他后台请使用 /admin reasoning'}。`;
    }
    if (!value) return site.webModel.formatCurrent(providerContextOf(current));
    const model = normalizeWebModel(value, provider), s = chats.ensure(owner, chat, defaultName);
    chats.setWebModel(s.id, owner, chat, value);
    return site.webModel.formatUpdated(model)
      + '。下一条消息起生效，已排队或运行中的任务保持原设置。';
  }));

  command('/admin reasoning [程度:string]', '按当前网页后台选择推理程度；default 跟随网页').action(manage((owner, chat, value, defaultName) => {
    const current = chats.current(owner, chat) || { contexts: { chat: { provider: defaultWebProvider } } };
    const mode = modeOf(current), provider = providerOf(current);
    if (!value) return '当前会话推理程度：' + reasoningLabel(providerContextOf(current).reasoningEffort, mode, provider) + '（' + modeLabel(current) + '）。\n' + reasoningUsage(mode, provider);
    const level = normalizeReasoning(value, mode, provider), s = chats.ensure(owner, chat, defaultName);
    chats.setReasoning(s.id, owner, chat, level);
    return '会话「' + s.name + '」的' + modeLabel(s) + '推理程度已设为：' + reasoningLabel(level, mode, provider)
      + '。下一条消息起生效，已排队或运行中的任务保持原设置。'
      + reasoningHint(level, mode, provider);
  }));
}

module.exports = { registerModes };
