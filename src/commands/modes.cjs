'use strict';
const { providerOf, providerContextOf } = require('../core/providers.cjs');
const { normalizeWebProvider, webProvider, WEB_PROVIDERS } = require('../core/web-providers.cjs');
const { normalizeMode, modeOf, contextOf, modeLabel } = require('../core/modes.cjs');
const { normalizeReasoning, reasoningLabel, reasoningUsage } = require('../core/reasoning.cjs');
const { normalizeWebModel } = require('../core/web-model.cjs');
const { textMessage } = require('../lib/feedback.cjs');

function registerModes({ command, bot, chats, manage, defaultWebProvider, permissions }) {
  const providerChoices = Object.keys(WEB_PROVIDERS);
  const providerUsage = providerChoices.map(id => '/admin provider ' + id).join(' 或 ');
  command('/admin provider [后台:string]', '网页后台 ' + providerChoices.join(' / ') + '；各自保留历史').action(({ session }, value) => {
    const current = bot.currentChat(session) || { contexts: { chat: { provider: defaultWebProvider } } };
    if (!value) return '当前后台：' + providerOf(current) + '。\n' + providerUsage + ' 切换到该网页聊天；/mode 工作 使用 ChatGPT Work。';
    const id = normalizeWebProvider(value), chat = bot.ensureChat(session);
    if (bot.busy(chat)) throw Error('当前会话正在处理任务，请等待完成或用 /task stop 停止后再切换后台');
    chats.setProvider(chat, id);
    return '已切换到 ' + webProvider(id).label + ' 网页聊天。各后台历史分别保留；/chat new 开启新话题。';
  });
  command('/mode [模式:text]', '切换聊天、工作、本地；各自保留上下文').action(async ({ session }, value) => {
    if (!value) {
      const chat = bot.currentChat(session), local = contextOf(chat, 'local');
      if (!permissions.canManage(session)) return textMessage('当前模式：' + modeLabel(chat) + '。'
        + (permissions.shared(session) ? '\n本群共享会话的模式由开发/管理账号设置。'
          : '\n/mode 聊天、/mode 工作、/mode 本地 切换模式；各自保留历史。\n后台和具体模型由开发/管理账号设置。'));
      return textMessage('当前模式：' + modeLabel(chat) + (modeOf(chat) === 'local' ? '（' + (local.model || '未选择模型') + '）' : '')
        + '\n/mode 聊天、/mode 工作、/mode 本地 切换模式，各自保留历史。'
        + '\n/admin 设置后台与模型；/chat new 开启新话题。');
    }
    const [target, ...args] = value.split(/\s+/), mode = normalizeMode(target);
    if (args.length > 1 || (mode !== 'local' && args.length)) throw Error('用法：/mode 聊天、/mode 工作 或 /mode 本地 [模型编号]');
    return textMessage(await bot.switchMode(session, mode, args[0]));
  });
  command('/admin model [模型编号:text]', '查看本机模型；带编号选择并进入本地模式').action(async ({ session }, id) => {
    if (id) {
      if (/\s/.test(id)) throw Error('用法：/admin model [模型编号]');
      return textMessage(await bot.switchMode(session, 'local', id));
    }
    const models = await bot.models(session), current = contextOf(bot.currentChat(session), 'local').model;
    return textMessage('当前本地模型：' + (current || '未选择') + '。\n'
      + (models.map(model => model + (model === current ? ' [当前]' : '')).join('\n') || '尚无聊天模型，请在 LM Studio 加载模型。')
      + '\n/admin model 模型编号 选择；/mode 本地 切回已有本地对话。');
  });
  command('/admin webmodel [模型名称:text]', 'Gemini 网页模型；DeepSeek chat/reasoner 对应普通／深度思考模式').action(manage((owner, chat, value, defaultName) => {
    const current = chats.current(owner, chat) || { contexts: { chat: { provider: defaultWebProvider } } };
    const provider = providerOf(current);
    if (modeOf(current) !== 'chat' || !['gemini', 'deepseek'].includes(provider))
      return '网页模型选择适用于 Gemini 和 DeepSeek 聊天模式；ChatGPT 使用 /admin reasoning，本地模型使用 /admin model。';
    if (!value) return provider === 'gemini'
      ? '当前 Gemini 网页模型：' + (providerContextOf(current).webModel || '跟随网页') + '。\n/admin webmodel 网页模型名称（按网页完整名称或模式名称匹配）；default 跟随网页。'
      : '当前 DeepSeek 模式：' + reasoningLabel(providerContextOf(current).reasoningEffort) + '。\n/admin webmodel chat|reasoner|default；对应普通／深度思考模式，网页不提供独立的 API 模型版本选择。';
    const model = normalizeWebModel(value, provider), s = chats.ensure(owner, chat, defaultName);
    chats.setWebModel(s.id, owner, chat, value);
    return (provider === 'gemini' ? 'Gemini 网页模型已设为：' + (model || '跟随网页')
      : 'DeepSeek 网页模式已设为：' + reasoningLabel(model) + '（普通／深度思考开关，不选择 API 模型版本）')
      + '。下一条消息起生效，已排队或运行中的任务保持原设置。';
  }));
  command('/admin reasoning [程度:string]', '按当前网页后台选择推理程度；default 跟随网页').action(manage((owner, chat, value, defaultName) => {
    const current = chats.current(owner, chat) || { contexts: { chat: { provider: defaultWebProvider } } };
    if (modeOf(current) === 'local') return 'LM Studio 使用本地模型设置；/admin reasoning 适用于聊天、工作模式。';
    const mode = modeOf(current), provider = providerOf(current);
    if (!value) return '当前会话推理程度：' + reasoningLabel(providerContextOf(current).reasoningEffort, mode) + '（' + modeLabel(current) + '）。\n' + reasoningUsage(mode, provider);
    const level = normalizeReasoning(value, mode, provider), s = chats.ensure(owner, chat, defaultName);
    chats.setReasoning(s.id, owner, chat, level);
    return '会话「' + s.name + '」的' + modeLabel(s) + '推理程度已设为：' + reasoningLabel(level, mode)
      + '。下一条消息起生效，已排队或运行中的任务保持原设置。'
      + (level === 'default' ? '' : provider !== 'chatgpt' ? '\n发送前会切换并确认网页选项；账号或模型不支持时会报错。' : mode === 'work' ? '\n按工作网页的原生强度档位确认；该档位可能同时选择模型与推理强度。'
        : level === 'pro' ? '\nPro 暂不可用时使用当前最高可用档，恢复后自动使用 Pro。'
        : '\n发送前会应用网页选项；账号不支持时会报错。');
  }));
}
module.exports = { registerModes };
