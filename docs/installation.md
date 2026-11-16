# 安装、扩展配对与数据迁移

需要 Koishi 4.18.x（声明兼容 `^4.18.0`）、Node 20+，以及已连接的 QQ 适配器。
网页模式还需要同机 Chrome / Edge 120+ 和已登录的 ChatGPT、Gemini 或 DeepSeek；工作模式的原生技能须先在网页账号安装。
LM Studio 模式直接访问同机模型服务，无需网页登录。插件不启动浏览器或模型进程。

## 从市场或 npm 安装

在 Koishi 插件市场搜索 `chatgpt-bridge`，包名为 `koishi-plugin-chatgpt-bridge`。

0.5.0 起对外名称为 **Koishi AI Chat Bridge**，浏览器扩展名为 **Koishi AI Chat Bridge 网页连接器**。包名、配置键、命令和数据路径保持兼容。
首次发布或新版本收录可能延迟。独立 npm 管理的 Koishi 实例也可在实例目录安装：

```bash
npm install koishi-plugin-chatgpt-bridge@0.5.2 --registry=https://registry.npmjs.org
```

Koishi Desktop 实例的依赖由其插件市场管理，等待市场收录后安装。
启用插件前，在配置表单中填写 `allowedUsers`：

- 填入允许私聊使用的 QQ openid；`*` 表示所有私聊用户。
- 命令权限 `commandPermissions` 默认开启。请在 `adminUsers` 填写开发/管理账号；空数组只开放普通用户功能。后台、具体模型、公共库维护和共享群会话管理需管理权限，完整分工见[命令权限](command-permissions.md)。设为 `false` 可恢复旧版开放命令。
- 群聊默认关闭。开启 `groupChat` 后，任何群成员 @ 机器人即可调用，不受私聊白名单限制。
- `groupChatShared` 控制群内会话共享，默认关闭、各成员独立；开启后同群共用当前话题、上下文和会话设置。私聊不受影响，切换时保留两种模式各自的历史。
- 群友模式通过 `groupFriendGroups` 单独启用，支持共享文本记忆和随机回复；需全量消息事件，配置及验证步骤见[群友模式](group-friend.md)。
- 数据目录、外部技能库、网页端口、模型连接、超时和消息大小均可在表单中配置。
- LM Studio 认证令牌使用隐藏输入；仍应妥善保管实例配置和运行数据。

