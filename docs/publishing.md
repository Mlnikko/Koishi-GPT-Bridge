# 发行包准备与发布

本项目使用 npm workspaces 管理三个可分别安装的 Koishi 插件（主桥 `chatgpt-bridge`、`group-gallery` 与 `qq-image-draw`）。主桥入口为 `src/index.cjs`，当前版本为 0.7.0，插件市场标记为「开发中」。已拆出的 `koishi-plugin-lmstudio`（仅作为 `devDependencies` 测试依赖包引入，不打入正式发行包）与 `Koishi-Danbooru` 分别在各自独立仓库维护和发布。
遵循 [Koishi 发布规范](https://koishi.chat/zh-CN/guide/develop/publish) 和
[npm 包文件规范](https://docs.npmjs.com/cli/v11/configuring-npm/package-json/#files)。

## 已配置的发布边界

- 包名 `koishi-plugin-chatgpt-bridge`，市场名称及新安装配置键为 `chatgpt-bridge`。
  旧版源码链接切换时改用新配置键，数据迁移见安装说明。
- 对外名称为 `Koishi AI Chat Bridge`，扩展名为 `Koishi AI Chat Bridge 网页连接器`。仅更新展示文案；包名、插件内部名称、配置键、控制台路由/RPC、CLI 命令、ZIP 文件名及数据路径保持兼容。
- Koishi peer 依赖 `^4.18.0`；开发验证依赖锁定于 4.18.11，Node 要求 20+。
- MIT 许可证、作者、源码仓库元数据、npm 主页和搜索关键词。
- 通过 `files` 白名单只分发运行代码、扩展静态文件、安装/诊断脚本、示例和用户文档。
  运行数据、令牌、扩展本机 `config.js`、测试、开发探针和打包产物不进入发行包。
- 使用 `Config`/Schema 提供参数配置表单；安装指引位于独立的「浏览器扩展安装与连接」页面。
- 默认安装流程使用随包发布的 `client/index.js` 控制台向导，可选择 Chrome 或 Edge。页面仅提供 ZIP 安装：Desktop 保存到本机，独立浏览器下载，用户解压后加载；两种浏览器共用一份扩展。
  无控制台的手动导出仍位于实例数据目录；旧版迁移见 [安装说明](installation.md)。

## 本地验证

```bash
npm ci --ignore-scripts
npm run check
npm test
npm run check:package
npm run pack:plugins
```

`check:package` 实际生成 tarball，将它安装到含中文和空格路径的临时实例，启动真实 Koishi，
验证 Schema、生命周期、实例数据位置、HTTP 健康检查、扩展 CLI 生成与令牌配对及 doctor。
同时启动真实控制台，在自定义 UI 路径验证前端入口加载、安装向导 RPC、配对 ZIP、本机文件夹导出与管理员权限边界。
安装和诊断命令通过真实 `npx --package` 调用；额外从无本地依赖的空目录执行发行包安装命令，验证
`--instance-dir` 路径传递、令牌复用，以及默认目录不正确时不会创建配对数据。
结束后关闭临时服务；不会向真实 ChatGPT 或 QQ 发消息。

通过后生成：

- `dist/koishi-plugin-chatgpt-bridge-0.7.0.tgz`：已验收的发行包。
- `dist/package-validation.json`：版本、Koishi/Node 版本、文件数、大小、SHA-256 和验证范围。

可用 `KOISHI_VERSION` 环境变量指定打包验收所使用的 Koishi 版本。
CI 配置为 macOS/Windows、Node 20/22/24；Node 22 额外执行发行包验收。
本地成功不代表远端 CI 或真实浏览器、QQ 回传已通过。

## GitHub Actions 发布

`pack:plugins` 分别为 `koishi-plugin-group-gallery`（群画廊）和 `koishi-plugin-qq-image-draw`（QQ 趣味抽图）生成 tarball，逐包安装到临时 Koishi 实例并验证启停。两个子插件从源码构建，安装包位于 `dist/plugins/`。下述 Git 标签工作流发布主桥。

工作流为仓库的 `.github/workflows/release.yml`，在 GitHub 的 **Actions → Release** 查看运行记录。发布脚本不随 npm 包分发。

常规发布流程：

1. 同步 `package.json`、`package-lock.json`、扩展清单、安装命令和固定版本文档链接，补充 `docs/release-notes.md` 对应版本内容。
2. 提交并合并到 `main`。对该提交创建稳定版标签（例如 `v0.7.0`）并推送；标签须与包版本一致。
3. Actions 自动执行 Windows/macOS × Node 20/22/24 检查。通过后，在独立 Ubuntu 任务中生成并验收同一 tarball。
4. 使用 npm OIDC 可信发布上传该 tarball；发布后从公开 registry 下载回验 SHA-256，再启动隔离 Koishi 验证安装、控制台向导与扩展配对。
5. 验收通过后自动创建 GitHub Release，附上 tarball、安装验收报告和 `SHA256SUMS`。

```sh
git switch main
git pull --ff-only
git tag -a v0.7.0 -m "Koishi AI Chat Bridge 0.7.0"
git push origin refs/tags/v0.7.0
```

标签是正式发布触发器，普通 `main` 提交、PR 和默认手动运行不会发布。当前只支持稳定版本 `x.y.z`，预发布标签会被拒绝。

### 演练与失败恢复

- 在 **Actions → Release → Run workflow** 中，保持 `publish` 为 `false` 可演练当前提交；也可填写一个包含发布工作流的已有标签。演练运行完整检查并上传 `release-package` 产物，跳过 npm、GitHub Release 和发布环境。
- 修改发布工作流、发布脚本或发布文档的 PR 会自动演练。运行结果不代表 npm OIDC 已完成真实认证。
- 发布失败时优先对原运行使用 **Re-run failed jobs**；也可从 `main` 手动运行，填写原标签并选中 `publish`。
- 已发布且 SHA-256 完全一致的版本跳过再次上传，继续后续验收和 Release 收尾。同版本内容不同会报错；不要重打标签或覆盖已有 npm 版本。
- 新版本必须大于当前 npm `latest`。重跑旧版本只补齐该版本的记录，不调整 npm 或 GitHub 的最新版本指向。
- npm 接收上传后可能仍在处理。工作流最多等待 10 分钟；超时后可稍后重跑，不需要再增加版本号。

### 一次性可信发布配置

参考 [npm OIDC 文档](https://docs.npmjs.com/trusted-publishers/)。在 npm 包 `koishi-plugin-chatgpt-bridge` 的 Trusted Publisher 中绑定：

| 字段 | 值 |
| --- | --- |
| Provider | GitHub Actions |
| Organization or user | `Mlnikko` |
| Repository | `Koishi-GPT-Bridge` |
| Workflow filename | `release.yml` |
| Environment | `npm` |
| Allowed action | `npm publish` |

GitHub 的 `npm` environment 仅允许 `main` 分支和 `v*` 标签；工作流进一步检查标签指向的提交属于 `main`。发布任务单独获得 `id-token: write`，安装验收任务没有该权限；GitHub Release 任务单独获得 `contents: write`。无需配置 `NPM_TOKEN`。

工作流使用 GitHub 托管 runner、Node 24 和固定的 npm 11.21.2。当前源码仓库为私有，npm 不为私有仓库生成 provenance；这不影响 OIDC 发布，也不需要修改仓库可见性。

新建可信发布配置须在 48 小时内完成首次成功发布，否则会过期；演练不能激活它。首次发布前完成 npm 的安全密钥认证和上述绑定，随后由工作流完成真实发布。不要把配置成功或 `npm publish --dry-run` 当成 OIDC 实测通过。

## 手动发布备用流程

扩展和安装向导都随同一个 npm 包发布；无需维护额外的扩展 ZIP 下载地址。发布时同步 `package.json`、
锁文件、扩展清单及文档链接的版本号，`check` 与发行包验收会检查版本一致性。
ZIP 在用户下载时注入其当前运行实例的端口和令牌，不要将维护者本机生成的 ZIP 或 `config.js` 上传到 npm。
Chrome / Edge 扩展通过开发者模式手动加载，升级说明必须包含重新下载、覆盖原目录和重新加载步骤。

仅在决定公开发布时执行这些步骤；准备发行包不会自动执行发布：

1. 在隔离测试实例完成 [安装后验收](installation.md#开发部署与安装验收)，复核 diff、MIT 及发行包清单。
2. 发布当天重新确认 npm 包名未占用，并确认当前 npm 账号有权发布。使用 npm 官方登录流程，凭据不写入仓库。
3. 检查 README、安装说明及插件/扩展版本与目标版本一致，再重新生成并验证发行包。
4. 发布已验证的同一 tarball：

   ```bash
   npm publish "./dist/koishi-plugin-chatgpt-bridge-0.7.0.tgz" --access public --registry=https://registry.npmjs.org
   ```

5. 查询 npm 的版本与 dist 信息，待 Koishi 插件市场收录后，再从市场安装至全新实例复验。

`prepublishOnly` 会在从源码目录执行 `npm publish` 时运行语法检查、测试和发行包验收；
直接发布已有 tarball 时，须先手动完成上述检查，不能依赖源码生命周期钩子。
README 的文档链接固定到对应版本的公开包文件视图，可在私有源码仓库下正常阅读。源码提交与标签同步用于追溯；npm 凭据不进入仓库。
