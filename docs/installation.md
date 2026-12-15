# 安装、扩展配对与数据迁移

首次部署先[安装插件](#安装插件)，再[加载浏览器扩展](#通过控制台安装-chrome--edge-扩展)。已有实例请先看[升级步骤](#更新插件与扩展)。

准备好 Koishi 4（`^4.18.0`）、Node.js 20.3+ 和已连接的 [QQ 适配器](operations.md#qq-适配器版本要求图片消息不能带空行)。在同一台电脑上安装 Chrome 或 Edge 120+。

## 安装插件

Koishi Desktop 在插件市场搜索 `chatgpt-bridge`。独立 npm 实例可在 `koishi.yml` 所在目录安装。若市场或 npm 尚未提供 0.8.1，见[本地包安装](#开发部署与安装验收)。

```bash
npm install koishi-plugin-chatgpt-bridge@0.8.1 --registry=https://registry.npmjs.org
```

先填私聊名单，再启用插件。要切换网页后台或模型，请同时填写管理账号。

| 配置 | 默认行为与注意事项 |
| --- | --- |
| `allowedUsers` | 必填，填写 QQ openid 列表。`['*']` 开放所有私聊 |
| `adminUsers` | 默认为空。只接受具体 openid，私聊仍须符合白名单 |
| `commandPermissions` | 默认分级。设为 `false` 会向获准用户开放管理命令 |
| `groupChat` | 默认关闭。开启后任意群成员 @ 机器人即可使用网页额度，不受私聊名单限制 |
| `groupChatShared` | 默认各成员独立。开启后同群共享话题与设置 |

详见[配置示例](../koishi.example.yml)和[命令权限](command-permissions.md)。

## 通过控制台安装 Chrome / Edge 扩展

1. 启用主桥和 `console` 后，用权限 4 级以上的账号打开 **浏览器扩展安装与连接**，选择 Chrome 或 Edge。没有控制台可[手动导出](#无控制台时手动导出扩展)。
2. Desktop 点击 **保存 Chrome / Edge 扩展 ZIP 到本机**。使用浏览器访问控制台时点 **下载 Chrome / Edge 扩展 ZIP**，Desktop 保存失败时也可用此方法。
3. 解压到固定文件夹，保留直接包含 `manifest.json` 的目录。在下表对应页面开启开发者模式并加载该目录。
4. 在同一浏览器用户配置中登录所需网站。向导显示 **浏览器已连接** 后，在 QQ 私聊机器人发送 `/bridge.help`，再按[使用手册](user-guide.md)开始对话。

| 浏览器 | 管理页面 | 操作 |
| --- | --- | --- |
| Chrome | `chrome://extensions` | 加载未打包的扩展程序 |
| Edge | `edge://extensions` | 加载解压缩的扩展 |

**ZIP 和扩展目录含当前实例的实际端口及配对令牌，请勿分享。** 远程控制台应使用 [Koishi Auth](https://koishi.chat/zh-CN/plugins/console/auth) 或等效访问控制，仅允许受信任的管理员下载。手动切换浏览器时先停用原扩展，配置[自动后备](#自动启动浏览器)时例外。

### 更新插件与扩展

**主桥和扩展一起更新。** 旧扩展即使显示在线，也可能无法领取 ChatGPT 任务。

1. 等任务结束，停止实例并[备份数据](#数据目录与迁移)。若还有 `mode: 'local'` 话题，先做[本地模型迁移](#安装本地模型插件)。
2. 保留原 `dataDir` 和令牌，更新主桥后启动实例。刷新控制台，重新获取配对 ZIP 或用脚本重新导出。
3. 完整覆盖原扩展目录，在扩展管理页点击「重新加载」。有后备浏览器时两端都要更新。核对向导与扩展弹窗版本。

从 Chat / Work 分开的版本升级后，用 `/chat` 核对话题。

- **历史**　选中的分支沿用原编号，另一分支有历史或设置时，名称后加「（旧聊天）」或「（旧工作）」。用 `/chat 编号` 切换。已关闭的话题保持关闭。
- **设置**　原工作话题未指定强度时继续跟随网页。数字档位已停用，请管理员用 `/admin reasoning medium` 等命令重设，或用 `/admin reasoning default` 跟随网页。
- **技能**　在 ChatGPT 话题用 `/skill 名称`。移除旧菜单的 `/mode` 按钮，按需改用 `/bridge.skill` 或 `/bridge.chat.new`。

会话文件下次成功保存时升级为 v3。回退前先停用实例，恢复升级前的备份。早期 0.8.1 测试包写入的 v3 可能缺少分支信息，请用 `/task retry 任务编号` 精确取回旧回复。详见[迁移规则](runtime.md#状态落盘)和[更新记录](release-notes.md)。

## 数据目录与迁移

省略 `dataDir` 和 `skillsDir` 时，分别使用 `<实例>/data/chatgpt-bridge/` 和 `<dataDir>/skills/`。自定义路径须非空，相对路径从实例目录解析。自定义技能目录须已存在，授权用户可查看技能正文。

1. 停止实例，完整备份数据目录，包括 `conversations.json`、`jobs/`、`skills/` 和 `web-bridge-token`。仅复制会话文件会丢失图片与结果。另存外部技能目录，按需保留旧 `lmstudio/`、`presets/`。
2. 原地迁移可将 `dataDir` 设为原目录的绝对路径。迁机时将备份复制到空目录，核对 `skillsDir`。不同实例不要合并或共用数据目录。
3. 启动实例，重新导出、加载扩展，运行 [doctor](operations.md#只读诊断)。检查 `/chat`、`/task` 和新消息。

## 无控制台时手动导出扩展

先启动插件，在 **Koishi 实例目录**运行已安装版本的脚本。默认复用原令牌，导出到 `<dataDir>/browser-extension/`。按[浏览器安装步骤](#通过控制台安装-chrome--edge-扩展)加载此目录，更新时重新导出并重载。

```bash
node node_modules/koishi-plugin-chatgpt-bridge/scripts/install-browser-extension.cjs
```

自定义目录和端口时，请将示例替换为实例实际值。

```bash
node node_modules/koishi-plugin-chatgpt-bridge/scripts/install-browser-extension.cjs --instance-dir "/实际路径/Koishi 实例" --data-dir "data/my-gpt" --port 5142
node node_modules/koishi-plugin-chatgpt-bridge/scripts/doctor.cjs "/实际路径/Koishi 实例/data/my-gpt"
```

- 在其他目录运行时用脚本绝对路径并传 `--instance-dir`。不要把 `Koishi.app/Contents/MacOS` 当作实例目录。
- 省略 `--port` 时读取 `web-bridge-port`，无记录用 5141。`webBridgePort: 0` 时先启动实例获取实际端口，端口变化后重新导出。
- `--output` 可指定插件包外的空目录或工具已管理的目录。相对路径以实例目录为准。

### 命令提示 npm E404

setup 和 doctor 随主桥提供。优先使用上面的本地脚本。如用 npx 调用已发布版本，请加 `--package=koishi-plugin-chatgpt-bridge@版本号`，版本与实例一致。

## 自动启动浏览器

默认关闭。先在要使用的浏览器中分别加载同一实例导出的扩展并登录网页，每种浏览器只启用一个配对用户配置。以下示例在 `chatgpt-bridge` 中设 Chrome 为首选、Edge 为后备。

```yaml
autoLaunchBrowser: true
browserType: chrome
browserProfileDirectory: 'Profile 1'
browserFallbacks:
  - browserType: edge
    browserProfileDirectory: 'Default'
browserLaunchTimeoutMs: 30000
```

- **用户配置**　在 `chrome://version` 或 `edge://version` 查看「个人资料路径」，将[路径末段](https://chromium.googlesource.com/chromium/src/+/HEAD/docs/user_data_dir.md)填入 `browserProfileDirectory`。留空由浏览器选择。
- **启动位置**　Koishi 所在系统用户需有可用桌面。macOS 和 Windows 自动查找常见路径。其他情况在各自的 `browserExecutablePath` 填写可执行文件绝对路径，如 macOS 的 `.app/Contents/MacOS/` 下的程序或 Windows 的 `.exe`。
- **后备顺序**　插件启动和任务提交前检查扩展心跳。首选浏览器启动失败或连接超时才尝试后备。`browserFallbacks` 可留空或填写另一种浏览器。每个浏览器默认最多等 30 秒，总等待受任务剩余期限限制。
- **切换条件**　仅在提交前切换。登录、验证、页面异常或额度问题不会触发切换。等待请求共用启动过程，全部取消或插件停用时停止尝试，保留已打开的浏览器。

## 安装配套插件

在 Koishi 市场搜索配置键，或按需在独立 npm 实例运行对应命令。

| 配置键 | 用途 | 安装命令 |
| --- | --- | --- |
| [`lmstudio`](https://github.com/Mlnikko/Koishi-LMStudio) | 本地模型对话 | `npm install koishi-plugin-lmstudio` |
| [`qq-button-menu`](https://github.com/Mlnikko/Koishi-QQ-Button-Menu) | QQ 指令按钮与帮助分类 | `npm install koishi-plugin-qq-button-menu` |
| [`danbooru`](https://github.com/Mlnikko/Koishi-Danbooru) | 随机抽图、图库、日榜，可将 `/anime` 加入菜单 | `npm install koishi-plugin-danbooru` |

### QQ 消息按钮菜单

启用 `qq-button-menu` 后，在控制台 **QQ 消息按钮菜单** 或 `koishi.yml` 的 `plugins.qq-button-menu` 配置 `buttons` 和 `enabledSections`。用 `/bridge.help` 打开主桥分类。见[菜单用法](commands.md#qq-消息按钮菜单)和[配置示例](../koishi.example.yml)。

从 `qq-panel` 开发版迁移时改用 `qq-button-menu` 配置键，保留原 `dataDir`。默认文件为 `data/qq-panel/panel.json`。

## 安装本地模型插件

启动 LM Studio 服务，启用[配套插件](#安装配套插件)中的 `lmstudio`，按需配置 `baseUrl`、`apiKey`、`model` 和预设，再发送 `/lm 消息`。

从 0.8.0 起主桥已移除本地模式。升级前先备份，移出 `conversations.json` 中的 `mode: 'local'` 记录，避免阻止启动。主桥保留并跳过旧本地任务目录，忽略 `koishi.yml` 中的 `lmStudio*` 配置。请把相关设置迁到独立插件。

## 开发部署与安装验收

**本地包**　在源码目录运行 `npm ci --ignore-scripts` 和 `npm run check:package`。通过[隔离安装验收](publishing.md#本地验证)后，在独立 npm 实例目录安装。

```bash
npm install "/源码目录/dist/koishi-plugin-chatgpt-bridge-0.8.1.tgz"
```

**源码链接**　将实例的 `node_modules/koishi-plugin-chatgpt-bridge` 链接到源码，配置键仍用 `chatgpt-bridge`。在源码目录运行 `npm ci --ignore-scripts`，启动实例后导出扩展。

```bash
npm run setup:extension -- --instance-dir "/实际路径/Koishi 实例"
```

旧 `node scripts/setup-web-bridge.cjs [端口] [dataDir]` 默认用源码 `data/`，写入源码 `browser-extension/config.js`。仅沿用该布局的实例使用。

安装后核对主桥和扩展版本及连接。在测试账号验证短文字、图片、续聊、`/chat new`，按需检查技能、群 @ 和重启保存。真实网页、QQ 送达及系统环境与自动化验收分开记录。
