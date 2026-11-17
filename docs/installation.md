# 安装、扩展配对与数据迁移

需要 Koishi 4（peer 依赖 `^4.18.0`）、Node.js 20+ 和已连接的 QQ 适配器。
网页模式还需要同机 Chrome / Edge 120+ 和已登录的网页账号；本地模式需要 LM Studio 服务。插件不启动浏览器或模型进程。

## 安装插件

在 Koishi 插件市场搜索 `chatgpt-bridge`。独立 npm 实例也可在实例目录安装：

```bash
npm install koishi-plugin-chatgpt-bridge@0.5.3 --registry=https://registry.npmjs.org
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

## 通过控制台安装 Chrome / Edge 扩展

1. 启用插件，打开配置页上方或左侧菜单的 **浏览器扩展安装与连接**。
2. 选择 Chrome 或 Edge。Koishi Desktop 点击 **保存 Chrome / Edge 扩展 ZIP 到本机**，在系统窗口选择保存位置；独立浏览器点击 **下载 Chrome / Edge 扩展 ZIP**。
3. 将 ZIP 解压到固定文件夹，确认文件夹内直接包含 `manifest.json`，后续保留此文件夹。
4. Chrome 打开 `chrome://extensions`，开启「开发者模式」，点击「加载未打包的扩展程序」；Edge 打开 `edge://extensions`，开启「开发人员模式」，点击「加载解压缩的扩展」。选择上一步文件夹。
5. 在同一浏览器用户配置中登录所需的 ChatGPT、Gemini 或 DeepSeek。回到向导确认 **浏览器已连接**，在 QQ 发送 `/help`。

ZIP 使用当前实例的实际端口和配对信息，支持自定义 `dataDir` 和动态端口，无需查找 `node_modules`。
两种浏览器共用同一份扩展；切换前停用原浏览器中的扩展，同一实例只启用一份。只使用 LM Studio 可跳过。
看不到入口时确认本插件和 `console` 插件已启用，并使用具有配置管理权限的控制台账号。

Desktop 取消保存不会写入文件，成功后才显示路径；独立浏览器遵循其下载设置。保存失败可重试，或在 Chrome / Edge 中打开同一控制台下载。
扩展目录与 ZIP 含本机配对信息，请勿公开分享。

### 更新插件与扩展

等待当前任务结束，更新插件并重启实例，再从向导获取新版 ZIP，覆盖原扩展文件夹，在扩展管理页点击「重新加载」。手动加载的扩展不会随插件自动更新。
保留原数据目录与配对令牌，核对向导中的连接和两端版本。0.5.2 升级需配置 `adminUsers`；完整变化见[更新记录](release-notes.md)。

## 无控制台时手动导出扩展

先启动插件，再在 **Koishi 实例目录（`koishi.yml` 所在目录）**运行：

```bash
npx --yes --package=koishi-plugin-chatgpt-bridge@0.5.3 koishi-gpt-bridge-setup
```

默认导出到 `<实例>/data/codex-image-local/browser-extension/`，在扩展管理页加载该目录。
更新时重复导出并重新加载。工具复用现有令牌，不输出令牌内容；只更新空目录或自身管理的目录。
从其他位置运行或使用自定义配置时，显式指定实例与相同的数据目录：

```bash
npx --yes --package=koishi-plugin-chatgpt-bridge@0.5.3 koishi-gpt-bridge-setup --instance-dir "/实际路径/Koishi 实例" --data-dir "data/my-gpt" --port 5142
npx --yes --package=koishi-plugin-chatgpt-bridge@0.5.3 koishi-gpt-bridge-doctor "/实际路径/Koishi 实例/data/my-gpt"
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
