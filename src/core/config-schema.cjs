'use strict';
const { Schema } = require('koishi');
const { WEB_PROVIDERS } = require('./web-providers.cjs');
const { CONFIG_LIMITS } = require('./config.cjs');

const integer = key => Schema.number().min(CONFIG_LIMITS[key].min).max(CONFIG_LIMITS[key].max).step(1);
const integerWithDefault = key => integer(key).default(CONFIG_LIMITS[key].default);
const directory = () => Schema.string().pattern(/^(?=.*\S)[^\x00]+$/);
const browserChoice = () => Schema.union([
  Schema.const('chrome').description('Google Chrome'),
  Schema.const('edge').description('Microsoft Edge'),
]);

const Config = Schema.intersect([
  Schema.object({
    allowedUsers: Schema.array(Schema.string().pattern(/\S/)).min(1).required()
      .description('允许私聊调用的 QQ openid。填写 * 表示允许所有私聊用户。'),
    groupChat: Schema.boolean().default(false)
      .description('响应群成员 @ 机器人的消息。开启后群内任何成员均可使用，不受私聊白名单限制。'),
    groupChatShared: Schema.boolean().default(false)
      .description('群内共享会话：开启后，同群成员共用当前话题、上下文和会话设置；关闭时各成员独立。私聊会话不受影响。'),
    notifyProgress: Schema.boolean().default(false).description('发送简短的接收确认和长任务提醒。'),
  }).description('使用权限与通知'),
  Schema.object({
    commandPermissions: Schema.boolean().default(true)
      .description('启用命令权限分级。普通用户使用日常功能，开发/管理账号可维护资源、选择后台和模型、管理群共享会话；关闭恢复旧版开放模式。'),
    adminUsers: Schema.array(Schema.string().pattern(/\S/)).default([])
      .description('开发/管理账号的 QQ openid，不支持 *。空数组不授予全局管理权限；私聊仍须符合 allowedUsers。群聊与私聊的 openid 可能不同，需分别配置。'),
  }).description('命令权限'),
  Schema.object({
    dataDir: directory().description('省略此项时使用 Koishi 实例的 data/chatgpt-bridge。相对路径从实例目录解析。'),
    skillsDir: directory().description('省略此项时使用数据目录下的 skills。指定目录须已存在，相对路径从实例目录解析。授权用户可查看技能正文。'),
    retentionDays: integerWithDefault('retentionDays').description('已结束任务保留天数；0 表示永久保留。会话历史另行保存。'),
  }).description('本机数据'),
  Schema.object({
    defaultWebProvider: Schema.union(Object.keys(WEB_PROVIDERS)).default('chatgpt').description('新话题的默认网页后台；已有话题使用 /admin provider 切换。'),
    webBridgePort: integerWithDefault('webBridgePort').description('浏览器桥接端口。只监听 127.0.0.1，须与扩展配置一致；0 为系统分配，先启动实例再生成扩展。'),
    replyTimeoutMs: integerWithDefault('replyTimeoutMs').description('模型处理和结果收集超时（毫秒）；QQ 回复窗口过期后，完整结果保留供 /task retry 取回。'),
  }).description('网页桥接（ChatGPT / Gemini / DeepSeek）'),
  Schema.object({
    autoLaunchBrowser: Schema.boolean().default(false).description('自动启动浏览器：插件启动和网页任务执行前，扩展未连接时打开浏览器并等待配对连接。需要运行 Koishi 的电脑具有桌面会话。'),
    browserType: browserChoice().default('chrome').description('首选启动浏览器。macOS / Windows 自动查找常见安装位置。'),
    browserProfileDirectory: Schema.string().default('').description('已安装扩展的用户配置目录名，例如 Default 或 Profile 1；不是显示昵称或完整路径。留空使用浏览器默认选择。'),
    browserExecutablePath: Schema.string().default('').description('浏览器可执行文件的绝对路径；标准 macOS / Windows 安装可留空。'),
    browserFallbacks: Schema.array(Schema.object({
      browserType: browserChoice().required().description('后备浏览器，须与首选不同'),
      browserProfileDirectory: Schema.string().default('').description('该浏览器的用户配置目录名'),
      browserExecutablePath: Schema.string().default('').description('该浏览器的可执行文件绝对路径，可留空'),
    })).max(1).default([]).role('table').description('后备浏览器：首选未安装、启动失败或扩展连接超时后自动顺延。两种浏览器均须安装并重新导出加载当前扩展；留空只尝试首选。'),
    browserLaunchTimeoutMs: integerWithDefault('browserLaunchTimeoutMs').description('每个浏览器等待扩展连接的最长时间（毫秒）；总等待仍受任务剩余期限限制。网页登录或模型额度问题不触发浏览器切换。'),
  }).description('浏览器自动启动'),
  Schema.object({
    maxTextChars: integerWithDefault('maxTextChars').description('单条输入文字及单段回复的字符上限。'),
    maxReplyChars: integerWithDefault('maxReplyChars').description('回传到 QQ 的回复文字总字符上限。'),
    maxInputImages: integerWithDefault('maxInputImages').description('单条消息最多输入的图片数量。'),
    maxInputBytes: integerWithDefault('maxInputBytes').description('单张输入图片最大字节数。'),
    sendTimeoutMs: integerWithDefault('sendTimeoutMs').description('单次 QQ 文字发送确认超时（毫秒）。'),
    mediaSendTimeoutMs: integer('mediaSendTimeoutMs').description('QQ 媒体发送确认超时（毫秒）；留空时为 max(60000, 文字发送超时)。'),
  }).description('消息与传输限制'),
]);

module.exports = { Config };
