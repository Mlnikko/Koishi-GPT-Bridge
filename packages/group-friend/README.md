# Koishi Group Friend

独立解耦的 QQ 群共享记忆与随机插话群友插件。支持在白名单 QQ 群采集全量文本上下文、按概率与限频自然插话，以及管理员通过 `@机器人 /groupfriend [status|on|off|clear|provider 后台]` 实时控制。

- 使用 `provider: lmstudio` 时只需启用 `koishi-plugin-lmstudio`，**无需安装 `chatgpt-bridge` 或浏览器扩展**。
- 使用 `provider: chatgpt | gemini | deepseek` 时自动通过 `ctx.chatgptBridge.web` 执行，并在随机插话时礼让主桥的显式对话队列。
- 默认 `dataDir: data/chatgpt-bridge/group-memory`，无缝沿用旧版主桥的群记忆与去重记录。
