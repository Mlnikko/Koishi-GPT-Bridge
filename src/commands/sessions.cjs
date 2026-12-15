'use strict';
const { modeOf } = require('../core/modes.cjs');
const { providerOf, providerSettingsOf } = require('../core/providers.cjs');
const { reasoningLabel } = require('../core/web-providers.cjs');
function registerSessions({ command, manage, chats, busy }) {
  command('/chat new [名称:text]', '开启新对话；名称默认使用用户名或共享群名').action(manage((owner, chat, name, defaultName) => {
    const previous = chats.current(owner, chat);
    const s = chats.create(owner, chat, name || defaultName, { from: previous });
    return `已开启：${s.name}（${s.id}）。用 /chat 查看可切换的话题。`
      + `\n当前后台：${providerOf(s)}。`
      + (providerSettingsOf(s).skill ? `\n沿用技能：${providerSettingsOf(s).skill}。` : '');
  }));
  command('/chat [会话编号:string]', '话题列表；带编号切换').action(manage((owner, chat, id) => {
    if (id) {
      const s = chats.select(id, owner, chat); return `已切换：${s.name}（${s.id}）`;
    }
    const current = chats.current(owner, chat);
    const list = chats.list(owner, chat);
    const selection = current ? `${current.name}（${current.id}）` : '暂无（发消息自动创建）';
    return `当前：${selection}\n`
      + (list.map(s => {
        const mode = modeOf(s), provider = providerOf(s), settings = providerSettingsOf(s), skill = settings.skill;
        return `${s.id} ${s.name}${s.id === current?.id ? ' [当前]' : ''} [${provider}]${busy(s) ? ' [处理中]' : ''}${skill ? ' [技能：' + skill + ']' : ''}${settings.webModel ? ' [网页模型：' + settings.webModel + ']' : ''}${settings.reasoningEffort ? ' [推理：' + reasoningLabel(settings.reasoningEffort, mode, provider) + ']' : ''}`;
      }).join('\n') || '暂无会话');
  }));
  command('/chat close [会话编号:string]', '关闭当前或指定会话').action(manage((owner, chat, id) => {
    const s = chats.get(id || chats.current(owner, chat)?.id, owner, chat);
    if (!s) throw Error('未找到你的会话');
    if (busy(s)) throw Error('该会话仍在处理消息，请等待完成或先用 /task stop 取消');
    chats.close(s.id, owner, chat); return `已关闭：${s.name}（${s.id}）。历史回复可用 /task retry 任务编号取回。`;
  }));
}
module.exports = { registerSessions };
