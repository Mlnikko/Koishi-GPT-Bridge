'use strict';
const { Schema } = require('koishi');
const { WEB_PROVIDERS } = require('./web-providers.cjs');

const integer = (min, max = Number.MAX_SAFE_INTEGER) => Schema.number().min(min).max(max).step(1);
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
      .description('群内共享会话：开启后，同群成员共用当前话题、上下文和会话设置；关闭时各成员独立。私聊与群友记忆不受影响。'),
    notifyProgress: Schema.boolean().default(false).description('发送简短的接收确认和长任务提醒。用户可用 /notify 单独设置。'),
  }).description('使用权限与通知'),
  Schema.object({
    commandPermissions: Schema.boolean().default(true)
      .description('启用命令权限分级。普通用户使用日常功能，开发/管理账号可维护资源、选择后台和模型、管理群共享会话；关闭恢复旧版开放模式。'),
    adminUsers: Schema.array(Schema.string().pattern(/\S/)).default([])
      .description('开发/管理账号的 QQ openid，不支持 *。空数组不授予全局管理权限；私聊仍须符合 allowedUsers。群聊与私聊的 openid 可能不同，需分别配置。'),
  }).description('命令权限'),
  Schema.object({
    groupFriendGroups: Schema.array(Schema.string().pattern(/\S/)).default([])
      .description('启用群友模式的群 channelId / openid，空数组关闭。不支持 *；独立于 groupChat。需 QQ 开启全量消息并使用支持的适配器。'),
    groupFriendAdmins: Schema.array(Schema.string().pattern(/\S/)).default([])
      .description('可管理群友模式的用户 openid；群主和群管理员也可管理，不支持 *。'),
    groupFriendProvider: Schema.union(['chatgpt', 'gemini', 'deepseek', 'lmstudio'])
      .description('群友默认后台；留空跟随 defaultWebProvider。选择 lmstudio 需安装并启用 koishi-plugin-lmstudio，使用 lmStudioModel。'),
    groupFriendProbability: Schema.number().min(0).max(1).default(0.02).description('普通群消息随机回复概率；0 只在 @ 时回复。'),
    groupFriendCooldownMs: integer(0, 2147483647).default(60000).description('随机插话冷却时间（毫秒）。'),
    groupFriendHourlyLimit: integer(0, 1000).default(10).description('每群每小时随机回复任务上限；0 禁止随机回复。'),
    groupFriendHistoryMessages: integer(1, 1000).default(100).description('每群最近消息保留条数，含机器人已发送的回答。'),
    groupFriendHistoryHours: integer(1, 720).default(24).description('群消息保留小时数，过期消息不再进入上下文。'),
    groupFriendContextChars: integer(1000, 64000).default(10000).description('群友提示词总字符预算；本地后台同时受 lmStudioHistoryChars 限制。'),
  }).description('群友模式'),
  Schema.object({
    dataDir: Schema.string().description('数据目录，可留空。新安装默认使用 Koishi 实例的 data/codex-image-local；相对路径从实例目录解析。'),
    skillsDir: Schema.string().description('外部技能库，可留空。指定时目录须已存在，仅读取 SKILL.md；相对路径从实例目录解析。'),
    retentionDays: integer(0).default(0).description('已结束任务保留天数；0 表示永久保留。会话历史另行保存。'),
  }).description('本机数据'),
  Schema.object({
    defaultWebProvider: Schema.union(Object.keys(WEB_PROVIDERS)).default('chatgpt').description('新话题的默认网页后台；已有话题使用 /admin provider 切换。'),
    webBridgePort: integer(0, 65535).default(5141).description('浏览器桥接端口。只监听 127.0.0.1，须与扩展配置一致；0 为系统分配，先启动实例再生成扩展。'),
    replyTimeoutMs: integer(1, 2147483647).default(300000).description('模型处理和结果收集超时（毫秒）；QQ 回复窗口过期后，完整结果保留供 /task retry 取回。'),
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
    browserLaunchTimeoutMs: integer(1000, 60000).default(30000).description('每个浏览器等待扩展连接的最长时间（毫秒）；总等待仍受任务剩余期限限制。网页登录或模型额度问题不触发浏览器切换。'),
  }).description('浏览器自动启动'),
  Schema.object({
    lmStudioBaseUrl: Schema.string().default('http://127.0.0.1:1234/v1').description('LM Studio 本机 HTTP 服务，只接受回环地址和 /v1 路径。'),
    lmStudioApiKey: Schema.string().role('secret').description('LM Studio 认证令牌；未启用认证时留空。'),
    lmStudioModel: Schema.string().description('默认模型编号；留空时可在 QQ 使用 /admin model 选择。'),
    lmStudioPresetsDir: Schema.string().description('可选。将目录里的 LM Studio 预设开放给获准使用机器人的 QQ 用户，例如 ~/.lmstudio/config-presets。'),
    lmStudioDefaultPreset: Schema.string().description('未手动设置的普通本地会话使用此预设，可填插件预设名或 lmstudio/桌面预设名。'),
    lmStudioMaxTokens: integer(1, 32768).default(2048).description('单次回复最大 token 数。'),
    lmStudioHistoryTurns: integer(1, 100).default(20).description('最多保留多少轮问答。'),
    lmStudioHistoryChars: integer(1500, 256000).default(12000).description('历史、预设、技能和本次消息的字符预算。'),
    lmStudioHistoryImages: integer(1, 100).description('历史图片数量上限；留空时为 max(4, 单次图片上限)，不可小于单次上限。'),
    lmStudioHistoryImageBytes: integer(1).description('历史图片总字节上限；留空时为 max(20 MB, 单次图片总上限)。'),
  }).description('LM Studio 本地模型（需安装并启用可选插件 koishi-plugin-lmstudio）'),
  Schema.object({
    maxTextChars: integer(16).default(1500).description('单条输入文字及单段回复的字符上限。'),
    maxReplyChars: integer(1).default(6000).description('回传到 QQ 的回复文字总字符上限。'),
    maxInputImages: integer(1, 10).default(2).description('单条消息最多输入的图片数量。'),
    maxInputBytes: integer(1).default(10485760).description('单张输入图片最大字节数。'),
    sendTimeoutMs: integer(1, 2147483647).default(20000).description('单次 QQ 文字发送确认超时（毫秒）。'),
    mediaSendTimeoutMs: integer(1, 2147483647).description('QQ 媒体发送确认超时（毫秒）；留空时为 max(60000, 文字发送超时)。'),
  }).description('消息与传输限制'),
]);

module.exports = { Config };
