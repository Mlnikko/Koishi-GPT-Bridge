# 安装、扩展配对与数据迁移

需要 Koishi 4（peer 依赖 `^4.18.0`）、Node.js 20+ 和已连接的 QQ 适配器。
网页模式还需要同机 Chrome / Edge 120+ 和已登录的网页账号，可按下文配置自动启动浏览器；本地模式需安装并启用可选的 `koishi-plugin-lmstudio` 插件并自行启动 LM Studio 服务。

## 安装插件

在 Koishi 插件市场搜索 `chatgpt-bridge`。独立 npm 实例也可在实例目录安装：

```bash
npm install koishi-plugin-chatgpt-bridge@0.7.1 --registry=https://registry.npmjs.org
```

Koishi Desktop 的依赖由插件市场管理。启用前填写：

| 配置 | 说明 |
| --- | --- |
| `allowedUsers` | 必填，允许私聊的 QQ openid 列表；`*` 允许所有私聊用户 |
| `adminUsers` | 管理账号的明确 openid 列表，默认空，不支持 `*`；私聊仍需符合白名单 |
| `commandPermissions` | 默认 `true`，区分普通与管理账号；设为 `false` 恢复旧版开放命令 |
| `groupChat` | 默认关闭；开启后群成员 @ 即可调用，不受私聊白名单限制 |
| `groupChatShared` | 默认关闭，各成员独立；开启后同群共享话题与设置 |
| `groupFriendGroups` | 默认空，按群启用群友模式，需先接入全量群消息 |

