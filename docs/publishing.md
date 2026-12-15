# 发行包准备与发布

主桥包名为 `koishi-plugin-chatgpt-bridge`，Koishi 配置键为 `chatgpt-bridge`。**推送稳定版标签会触发正式发布。** 只做本地验收或线上演练时无需推送标签。

[本地验证](#本地验证) · [演练与失败恢复](#演练与失败恢复) · [正式发布](#github-actions-发布) · [首次配置](#一次性可信发布配置)

## 已配置的发布边界

- 主桥使用 MIT 许可证，面向 Koishi `^4.18.0` 和 Node.js 20.3+。插件市场标记为「开发中」。配套插件各自发布。
- `package.json` 的 `files` 列出发行文件。浏览器扩展随包提供，文件应与 `src/lib/extension-files.cjs` 一致。实例导出 ZIP 时才写入端口和令牌。
- **不要提交或发布配对 ZIP、`browser-extension/config.js`、运行数据、令牌或探针。** 历史档案、测试和构建产物也不进入 npm 包。

## 本地验证

1. 同步 `package.json`、`package-lock.json` 和 `browser-extension/manifest.json` 的版本，检查 README 固定版本链接及[安装命令](installation.md#安装插件)。
2. 在[更新记录](release-notes.md)顶部写入 `## 版本号 · 标题`。发布脚本提取该节生成 GitHub Release，升级步骤请注明重新导出、覆盖并重载扩展。
3. 用 `git status --short -uall` 检查新文件，特别是扩展图标、样式、资料空间页面和测试样例。确认它们都包含在待发布提交中。
4. 在干净检出目录中运行以下检查。涉及工作区子插件时另跑 `npm run pack:plugins`。

```sh
npm ci --ignore-scripts
npm run check
npm test
git diff --check
npm run check:package
```

`check:package` 在含中文和空格路径的临时实例安装实际发行包，验证 TypeScript 调用样例、Koishi 加载与卸载、数据目录、HTTP、控制台权限、配对 ZIP、CLI 和诊断。通过 `KOISHI_VERSION` 可指定验收版本。系统保存对话框和浏览器由测试模拟，真实网页和 QQ 送达需[单独验收](extending.md#性能与真实链路)。

| 产物 | 用途 |
| --- | --- |
| `dist/koishi-plugin-chatgpt-bridge-0.8.1.tgz` | 已验证的安装包 |
| `dist/package-validation.json` | 版本、环境、文件数、大小、SHA-256 与验证范围 |

## GitHub Actions 发布

确认待发布提交已合并到 `main`，并核对本地 HEAD。工作流 `.github/workflows/release.yml` 仅接受与包版本一致的稳定版标签。以下以 0.8.1 为例。

```sh
git switch main
git pull --ff-only
git log -1 --oneline
git tag -a v0.8.1 -m "Koishi AI Chat Bridge 0.8.1"
git push origin refs/tags/v0.8.1
```

在 **Actions → Release** 跟踪进度。

1. macOS 和 Windows 分别运行 Node 20、22、24 检查，Node 22 还验收子插件和主桥安装包。
2. Ubuntu 使用 Node 24 打包并验收，通过 npm OIDC 上传同一份文件。
3. 从公开 registry 下载，核对 SHA-256，再用隔离 Koishi 验收。成功后发布 GitHub Release，附上安装包、验收报告和 `SHA256SUMS`。

### 演练与失败恢复

| 情况 | 操作 |
| --- | --- |
| 只演练 | 在 **Actions → Release → Run workflow** 保留 `publish=false`，标签留空验证当前提交，也可指定已有标签。检查 `release-package` 产物。演练跳过正式认证和发布 |
| 中途失败 | 优先选择 **Re-run failed jobs**。也可从 `main` 手动指定原标签并开启 `publish` |
| npm 已接收但暂时查不到 | 工作流最多等待 10 分钟。超时后可重跑原任务 |
| npm 已有相同版本 | SHA-256 相同则继续验收，内容不同则停止并排查。不要改写标签或覆盖已有版本 |
| 发布新版本或补旧记录 | 新版须高于 npm `latest`。补旧记录不会更改最新版本指向 |

普通 `main` 提交和 PR 不发布。涉及发布工作流、发布脚本、相关测试或发布文档的 PR 会自动演练。

### 一次性可信发布配置

在 npm 包的 [Trusted Publisher](https://docs.npmjs.com/trusted-publishers/) 中绑定 GitHub Actions，使用仓库 `Mlnikko/Koishi-GPT-Bridge`、工作流文件 `release.yml`、环境 `npm`，允许 `npm publish`。首次正式发布前检查认证和绑定有效期，演练不能激活绑定。

GitHub 的 `npm` 环境只允许 `main` 和 `v*` 标签。工作流检查标签提交属于 `main`。只有 npm 发布任务获得 `id-token: write`，只有 GitHub Release 任务获得 `contents: write`。使用 GitHub 托管运行器和工作流指定的 npm 版本，无需配置 `NPM_TOKEN`。

## 手动发布备用流程

只在确定走手动发布时操作。确认目标版本尚未发布、当前账号有权发布，并完成[本地验证](#本地验证)。直接上传压缩包时不会依赖源码目录的 `prepublishOnly`，应核对验收报告中的 SHA-256，上传已验收的原文件。

```sh
npm publish "./dist/koishi-plugin-chatgpt-bridge-0.8.1.tgz" --access public --registry=https://registry.npmjs.org
npm view koishi-plugin-chatgpt-bridge@0.8.1 version dist --registry=https://registry.npmjs.org
```

待市场收录后，在全新实例复验[安装流程](installation.md)。参考 [Koishi 发布规范](https://koishi.chat/zh-CN/guide/develop/publish) 和 [npm 文件清单](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#files)。