QQ 适配器由实例单独安装、配置。本插件只接收 QQ 消息，不提供平台登录；图片消息要求底层
`@satorijs/adapter-qq >=4.13.0`，详见 [运维说明](operations.md#qq-适配器版本要求图片消息不能带空行)。

## 安装本地发行包进行验收

先在本仓库运行：

```bash
npm ci --ignore-scripts
npm run check
npm test
npm run check:package
```

最后一条命令会生成 `dist/koishi-plugin-chatgpt-bridge-0.5.2.tgz` 和验证记录。
它在临时目录安装该 tarball 和真实 Koishi，验证加载、配置约束、HTTP 健康检查、扩展生成与配对。
不向网页或 QQ 提交消息。

手动验收时，在一个独立的 Koishi 测试实例目录安装发行包，路径换为本机实际位置：

```bash
npm install "/绝对路径/koishi-plugin-chatgpt-bridge-0.5.2.tgz"
```

此命令用于隔离的 npm 测试实例；已有 Koishi Desktop 实例的依赖应由其插件市场管理。
不要在运行中的正式实例混用包管理器来替换依赖。

## 通过控制台安装 Chrome / Edge 扩展

从插件市场安装后，默认通过 Koishi 控制台完成安装，无需终端命令：

1. 填写私聊白名单、保存配置并启用插件。
2. 点击插件配置页上方的 **浏览器扩展安装与连接** 页面链接（也可从左侧菜单进入）。
3. 在向导中选择 Chrome 或 Edge。Koishi Desktop 中点击 **保存 Chrome / Edge 扩展 ZIP 到本机**，在系统「另存为」窗口选择保存位置，保存成功后可点击 **复制 ZIP 路径**；独立浏览器中点击 **下载 Chrome / Edge 扩展 ZIP**，直接触发浏览器下载，在下载记录选择「在文件夹中显示」。找到 ZIP 并解压到固定文件夹，文件夹内须直接包含 `manifest.json`；请保留此文件夹。
4. 在同机 Chrome 地址栏打开 `chrome://extensions`，开启「开发者模式」并点击「加载未打包的扩展程序」（部分版本称「加载已解压的扩展程序」）；Edge 则打开 `edge://extensions`，开启「开发人员模式」并点击「加载解压缩的扩展」。选择上一步的文件夹。
5. 在安装扩展的同一浏览器用户配置中登录 ChatGPT。回到安装向导，确认 **浏览器已连接**，然后在 QQ 私聊机器人发送 `/help`。

Chrome 与 Chromium 版 Microsoft Edge 使用同一份扩展、配对配置和安装目录，无需单独下载 Edge 版。
在 Edge 中打开向导时默认选择 Edge；在 Koishi Desktop 内置窗口中可手动选择。
切换浏览器前，先停用原浏览器中的此扩展；同一 Koishi 实例同时只启用一份扩展，避免重复领取任务。
扩展使用的接口与清单兼容性见 [Microsoft 官方说明](https://learn.microsoft.com/en-us/microsoft-edge/extensions/developer-guide/port-chrome-extension)，手动加载方法见 [Edge 安装说明](https://learn.microsoft.com/en-us/microsoft-edge/extensions/getting-started/extension-sideloading)。

向导从当前运行实例生成配对配置，自动使用实际端口（包括配置为 0 时分配的端口）和自定义 `dataDir`。
请在运行 Koishi 的同一台电脑上解压 ZIP 并加载扩展。解压位置由你选择，后续更新时覆盖同一扩展文件夹。
无需查找 `node_modules`，也无需把安装命令放进 Koishi Desktop 打开的终端执行。
只使用 LM Studio 本地模式时可以跳过此流程。

看不到菜单时，确认本插件和 Koishi 的 `console` 插件都已启用；管理员权限要求与插件配置一致。
扩展文件夹与 ZIP 含本机配对信息，请勿分享或放到公开附件中。原桥接接口继续使用令牌认证。
更新插件并重启 Koishi 后，从向导重新获取 ZIP，解压覆盖原扩展文件夹，再在所用浏览器的扩展管理页点击重新加载。

Koishi Desktop 在 macOS / Windows 中使用系统「另存为」窗口，ZIP 保存位置和文件名由你选择；只有文件保存成功后才显示路径。取消选择不会生成文件，覆盖已有 ZIP 时由系统窗口提示确认。Chrome / Edge 直接使用浏览器下载，保存位置遵循浏览器的下载设置。
保存失败时会显示具体原因，可重试或在 Chrome / Edge 中打开同一控制台下载 ZIP。权限不足时请使用管理员账号，接口未就绪时重启 Koishi 并刷新页面。

### 下载来源与后续升级

扩展代码就在通过市场安装的 npm 包中。点击获取 ZIP 时，由当前 Koishi 实例生成文件；Desktop 直接保存到本机，独立浏览器通过下载保存。
无需访问单独的下载服务器，也无需另找源码仓库附件。ZIP 只包含扩展代码和这台机器的配对配置，不包含会话、任务或 QQ 登录凭据。

后续更新同一个 npm 插件包即可。用户在市场更新插件并重启后，回到向导获取新版 ZIP，解压覆盖原文件夹，
再在所用浏览器的扩展管理页点击「重新加载」。手动加载的扩展需要这一步，不会随 Koishi 插件自动替换。
保留原数据目录和扩展文件夹；在向导确认「浏览器已连接」后即可继续使用原有会话。
各版本变更和具体升级步骤见 [更新记录](release-notes.md)。

## 无控制台时手动导出扩展

先启动 Koishi 插件，再在 **实例目录（koishi.yml 所在目录）**运行：

```bash
npx --yes --package=koishi-plugin-chatgpt-bridge@0.5.2 koishi-gpt-bridge-setup
```

默认生成目录为 `<实例>/data/codex-image-local/browser-extension/`。
命令只复制发行包中的扩展代码，再使用这台机器的数据目录生成 `config.js`。
已有令牌保持不变，终端不会输出令牌内容。生成的目录可重复更新；其他非空目录不会被覆盖。
该目录由工具管理，请将个人文件放到别处。

在 Chrome 的 `chrome://extensions` 开启「开发者模式」，选择「加载未打包的扩展程序」；Edge 则在 `edge://extensions` 开启「开发人员模式」，选择「加载解压缩的扩展」。加载命令输出的目录。
更新后重复生成并点击重新加载。保持所用浏览器和 Koishi 运行，打开弹窗检查两端版本和连接。

从其他目录运行时，指定实例位置（`koishi.yml` 所在目录）：

```bash
npx --yes --package=koishi-plugin-chatgpt-bridge@0.5.2 koishi-gpt-bridge-setup --instance-dir "/实际路径/Koishi 实例"
```

macOS Koishi Desktop 的默认实例通常位于以下位置；如果使用其他实例，替换最后的 `default`：

```bash
npx --yes --package=koishi-plugin-chatgpt-bridge@0.5.2 koishi-gpt-bridge-setup --instance-dir "$HOME/Library/Application Support/Koishi/Desktop/data/instances/default"
```

插件已经安装在实例中时，也可以直接运行实例内的脚本，复用已安装版本，无需 npm 下载：

```bash
node "/实际路径/Koishi 实例/node_modules/koishi-plugin-chatgpt-bridge/scripts/install-browser-extension.cjs" --instance-dir "/实际路径/Koishi 实例"
```

自定义配置须与 Koishi 一致；相对 `dataDir`、`skillsDir` 均从实例目录解析：

```bash
npx --yes --package=koishi-plugin-chatgpt-bridge@0.5.2 koishi-gpt-bridge-setup --data-dir "data/my-gpt" --port 5142
npx --yes --package=koishi-plugin-chatgpt-bridge@0.5.2 koishi-gpt-bridge-doctor "data/my-gpt"
```

`--output` 可指定另一个空目录或由本工具生成的目录。扩展不得导出到 npm 管理的插件包目录。
端口默认读取实际数据目录里的 `web-bridge-port`，无记录时用 5141；若配置端口为 0，须先启动插件取得实际端口。

换电脑时重新生成本机扩展配置。扩展 `config.js` 和数据目录里的 `web-bridge-token` 均为私密文件，
不可放入公开发行包、截图或共享附件。

### 命令提示 npm E404

`koishi-gpt-bridge-setup` 和 `koishi-gpt-bridge-doctor` 是 `koishi-plugin-chatgpt-bridge` 包的两个命令，
并非独立 npm 包。缺少 `--package` 且当前目录没有安装这些命令时，npm 会按命令名查找包并报 E404。
使用上面包含完整包名的命令，或直接运行已安装插件内的脚本。`--no-install` 不能代替包名指定。

终端显示的 `Koishi.app/Contents/MacOS` 是应用程序目录。请切换到 `koishi.yml` 所在目录，
或显式传入 `--instance-dir`；自定义 `dataDir` 时同时传入对应的 `--data-dir`，以便复用运行中插件的同一令牌。
安装工具在无法确认默认实例目录时会停止，不在当前目录另建配对数据。

## 旧版源码链接部署升级

旧版默认把会话、原图、预设、技能和令牌保存在源码项目的 `data/`。
继续通过源码链接加载时，插件检测到这些记录会沿用原目录，并在实例日志中提示。
新旧目录都有记录且没有显式 `dataDir` 时会停止加载，要求选择目录，不会合并或静默切换会话。

**将源码链接切换成 npm 安装之前，先确定实际数据目录，并选择以下一种方式：**

1. 保留原数据位置：在 Koishi 配置中将 `dataDir` 设置为原目录的绝对路径，再切换包来源。
   保留该目录以及它所在的旧项目，后续版本继续使用同一份会话和令牌。
2. 迁至实例目录：停止实例，确认旧桥接进程已结束，完整备份并复制原 `data/` 到
   `<实例>/data/codex-image-local/`。目标须为空，不要与另一份数据合并。
   将 `dataDir` 显式设置为该新路径，然后启动新版插件。原目录保留作备份。

切换后将 `koishi.yml` 中的旧配置键 `codex-image-local` 改为 `chatgpt-bridge`，保留配置值和实例后缀。
不要同时启用新旧两个配置，否则会同时监听同一端口和处理消息。

必须复制整个数据目录，包括 `conversations.json`、`preferences.json`、`jobs/`、`lmstudio/`、
`prompts/`、`presets/`、`skills/` 和 `web-bridge-token`；仅复制会话 JSON 会缺失原图或任务结果。
外部 `skillsDir` 不属于这份目录，保持其原路径或单独调整配置。

重跑扩展生成命令，传入同一个 `dataDir`，加载或重载输出的扩展，再执行 doctor。
数据复制保留原令牌；不要另建空目录运行旧安装脚本来生成第二个令牌。
最后在 QQ 查看 `/chat`、`/task`，确认原会话、模型、技能和预设仍可恢复，再验证一条新消息。

本次发布适配不会自动移动或删除任何现有部署的数据，也不会重启正在运行的实例。

## 开发时使用源码链接

仍可将源码链接至实例的 `node_modules/koishi-plugin-chatgpt-bridge`，使用 `chatgpt-bridge` 配置键。
已有 `koishi-plugin-codex-image-local` 链接可继续使用旧配置键，切换时按上面的迁移步骤处理。首次安装需在源码目录运行
`npm ci --ignore-scripts`，安装用于配置表单的 Koishi 依赖。

在源码目录使用：

```bash
npm run setup:extension -- --instance-dir "/实际路径/Koishi 实例"
```

旧的 `node scripts/setup-web-bridge.cjs [端口] [dataDir]` 保留原行为：默认使用源码 `data/`，
把配置写入源码 `browser-extension/config.js`。已有部署可以继续使用；新安装优先使用实例目录导出方式。

## 安装后验收

1. doctor 显示插件为 0.5.2、浏览器在线且空闲；所用浏览器的扩展弹窗确认扩展也为 0.5.2。
2. QQ 私聊验证普通文字、图片、同一会话续聊及 `/chat new`；群聊启用时验证 @ 门槛。
3. 工作模式验证网页原生技能；本地模式验证模型选择和上下文保存。
4. 重启后确认原会话及令牌保持，升级包后扩展目录仍可重新加载。

自动化打包验收覆盖隔离 Koishi、配置、文件和 HTTP 边界；真实浏览器、QQ、模型及 Windows 现场需分别验收。
