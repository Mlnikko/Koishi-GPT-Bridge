# 安装、扩展配对与数据迁移

需要 Koishi 4（peer 依赖 `^4.18.0`）、Node.js 20+ 和已连接的 QQ 适配器。
网页模式还需要同机 Chrome / Edge 120+ 和已登录的网页账号，可按下文配置自动启动浏览器；本地模式需要自行启动 LM Studio 服务。

## 安装插件

在 Koishi 插件市场搜索 `chatgpt-bridge`。独立 npm 实例也可在实例目录安装：

```bash
npm install koishi-plugin-chatgpt-bridge@0.6.0 --registry=https://registry.npmjs.org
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

## 安装群画廊和 QQ 趣味抽图

群画廊和 QQ 趣味抽图各自是一个可选 Koishi 插件。当前从源码安装。在仓库根目录运行 `npm run pack:plugins`，再在使用 npm 管理依赖的 Koishi 实例目录执行所需的那一行，将路径替换为本机仓库路径。

```bash
npm install "/仓库路径/dist/plugins/koishi-plugin-group-gallery-0.1.0.tgz"
npm install "/仓库路径/dist/plugins/koishi-plugin-qq-image-draw-0.4.1.tgz"
```

要接收主桥生成的新图或使用 QQ 趣味抽图生图，需启用提供 `chatgptBridge` 服务的主桥。按[上文步骤](#安装插件)安装主桥 0.6.0。使用源码链接部署的实例可以直接加载更新后的主桥。

在 `koishi.yml` 的 `plugins` 下按需启用：

```yaml
plugins:
  group-gallery:
    dataDir: data/codex-image-local
  qq-image-draw:
    allowedUsers: ['替换为你的 QQ openid']
    groupChat: true
```

- **群画廊**需要现有画廊服务。新安装在插件表单中填写 `url`、`groupId` 和 `key`。上面的最小配置适用于原数据目录中已有 `gallery-upload.json` 的实例。重启后插件会继续处理该目录的 `gallery-outbox/`。收到新图需要同时启用主桥。字段格式见[运维说明](operations.md#可选服务配置)。
- **QQ 趣味抽图**单独启用时按自己的白名单和群聊设置响应 `/pear` 并返回文字卡。同时启用主桥时，每日冻梨和 Coser 盲盒都使用主桥的准入规则，由 ChatGPT 网页执行器出图。在 `qq-image-draw` 的 `coserWorks` 表中可以指定作品和角色。设 `enableCoser: false` 可以关闭盲盒。[Coser 盲盒用法](commands.md#coser-盲盒)
- **从内置版本升级**时，先等在途任务完成并停止旧实例，保留完整数据目录，再换用本次主桥和需要的插件。在两个子插件的 `dataDir` 中填写原桥接数据目录，尤其是自定义目录或旧版源码的 `data/`。应填写包含 `daily-pear/` 或 `gallery-outbox/` 的父目录。画廊沿用原发布地址与群标识即可续传，冻梨按原收据识别当日已抽过的卡。

### 从 daily-pear 迁移

1. 等待在途任务结束，停止 Koishi，安装上方的 `koishi-plugin-qq-image-draw` 安装包。
2. 用新的 `qq-image-draw` 条目替换 `koishi.yml` 里的 `daily-pear` 条目。在新条目下只填写原 `dataDir`，其余参数使用新版默认值。如需单独运行，可按上方新装示例设置该插件的 QQ 准入。与主桥一起运行时，以主桥的 QQ 准入设置为准。
3. 用实例原有的包管理器移除旧的 `koishi-plugin-daily-pear`，再启动 Koishi。

原 `dataDir` 下的 `daily-pear/` 目录是冻梨收据目录。新版原位读取当日卡片和关联任务，直接使用新版的菜单和玩法。

## 通过控制台安装 Chrome / Edge 扩展

1. 启用插件，打开配置页上方或左侧菜单的 **浏览器扩展安装与连接**。
2. 选择 Chrome 或 Edge。Koishi Desktop 点击 **保存 Chrome / Edge 扩展 ZIP 到本机**，在系统窗口选择保存位置；独立浏览器点击 **下载 Chrome / Edge 扩展 ZIP**。
3. 将 ZIP 解压到固定文件夹，确认文件夹内直接包含 `manifest.json`，后续保留此文件夹。
4. Chrome 打开 `chrome://extensions`，开启「开发者模式」，点击「加载未打包的扩展程序」；Edge 打开 `edge://extensions`，开启「开发人员模式」，点击「加载解压缩的扩展」。选择上一步文件夹。
5. 在同一浏览器用户配置中登录所需的 ChatGPT、Gemini 或 DeepSeek。回到向导确认 **浏览器已连接**，在 QQ 发送 `/help`。