详细规则见[命令权限](command-permissions.md)、[群友模式](group-friend.md) 和[配置示例](../koishi.example.yml)。
图片发送要求底层 `@satorijs/adapter-qq >=4.13.0`，见[适配器说明](operations.md#qq-适配器版本要求图片消息不能带空行)。

## 安装本地模型插件

在 Koishi 插件市场搜索安装 `lmstudio`（或通过 npm 安装 `koishi-plugin-lmstudio`）并启用。按需在该插件中设置 `baseUrl`、`apiKey`、`model` 和预设等参数，然后在 QQ 发送 `/lm 消息` 开始本机对话。[LM Studio 插件和独立使用说明](https://github.com/Mlnikko/Koishi-LMStudio)

升级后，主桥会从话题列表中停用旧版本地话题。原先选中这类话题时，普通消息会收到提示。发送 `/lm 消息` 可开始新的本机对话，发送 `/chat new` 或 `/chat use 编号` 可明确切换到网页对话。旧本地记录保留在原数据目录作为归档。

## 安装群画廊与独立扩展插件

群画廊（`koishi-plugin-group-gallery`）是一个可选 Koishi 插件，当前从本仓库源码构建安装。在仓库根目录运行 `npm run pack:plugins`，再在使用 npm 管理依赖的 Koishi 实例目录执行：

```bash
npm install "/仓库路径/dist/plugins/koishi-plugin-group-gallery-0.1.1.tgz"
```

Coser 盲盒（`koishi-plugin-coser`）与 Danbooru 插画（`koishi-plugin-danbooru`）可按需独立安装与启停。启用 QQ 消息按钮菜单后，可把 `/coser`、`/anime` 等指令加到菜单中。

在 `koishi.yml` 的 `plugins` 下按需启用：

```yaml
plugins:
  group-gallery:
    dataDir: data/chatgpt-bridge
  coser:
    dataDir: data/coser
```

- **群画廊**需要现有画廊服务。新安装在插件表单中填写 `url`、`groupId` 和 `key`。上面的最小配置适用于原数据目录中已有 `gallery-upload.json` 的实例。重启后插件会继续处理该目录的 `gallery-outbox/`。收到新图需要同时启用主桥。字段格式见[运维说明](operations.md#可选服务配置)。
- **从内置群画廊升级**时，先等在途任务完成并停止旧实例，保留完整数据目录。在 `group-gallery` 的 `dataDir` 中填写 `gallery-outbox/` 的父目录。画廊沿用原发布地址与群标识即可续传。

### QQ 消息按钮菜单

独立项目 `Koishi-QQ-Button-Menu` 的 npm 包名为 `koishi-plugin-qq-button-menu`。从源码部署时，在该项目目录运行 `npm pack`，再从 Koishi 实例目录安装生成的包。

```bash
npm install "/源码路径/Koishi-QQ-Button-Menu/koishi-plugin-qq-button-menu-0.1.0.tgz"
```

在 `koishi.yml` 的 `plugins` 中加入 `qq-button-menu`。在控制台左侧打开 **QQ 消息按钮菜单**，或直接配置 `buttons` 和 `enabledSections`。同时启用主桥后，`/bridge.help` 可以打开带主桥帮助分类的菜单。见[菜单用法](commands.md#qq-消息按钮菜单)和[配置示例](../koishi.example.yml)。

从 `qq-panel` 开发版切换时，将配置移到 `qq-button-menu` 下，并沿用原 `dataDir`。默认保存位置为 `data/qq-panel/panel.json`。

## 通过控制台安装 Chrome / Edge 扩展

1. 启用插件，打开配置页上方或左侧菜单的 **浏览器扩展安装与连接**。
2. 选择 Chrome 或 Edge，点击 **生成配对扩展文件夹**。向导会在运行 Koishi 的电脑上将扩展写入 `<dataDir>/browser-extension/`，并显示完整路径。
3. 点击 **复制路径并打开扩展管理页**。已配置 `browserProfileDirectory` 或自定义浏览器路径时，向导会使用所选浏览器对应的配置。如果无法自动打开，使用向导显示的 `chrome://extensions` 或 `edge://extensions` 地址。
4. 在 Chrome 开启「开发者模式」并点击「加载未打包的扩展程序」，或在 Edge 开启「开发人员模式」并点击「加载解压缩的扩展」。选择生成的文件夹。Windows 可将路径粘贴到目录选择器的地址栏，macOS 可按 `⌘⇧G` 再粘贴路径。
5. 在同一浏览器用户配置中登录所需的 ChatGPT、Gemini 或 DeepSeek。回到向导确认 **浏览器已连接**，在 QQ 发送 `/bridge.help`。

生成的目录使用当前实例的实际端口和配对信息，支持自定义 `dataDir` 和动态端口。请保留此目录，浏览器会继续从这里加载扩展。
两种浏览器共用同一份扩展。手动切换时先停用原浏览器中的扩展；配置下文的自动后备浏览器时，可在两种浏览器中启用当前扩展，由插件选择一个执行任务。只使用 LM Studio 可跳过。
看不到入口时确认本插件和 `console` 插件已启用，并使用具有配置管理权限的控制台账号。

### 使用 ZIP 安装

在向导展开 **通过 ZIP 安装或更新原解压目录**。Koishi Desktop 可以在系统窗口选择 ZIP 保存位置，独立浏览器使用正常下载。将 ZIP 解压到固定位置，再到扩展管理页加载直接包含 `manifest.json` 的文件夹。Desktop 保存失败时，也可用 Chrome 或 Edge 打开同一控制台下载。

扩展目录与 ZIP 含本机配对信息，请勿公开分享。

### 更新插件与扩展

等待当前任务结束，更新插件并重启实例。使用向导生成的文件夹时，在向导重新生成扩展，再到扩展管理页点击「重新加载」。使用原 ZIP 解压目录时，获取新版 ZIP 并覆盖原目录，再点击「重新加载」。如果从旧 ZIP 目录迁移到向导生成的目录，先停用原目录加载的扩展，再加载新目录。
保留原数据目录与配对令牌，核对向导中的连接和两端版本。0.5.2 升级需配置 `adminUsers`；完整变化见[更新记录](release-notes.md)。

## 自动启动浏览器

完成扩展安装和网页登录后，在 Koishi 插件配置的「浏览器自动启动」中开启 `autoLaunchBrowser`，通过下拉框选择首选浏览器，在 `browserFallbacks` 表格中添加后备浏览器：

```yaml
autoLaunchBrowser: true
browserType: chrome                   # 首选，也可选 edge
browserProfileDirectory: 'Profile 1'    # 首选浏览器的用户配置目录名
browserFallbacks:
  - browserType: edge
    browserProfileDirectory: 'Default' # 后备浏览器独立填写
browserLaunchTimeoutMs: 30000          # 每个浏览器的连接等待上限
```

插件启动时会等待扩展连接，未连接则打开首选浏览器；首选未安装、启动失败或扩展连接超时后尝试后备浏览器。当前支持 Chrome 与 Edge，后备不能和首选重复，留空只尝试首选。每个浏览器默认最多等待 30 秒，总等待仍受任务剩余期限限制；连接成功后才提交任务。网页登录、人工验证、网页结构和模型额度问题不会触发浏览器切换。

网页任务执行前确认新心跳，浏览器退出后下一条网页请求可重新启动；已有浏览器保持连接时直接沿用。多个等待请求共用一次启动顺序，全部浏览器失败后一分钟内沿用失败原因，避免反复打开窗口。所有等待请求取消或插件停用后，不再启动后续浏览器。该功能默认关闭，本地模型请求不调用浏览器启动流程。

配置后备时，首选和后备浏览器都须安装同一实例导出的当前扩展，并在各自用户配置中登录网页。需要重新导出并加载扩展，旧版扩展不能参与自动后备。桥接只向当前选中的浏览器派发任务，另一个扩展显示待命，迟到的心跳和结果不会抢占任务；同一种浏览器仍只启用一个配对用户配置。自动切换仅发生在任务提交之前，不会将已提交请求换浏览器再次生成。

`browserProfileDirectory` 不是用户昵称，也不是完整路径。在已安装扩展的 Chrome 打开 `chrome://version`，或 Edge 打开 `edge://version`，查看「个人资料路径 / Profile Path」最后一段，通常是 `Default`、`Profile 1` 等。留空使用浏览器默认选择；多用户配置时建议明确填写。用户配置与浏览器须和已配对扩展一致，才能沿用登录和扩展。[Chromium 路径说明](https://chromium.googlesource.com/chromium/src/+/HEAD/docs/user_data_dir.md)

macOS 和 Windows 会查找常见安装位置。非标准安装可分别填写首选和后备的 `browserExecutablePath`，须为可执行文件绝对路径（macOS 为 `.app/Contents/MacOS/` 下的实际文件，Windows 为 `.exe`）。浏览器在运行 Koishi 的电脑和系统用户下启动，需要可用桌面；远程控制台不会打开访问者电脑上的浏览器。首次登录、扩展安装及网页人工验证仍需手动完成。插件停用时停止等待，不退出用户浏览器。

## 无控制台时手动导出扩展

先启动插件，再在 **Koishi 实例目录（`koishi.yml` 所在目录）**运行：

```bash
npx --yes --package=koishi-plugin-chatgpt-bridge@0.7.1 koishi-gpt-bridge-setup
```

默认导出到 `<实例>/data/chatgpt-bridge/browser-extension/`，在扩展管理页加载该目录。
更新时重复导出并重新加载。工具复用现有令牌，不输出令牌内容；只更新空目录或自身管理的目录。
从其他位置运行或使用自定义配置时，显式指定实例与相同的数据目录：

```bash
npx --yes --package=koishi-plugin-chatgpt-bridge@0.7.1 koishi-gpt-bridge-setup --instance-dir "/实际路径/Koishi 实例" --data-dir "data/my-gpt" --port 5142
npx --yes --package=koishi-plugin-chatgpt-bridge@0.7.1 koishi-gpt-bridge-doctor "/实际路径/Koishi 实例/data/my-gpt"
```

相对 `dataDir`、`skillsDir` 从实例目录解析。`--output` 可指定其他空目录或工具已管理的目录，不能导出到 npm 插件包内。
端口默认读取数据目录的 `web-bridge-port`，没有记录时用 5141；配置为 0 时先启动插件取得实际端口。
插件已安装时，可直接运行实例内的 `scripts/install-browser-extension.cjs --instance-dir ...`，复用已安装版本。

### 命令提示 npm E404

setup 和 doctor 是 `koishi-plugin-chatgpt-bridge` 的命令，不是独立 npm 包；使用上面带 `--package` 的完整命令。
若当前目录是 `Koishi.app/Contents/MacOS` 等应用程序目录，改到实例目录，或传入 `--instance-dir`。工具无法确认实例时会停止，避免另建配对数据。

## 数据目录与迁移

插件默认将数据保存在 `<实例>/data/chatgpt-bridge/`，可通过 `dataDir` 指定其他目录。迁移实例前，先停止实例并完整备份数据目录：

- 保留原位置：将 `dataDir` 设为原目录的绝对路径。
- 迁到新实例：停止实例，将完整数据复制到空的 `<实例>/data/chatgpt-bridge/`，或在配置中显式指定 `dataDir`。

复制范围包括会话、偏好、`jobs/`、`lmstudio/`、`presets/`、`skills/`、`group-memory/` 和 `web-bridge-token`，仅复制会话 JSON 会缺少图片及结果。外部 `skillsDir` 单独保留或调整。
使用同一数据目录重新导出扩展、重载并运行 doctor，再检查 `/chat`、`/task` 和新消息。插件不会自动移动或删除数据。

## 开发部署与安装验收

源码链接可指向实例的 `node_modules/koishi-plugin-chatgpt-bridge`，配置键使用 `chatgpt-bridge`。
在源码目录运行：

```bash
npm ci --ignore-scripts
npm run setup:extension -- --instance-dir "/实际路径/Koishi 实例"
```

旧 `node scripts/setup-web-bridge.cjs [端口] [dataDir]` 仍默认使用源码 `data/` 并写入源码 `browser-extension/config.js`，适用于沿用该部署方式的实例。
本地 tarball 的生成与隔离安装验收见[发布流程](publishing.md#本地验证)。

安装后检查两端版本、浏览器在线状态，验证短文字、图片、续聊和 `/chat new`；按需验证工作技能、本地模型、群 @ 门槛及重启保存。
自动化安装检查与真实网页、QQ、操作系统现场验收分别记录。