ZIP 使用当前实例的实际端口和配对信息，支持自定义 `dataDir` 和动态端口，无需查找 `node_modules`。
两种浏览器共用同一份扩展。手动切换时先停用原浏览器中的扩展；配置下文的自动后备浏览器时，可在两种浏览器中启用当前扩展，由插件选择一个执行任务。只使用 LM Studio 可跳过。
看不到入口时确认本插件和 `console` 插件已启用，并使用具有配置管理权限的控制台账号。

Desktop 取消保存不会写入文件，成功后才显示路径；独立浏览器遵循其下载设置。保存失败可重试，或在 Chrome / Edge 中打开同一控制台下载。
扩展目录与 ZIP 含本机配对信息，请勿公开分享。

### 更新插件与扩展

等待当前任务结束，更新插件并重启实例，再从向导获取新版 ZIP，覆盖原扩展文件夹，在扩展管理页点击「重新加载」。手动加载的扩展不会随插件自动更新。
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
npx --yes --package=koishi-plugin-chatgpt-bridge@0.6.0 koishi-gpt-bridge-setup
```

默认导出到 `<实例>/data/codex-image-local/browser-extension/`，在扩展管理页加载该目录。
更新时重复导出并重新加载。工具复用现有令牌，不输出令牌内容；只更新空目录或自身管理的目录。
从其他位置运行或使用自定义配置时，显式指定实例与相同的数据目录：

```bash
npx --yes --package=koishi-plugin-chatgpt-bridge@0.6.0 koishi-gpt-bridge-setup --instance-dir "/实际路径/Koishi 实例" --data-dir "data/my-gpt" --port 5142
npx --yes --package=koishi-plugin-chatgpt-bridge@0.6.0 koishi-gpt-bridge-doctor "/实际路径/Koishi 实例/data/my-gpt"
```

相对 `dataDir`、`skillsDir` 从实例目录解析。`--output` 可指定其他空目录或工具已管理的目录，不能导出到 npm 插件包内。
端口默认读取数据目录的 `web-bridge-port`，没有记录时用 5141；配置为 0 时先启动插件取得实际端口。
插件已安装时，可直接运行实例内的 `scripts/install-browser-extension.cjs --instance-dir ...`，复用已安装版本。

### 命令提示 npm E404

setup 和 doctor 是 `koishi-plugin-chatgpt-bridge` 的命令，不是独立 npm 包；使用上面带 `--package` 的完整命令。
若当前目录是 `Koishi.app/Contents/MacOS` 等应用程序目录，改到实例目录，或传入 `--instance-dir`。工具无法确认实例时会停止，避免另建配对数据。

## 旧版源码链接部署升级

旧版可能将数据保存在源码项目的 `data/`。源码链接仍会沿用检测到的旧记录；新旧目录都有记录且未指定 `dataDir` 时停止加载，不自动合并。
切换到 npm 安装前，先备份完整数据目录，并选择：

- 保留原位置：将 `dataDir` 设为原目录的绝对路径，保留旧项目中的该目录。
- 迁到实例：停止实例，将完整数据复制到空的 `<实例>/data/codex-image-local/`，显式指定新 `dataDir`；保留原目录作备份。

复制范围包括会话、偏好、`jobs/`、`lmstudio/`、`prompts/`、`presets/`、`skills/`、`group-memory/` 和 `web-bridge-token`，仅复制会话 JSON 会缺少图片及结果。外部 `skillsDir` 单独保留或调整。
旧配置键 `codex-image-local` 切换为 `chatgpt-bridge`，保留配置值及实例后缀，避免同时启用两个插件实例。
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
