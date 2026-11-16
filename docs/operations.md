# 运维

当前命令已收拢到 `/chat`、`/task`、`/admin` 与 `/notify`，见[命令速查](commands.md)。本文中的 `/new`、`/status`、`/retry` 等旧命令继续兼容，权限与对应的新命令相同。

0.4.1 起，新安装、浏览器扩展导出、诊断和数据迁移以 [安装说明](installation.md) 为准。
新安装默认数据位于 `<Koishi 实例>/data/codex-image-local/`。控制台使用 ZIP 安装，扩展解压位置由用户选择。无控制台时，CLI 手动导出的扩展默认位于数据目录的 `browser-extension/`。
Desktop 向导通过系统「另存为」窗口选择 ZIP 保存位置，页面会显示完整文件路径；独立浏览器下载的 ZIP 遵循浏览器下载设置。解压位置由用户选择。
从市场安装后，启用插件，在控制台左侧打开 **浏览器扩展安装与连接**，选择 Chrome 或 Edge。Desktop 内置窗口选择位置后将 ZIP 保存到本机，独立浏览器直接触发下载获取 ZIP；解压后在同机浏览器加载。
Chrome 使用 `chrome://extensions`，Edge 使用 `edge://extensions`；两者共用一份扩展。切换前先停用原浏览器中的此扩展，同一 Koishi 实例同时只启用一份扩展。
向导显示连接状态，自动使用当前实例的实际端口和数据目录。完整步骤见 [安装说明](installation.md#通过控制台安装-chrome--edge-扩展)。
无控制台部署的命令与 E404 排查见 [手动导出](installation.md#无控制台时手动导出扩展)。
下文记录的项目 `data/`、源码扩展目录及 0.3.x 版本号属于旧版部署和历史验收。

## 已有 Windows 部署示例

- 项目位于 `D:\Projects\Koishi\koishi-codex-image-bridge`。
- Koishi Desktop 主程序 `C:\Program Files\Koishi\Desktop\bin\koishi.exe`；实例目录
  `%APPDATA%\Koishi\Desktop\data\instances\default`，配置在其 `koishi.yml`。
- 插件通过 node_modules 中的符号链接加载，**不是** npm 依赖：
  `<实例>/node_modules/koishi-plugin-codex-image-local -> D:\Projects\Koishi\koishi-codex-image-bridge`。
  因此改代码后重启实例即生效，不需要重新链接，也不需要重装。
- QQ 适配器密钥仍保留在 Koishi 实例的 `.env`，不存放在开发项目内。

扩展面向 macOS / Windows 的 Chrome / Edge 120+，使用同一份代码。建议 Node 22 LTS 或更高版本运行 Koishi 和测试。
仓库 CI 配置覆盖 macOS / Windows 的 Node 20、22、24；远端 CI 与真实登录页、QQ 回传需分别验收。

## 重启

**修改脚本或配置后必须重启 Koishi 实例，插件没有热重载**；重启前请确认没有正在生成的任务。

Windows 上没有 `koi` 命令（`C:\Program Files\Koishi\Desktop\koi.exe` 是 GUI 启动器，`bin/` 下只有 `koishi.exe`
和 `yarn.cjs`），重启只能在 Koishi Desktop 的托盘/界面里手动操作实例。
macOS 同样在 Koishi Desktop 的实例管理界面重启对应实例。不要照搬上述 Windows 盘符或未经确认的应用内部 CLI 路径。

2026-10-10 本机另已核对 macOS Koishi Desktop v1.1.4 的 `koi --help` 与 `koi ps`：支持实例重启命令。
可先运行 `/Applications/Koishi.app/Contents/MacOS/koi ps` 确认实例名称；本机实际使用
`/Applications/Koishi.app/Contents/MacOS/koi restart default` 重启成功。其他安装和 Windows 仍需先核对对应入口。

也可在运行中的 Koishi 控制台进入「插件配置」，右键「全局设置」→「重载配置」重启整个实例。
右键单个插件的「重载配置」只重建插件，仍可能沿用旧的模块缓存，不能用于确认源码更新已生效。
本次 0.3.8 图片更新已在本机通过全局重载加载，`npm run doctor` 应报告运行中插件版本 0.3.8。

桥接令牌固定保存在 `data/web-bridge-token`，重启会复用同一个值，因此不必重跑 `setup-web-bridge.cjs`。

## 网页会话失效自动恢复

续聊时，原 ChatGPT 会话被删除或打开后跳回首页，扩展会先确认本条消息尚未提交，再由桥接解绑失效会话、
自动新建网页会话并重试同一任务一次。正文、本次参考图片、模式、推理程度和技能设置保留，无需用户重新发消息。
新网页会话无法恢复旧会话的历史；依赖上一轮文字或图片的请求，可能仍需补充上下文。

此功能需重启 Koishi 实例并更新、重载 Chrome 扩展。若扩展来自安装命令导出的目录，先在实例目录重新运行
`npx --yes --package=koishi-plugin-chatgpt-bridge@0.4.6 koishi-gpt-bridge-setup`（自定义数据目录、端口时传入原来的参数），再在 Chrome 扩展页重载。
已提交、提交状态不明、取消、登录失效和会话编号不匹配均不会触发自动重发；恢复不延长原来的 QQ 回复窗口。

`npm run validate:thread-recovery` 使用真实 Chrome 扩展和 ChatGPT，在 `data/acceptance/thread-recovery-*` 中创建隔离验收数据，
用随机不存在的网页会话编号验证聊天、工作图片问答的自动恢复，以及恢复后的各一轮续聊。不会删除现有网页会话。
脚本拒绝占用已运行的桥接端口；需让扩展连接到空闲的验收端口，并保持网页登录。
QQ 发送使用模拟确认，不向真实联系人或群发消息；每轮任务、网页提交证据和结论保存在该目录的 `validation.json`。

2026-10-26 本机真实 Chrome / ChatGPT 验收完成：聊天失效恢复约 41 秒、聊天续聊约 28 秒、工作图片恢复约 90 秒、
工作续聊约 30 秒，四轮均通过。两次恢复均沿用原任务编号且只换一次网页请求，后续消息分别复用各自新绑定的网页会话。
参考图的原始字节与任务保存内容一致，网页正确回答“左侧红色正方形、右侧蓝色圆形”，续聊返回相同验收标记。
初轮聊天验证显式 Instant 设置，工作使用网页默认配置；随后在 0.4.3 中完成以下 Work 菜单适配与补充验收。
此前网络切换导致的 `ERR_NETWORK_CHANGED` 失败轮次也保留在验收目录中，未将该轮记为通过。QQ 回传为隔离模拟。

### Work 原生强度档位（0.4.3）

工作网页的强度滑块可能跨越不同模型，同名“中”“轻度”不能唯一确定选择。
使用 `/reasoning 1`、`/reasoning 4` 等编号选择网页原生档位；`instant` 选最低档、`pro` 选最高档，`default` 跟随网页。
编号范围以当前网页实际菜单为准；选择后关闭并重新打开菜单，核对档位、档数、标签及模型，再提交消息。
聊天模式继续使用原来的 Instant/Medium/High/Extra High/Pro 选项。

扩展在 `submission.json` 的 `reasoningSelection` 中记录实际 Work 档位。Chrome 存储会重排对象字段，确认时逐字段比较，避免将同一选择误判为变化。
2026-10-26 补充实测：Work `instant` 自动恢复后选择第 1/6 档 `GPT-6 Luna 高`，图片问答成功；
同一会话改为 `/reasoning 4` 后选择第 4/6 档 `GPT-6 Astra 轻度`，续聊返回同一验收标记。两项均通过，QQ 回传为隔离模拟。
0.4.3 曾在正式实例完成真实 QQ 聊天及 Work 档位验证；版本变更摘要见 [更新记录](release-notes.md)。

## LM Studio 本地聊天

LM Studio API 服务默认监听 `127.0.0.1:1234`。在 QQ 发 `/backend lmstudio` 后直接发文字或图片即可续聊；
`/status` 检查本地模型连接，`/backend web` 切回网页。无需改现有 QQ 适配器或 Chrome 扩展配置。
模型列表可包含尚未加载的模型，第一次生成可能需要加载时间；本机服务、模型和电脑需保持运行。
如果本地服务启用了认证，在插件配置中提供 `lmStudioApiKey`，不要把令牌发送到 QQ。
图片需加载视觉模型及对应视觉投影文件，且 LM Studio 原生 `/api/v1/models` 返回 `capabilities.vision: true`。
本机 Gemma 4 31B 已报告视觉能力。纯图片、图片加文字和引用图片都可输入；回复为文字。
续聊重发保留中的原图，历史最多默认 4 张、20 MB，清理任务不删除会话原图。

`npm run validate:lmstudio` 使用真实本地模型和临时会话，验证消息输入、回复保存、模拟 QQ 回传、
重启后续聊及新话题隔离；不会向真实 QQ 发消息。可用 `LM_STUDIO_BASE_URL`、`LM_STUDIO_MODEL`、
`LM_STUDIO_API_KEY` 环境变量指定测试连接。QQ 平台的真实送达需要在机器人私聊中验证。
图片验证使用 `npm run validate:lmstudio -- --vision`：第一轮只问图形数量，删除该任务并重启临时插件后
再问左边图形颜色，确认图片上下文来自保存的原图；最后用 `/new` 检查图片上下文隔离。

本机 0.3.7 验证使用 `google/gemma-4-31b`：第一轮回复「已记住」，重启测试实例后第二轮回复「青松8427」，
`/new` 后第三轮回复「不知道」。各轮约 18–29 秒。模型此次以 8192 token 上下文、并行 1 加载；
性能和上下文容量会随模型加载设置及电脑负载改变。

本机 0.3.8 视觉验证使用同一模型和加载配置，测试图左侧红色正方形、右侧蓝色圆形。
首轮只问数量，回复「2」（约 37 秒）；删除首轮任务并重启测试插件，第二轮只发文字问左侧颜色，
回复「红色」（约 28 秒）；`/new` 后再次询问之前图片，回复「不知道」（约 34 秒）。
另核对会话原图副本与输入逐字节相同。此为真实 Gemma 推理与模拟 QQ 传输验证，未向真实 QQ 发送测试消息。

## 公共预设创建、管理与选择

0.3.9 起在实际 `dataDir/presets/` 中编辑 UTF-8 `.md` 文件；默认位置为项目的 `data/presets/`。
可将 `examples/presets/角色扮演.md` 复制到该目录，再替换其中的角色、世界与叙事规则。
Koishi 加载本次版本需要重启，之后添加或修改预设文件无需重启；本地功能无需重载 Chrome 扩展。

在 QQ 使用 `/preset` 查看名称，`/preset 角色扮演` 选择，`/preset show` 预览，`/preset off` 关闭。
0.3.10 起可直接在 QQ 创建和管理：

```text
/preset create 旅伴
在这里填写完整角色设定，可有多行。
```

将以上整段作为一条消息发送。编辑用 `/preset edit 旅伴` 后换行填写完整新正文；
删除用 `/preset delete 旅伴`。所有已获机器人使用权限的用户都能创建、查看和选择公共预设，
只有创建者能在 QQ 编辑、删除自己的预设；创建不自动切换当前选择，同名创建不会覆盖原模板。
`/preset list 2` 查看列表第二页，`/preset show 名称` 查看任意模板，`/preset show --page 2 名称` 查看正文第二页。

QQ 创建的 Markdown 首行注释同时保存版本和创建者标识；本地编辑正文时保留首行，不要移动或改写它。
系统提示词和 QQ 预览均去掉该注释。无注释的本地模板公共可选，仅本机可管理。
更新时正文与创建者信息在同一个文件原子替换，写入失败保留旧版本；QQ 不能抢占他人的或本地模板的名称。
创建者匹配 QQ 适配器提供的用户标识，私聊与各群的标识可能不同，管理时使用创建时同一身份。

选择按会话保存，`/new` 沿用当前选择，`/chat` 切回时恢复各会话自己的预设；选择不改变当前后端。
运行中的 `/status` 显示当前预设，指定任务的状态显示入队时预设名称和版本摘要。
模板更新影响选择它的所有会话的后续消息；任务快照保存在 `job.json`，编辑或删除均不影响已入队任务。

改名或删除正在使用的文件会导致后续消息明确报错；用 `/preset 新名称` 或 `/preset off` 恢复。
正文为空、编码无效、超过 8000 字、符号链接或预设加当前消息超出字数预算时不调用模型。
字符预算为 `lmStudioHistoryChars`，模型实际 token 窗口仍是另一项限制。
预设及旧角色的聊天记录分别保存；换角色需要空白上下文时，先选择预设再 `/new`。

运行 `npm run validate:lmstudio -- --presets` 可验证真实模型的系统提示词、QQ 命令创建/编辑/删除、
公共选择、创建者权限、重启保存与新会话继承。验证数据保存在打印出的临时目录中，QQ 发送使用模拟传输。

## 判断运行中的实例是否加载了新代码

0.3.4 起优先使用 `npm run doctor` 或在 QQ 发送「/status」，直接核对运行中插件版本与扩展心跳。自定义目录使用 `npm run doctor -- "/实际/dataDir"`。0.3.4 初版的连接命令为“桥接连接”，精简后统一使用 `/status`。这两种检查不会提交网页任务，也不会更新浏览器在线时间；服务返回旧版 404 表示仍需重启实例。

以下 `/input` 探针只用于识别更早版本，不用于 0.3.4 的在线诊断：

用正确令牌请求：

```bash
curl -H "x-bridge-token: $(cat data/web-bridge-token)" \
     "http://127.0.0.1:5141/input?id=probe&i=0"
```

- 返回 `409 {"error":"job is no longer active"}` → 已加载含 `/input` 的新代码。
- 返回 `404 {"error":"not found"}` → 仍是旧代码，需重启。

旧版中带正确令牌的请求会刷新在线时间戳；0.3.4 只有 `/state` 轮询刷新它。

更直接的办法是看日志，每次加载都会留一行：

```bash
grep -n "loader apply plugin codex-image-local" "%APPDATA%\Koishi\Desktop\data\logs\"*.log
```

日志文件名按启动日期命名，可能不是当天，**取 mtime 最大的那个**再判断，不要按日期猜。
实测改 `koishi.yml` 不会新增该行——Koishi 不热重载本插件的配置，改配置和改代码一样都要重启实例。

## 连接器的安装与维护

安装：运行 `node scripts/setup-web-bridge.cjs`，在 Chrome 扩展管理页开启开发者模式，加载 `browser-extension` 文件夹。
扩展只申请 ChatGPT 页面、IPv4 本机回环地址、脚本注入、扩展存储和定时任务权限。
回环 host permission 使用 `http://127.0.0.1/*`；实际端口由 config.js 指定，不访问局域网其他主机。
`browser-extension/config.js` 与 `data/web-bridge-token` 保存随机本机连接令牌，均需私密保存；
两者都已 gitignore，不含 QQ 或 ChatGPT 登录凭据。

重启电脑后启动 Chrome（扩展须保持启用并保留 ChatGPT 登录）和 Koishi 即可。
扩展更新后在 Chrome 扩展管理页点击刷新。

若把 `webBridgePort` 改成非 5141，需要重跑并带上端口：
`node scripts/setup-web-bridge.cjs <端口>`。

## macOS / Windows 安装与验收

1. 确认 Chrome 120+、Koishi 和本项目在同一台机器上。插件加载路径必须指向这台机器上的项目目录。
2. 在项目目录运行 `node scripts/setup-web-bridge.cjs`。使用非默认端口或自定义 `dataDir` 时，运行
   `node scripts/setup-web-bridge.cjs <端口> "<Koishi 实际数据目录的绝对路径>"`。
   路径含空格或中文时加引号；脚本复用已有令牌，不覆盖它，非法端口直接报错。
3. 启动或重启 Koishi 实例，在 `chrome://extensions` 加载或重载 browser-extension。
   打开弹窗确认版本 0.3.6、本机地址及“已连接本机 Koishi，等待任务”；再用“/status”确认插件也是 0.3.6。
4. 在相同 Chrome 用户配置中登录 ChatGPT 普通聊天，允许扩展访问 ChatGPT 网站。
   依次验证短文字、参考图片、图文混合和同一会话连续两轮；网页每个任务只新增一轮用户消息，QQ 收到本轮回复。
5. 等待任务完成后重启 Chrome，再验证连接和一条短文字。电脑睡眠或 Chrome 完全退出时不处理任务，唤醒后检查连接再发送。

macOS 现场已发现的启动故障：扩展管理页显示 `Service worker registration failed. Status code: 15`，
具体异常为导入 config.js 失败。该文件含令牌，被 Git 忽略，克隆项目不会自动生成。
0.3.3 将此情况改为弹窗可读的安装提示；生成配置并重载扩展才会建立连接。

排障按实际状态判断：

| 状态 | 操作 |
| --- | --- |
| config.js 无法加载或无效 | 用上述安装脚本生成配置，然后重载扩展；不要从另一台机器复制令牌。 |
| HTTP 401、令牌不匹配 | 核对插件 dataDir 与脚本第 2 个参数；用运行中实例的实际目录生成配置并重载。 |
| Failed to fetch / 连接超时 | 确认 Koishi 实例已启动、端口一致，检查 VPN/代理是否代理 127.0.0.1、扩展网站访问权限及系统实际显示的网络拦截。 |
| 已连接，但网页操作失败 | 查看专用标签页、弹窗最近失败及任务目录 dom-probe.json；这属于登录/网页结构问题，不能仅根据操作系统判定原因。 |

已安装的扩展可以直接重载启用本次修改；扩展管理页的旧错误记录可能仍保留，请以重载后的弹窗状态为准。
代码检查与本机 HTTP 测试不等于两端真实 Chrome / QQ 全链路验收。

## QQ 适配器版本要求（图片消息不能带空行）

图片发到 QQ 后多出一行空行，根因不在本项目，而在 `@satorijs/adapter-qq`：**4.12.0 及更早版本**
在发送纯媒体消息（`msg_type=7`）时，若文本内容为空会强行填一个空格：

```js
if (this.attachedFile) {
  if (!data.content.length) data.content = " ";   // 4.13.0 起已删除
  data.media = this.attachedFile;
  data.msg_type = Message.Type.MEDIA;
}
```

QQ 会把这个空格渲染成一行空行。**4.13.0 起上游删掉了这一行**，所以要求
`@satorijs/adapter-qq >= 4.13.0`（当前实例为 4.14.0）。

- QQ 官方文档的 `msg_type=7` 示例请求体**根本不含 `content` 字段**，空格只是旧版的防御性补丁。
- 本项目侧无需任何改动：`deliver()` 只发一条 `<img/>`，成功时不返回额外文本，也不会二次发送。
- 编码器对 `img` 是「先 flush 再设 attachedFile、之后不再 flush」，所以纯图片消息只产生一条出站消息。

## 实例依赖由 market 插件自动升级（重要）

实例启用了 `market` 插件，它**在每次实例启动时用 yarn 升级一批依赖**；而每次升级都会让
Koishi Desktop 重启实例，于是形成「升级 → 重启 → 再升级」的级联，直到所有包都到最新为止。
实测一次重启后连续升级了 `@koishijs/plugin-market`、`koishi-plugin-adapter-onebot`、
`@koishijs/plugin-adapter-qq` 等，约 70 秒后自行稳定。

由此得到的规矩：

- **不要手动对实例跑 `yarn up` / `yarn up -R`**。它会改动 `node_modules`，触发 Desktop 重启，
  再触发 market 的升级级联。需要升级某个传递依赖时，等实例自己重启即可。
- 实例 `package.json` 的版本号由 market 维护，**手工写入的 `resolutions` 会被它删掉**。
- 升级期间实例会反复重启、QQ 连接短暂中断，属预期现象。判断是否稳定的办法是看
  `<data>/logs/*.log` 的 mtime 是否停止增长——静默 25 秒以上即可认为稳定。
- 升级某个包但不想动整个依赖树时，`yarn up` 只认直接依赖，`-R` 会连带升级依赖它的包
  （例如升级 `@satorijs/adapter-qq` 会顺带把 `@koishijs/plugin-adapter-qq` 和 `koishi` 一起抬上去）。

## 实现注意

- 结果图与参考图校验使用纯 JavaScript 解析 PNG 文件头，不依赖 macOS 的 `sips`。
- 插件不 spawn 任何子进程，因此不存在子进程环境泄漏或跨平台进程终止问题；后续如需引入外部命令，
  必须重新处理「不继承 Koishi 密钥」与「Windows 无进程组信号」这两件事。
  `test/architecture.test.cjs` 会拦截子进程相关标识符的回归。
- 跨盘落盘已验证：`os.tmpdir()` 在 C 盘、项目在 D 盘时，`queue.moveFile()` 的 rename 由 Windows 的
  `MoveFileEx(MOVEFILE_COPY_ALLOWED)` 直接跨盘成功，暂存源会被清理。`EXDEV` 回退分支在本机不会触发，
  保留以防 Linux 上 tmp 与项目分属不同挂载点。
- 生成等待策略：**文本稳定不等于回答结束**。ChatGPT 会先渲染空的 assistant 轮次，长回复还会持续流式输出，
  所以只有在页面不再「忙」（没有停止按钮、没有生成中字样）且文本稳定 3 秒后才读取回复；
  无论页面多忙，240 秒硬上限的判断都放在「看起来还在忙」分支之前，避免永远忙的页面把桥接超时耗光。
- 回复图片识别按特征（`blob:`/`data:`/`https` 来源且长宽 ≥200 的位图）而不是单一 `data-testid`，
  并且**只在最新 assistant 轮次内查找**。原来的全页兜底扫描已经删除 —— 它正是「返回账号头像」
  （任务 `f948b24235f4`）与「返回用户参考图」（任务 `02c2fa8e036a`）两次事故的根源。
  选择器失配时扩展找不到图会继续等待，失败方向是「等」而不是「返回错图」。
- 回合识别不写任何标记进提示词：扩展记录提交前的用户轮次编号、数量及正文，首次确认必须匹配本条消息的正文。
  其他标签页在同一会话发出新问题，或页面只提供无法确认归属的折叠片段时，停止读取并保留故障页，不回传其他轮次。
  确认后持续校验用户消息编号。连接器自己的残留草稿靠 `chrome.storage.local` 里的 `draft` 记录识别，不靠正文里的标记。
- 桥接监听成功后会把实际端口写入 `data/web-bridge-port`。用 `port: 0` 时端口由系统分配，
  这个文件是外部（运维脚本、测试）确认端口的唯一途径；固定端口时也可用它核对。
- 本仓库不含 `probe/` 目录（`.gitignore` 已忽略），文档中提到的探针脚本只存在于原 macOS 机器上，需另行重建。

## 排障

参考图上传优先使用接受对应图片格式的文件输入框，找不到时使用输入框粘贴事件。
扩展等待全部附件出现并且上传进度、图片加载结束后才填写正文；附件卡片与其缩略图只计一次。
上传或提交确认阶段失败也会尝试保存 `data/jobs/<id>/dom-probe.json`，其中包含阶段、附件数、
预期附件数、上传状态、文件输入框接受类型和发送按钮状态。若页面已无法访问，仍保留原始失败原因。
更新此逻辑后需在 Chrome 扩展管理页重载连接器；仅重启 Koishi 不会更新正在运行的扩展。

最终回复和失败原因不受 `/logs off` 影响。QQ 适配器的被动回复窗口约 298 秒，插件按原消息
时间检查是否可以启动任务（包含下载和排队），超过约 270 秒不再提交。已经开始的生成和结果收集
使用 `replyTimeoutMs` 的完整预算（默认 5 分钟），不因 QQ 窗口临近到期而中断多图生成；
ChatGPT 扩展使用桥接下发的固定截止时间，不再另设 240 秒上限。超过任务期限时仍请求停止并等待最多 15 秒确认。
最终反馈不会因为旧的 255 秒判断被静默跳过；发送失败会保存 `feedbackDelivery: failed` 和
`deliveryError`，可用「/status 任务编号」查询，已取回的回复可用「/retry 任务编号」获取。
扩展的加载、生成中、新轮次未出现和旧轮次未更新分支也执行超时检查。

| 现象 | 排查方向 |
| --- | --- |
| 任务失败且原因为「连接器未在线」 | 安装扩展的 Chrome / Edge 未启动、扩展被禁用，或超过 90 秒没有轮询。检查所用浏览器与扩展状态。 |
| 任务失败且原因为认证 | ChatGPT 网页未登录，在安装扩展的浏览器用户配置中登录后重试。 |
| 任务失败且原因为额度 | 网页额度或速率受限，以账号实际限制为准。 |
| 参考图任务失败且提到附件 | 页面上的文件选择器或附件缩略图选择器可能已变化。连接器会明确失败，不会退化成纯文字请求。 |
| 改了代码但行为没变 | 实例未重启。用上面的 `/input` 探针或日志确认。 |
| 端口被占用 | 5141 已被其他进程监听，改 `webBridgePort` 并重跑 `scripts/setup-web-bridge.cjs`。 |
| 图片消息多出一行空行 | `@satorijs/adapter-qq` < 4.13.0 会给纯媒体消息填 `content: " "`。重启实例让 market 把它升到 4.13+ 即可，本项目无需改动。 |
| 网页已经结束回答，任务却报「没有读取到可回传的内容」 | 先看 `data/jobs/<id>/dom-probe.json`（扩展在失败时附带的页面结构快照：轮次数、角色节点、每张图的来源/尺寸/是否在用户气泡内/是否属于页面框架/是否被选中、最新轮次截断 HTML）。据此判断是回复还没渲染完、Markdown 容器选择器失配，还是 `h4[data-conversation-role="assistant"]` 已经改名。 |
| 回复里少了图片，或者图片不对 | 只在最新 assistant 轮次内找图，所以先确认图确实渲染在该轮次里。任务目录的 `result-probe.json` 记录了每张图的 `picked`/`chrome`/`chromeReason`/`inReplyTurn`/`alt`：`chromeReason` 直接说明是**哪条规则**把哪张图判掉的（`ancestor:header` 是页面框架，`outside-main` 是会话不在 `<main>` 内），`alt` 含 `用户附件` 说明是**你自己发出去的参考图**。`turns` 为 `0` 说明 `[data-testid^="conversation-turn"]` 已失效，`assistantAnchor`、`userNodes`、`main` 能进一步说明选择器是否还认得出来。改完扩展必须在 `chrome://extensions` 手动重载。 |
| 任务卡在「ChatGPT 已接收，正在生成回复」，最后报「未检测到本轮图片」 | 图片识别没找到图，ChatGPT 扩展会等待本次任务截止时间（旧桥接兼容上限为 240 秒）。看 `dom-probe.json` 的 `images`：如果里面有一张尺寸正常的 `blob:` 图但 `picked:false`，问题在筛选规则，看同一行的 `chromeReason` 即可定位。 |
| 网页已有文字或图片，但 QQ 很晚才收到 | 0.3.5 起查看任务目录 `timing.json` 的 `waitReason`：`generating` 为当前输入区仍显示停止生成；`image-loading` 为图片或另一张画廊未就绪；`busy-status` 为当前回复仍有生成状态；`settling` 为等待完整内容稳定。`firstTextAt`/`firstImageAt` 只记录首次检测到本轮可读内容，不等于整条回复已经结束；`firstIdleAt` 为首次满足结束候选条件。`maxPollGapMs` 记录提交确认后的最大检测间隔，供排查浏览器暂停或注入阻塞。最终 `result-probe.json.timing` 的 `readStartedAt`/`readFinishedAt`、`uploads[].startedAt`/`encodedAt`/`uploadedAt`、`resultPostedAt` 区分读取、图片编码/上传和回传；与该文件 `at`、`job.json` 的 `finishedAt`/`deliveredAt` 比较可定位桥接接收及 QQ 发送耗时。失败时查看 `dom-probe.json.timing`。时间单位为毫秒，记录按轮询采样，不是网页精确渲染时间。 |
| 纯图片消息发不出去 | 空正文提交后如果发送按钮一直不解锁，扩展会在 5 秒后补**一个空格**再试一次。仍失败说明页面结构变了。 |
| 输入框里留着上一次的草稿 | 只有与扩展自己记录的 `draft` 完全一致的草稿才会被自动清掉，其余内容一律不动并提示你手动清空。 |
| 实例反复重启 | `market` 插件在逐个升级依赖，每次升级都会重启实例。等日志静默即可，不要在此期间手动改 `node_modules`。 |
| 想回收磁盘 | 每个带图任务约占 5–12 MB。设置 `retentionDays` 后重启，终态任务会在启动时与每 6 小时被清理。 |
| 想知道桥接实际用的端口 | 看 `data/web-bridge-port`，启动时由桥接写入。 |

## 验证命令

```bash
npm run check     # 语法、版本、入口与扩展导入
npm test          # 显式发现并运行全部嵌套测试
npm run doctor    # 运行中实例的只读健康检查
```

覆盖消息元素 → 片段的顺序与裁剪、回复片段校验与按段落拆分、去重、串行取消、重启、
参考图下载边界、桥接鉴权与协议校验（含回复图片的二进制上传与序号约束）、
扩展的提交顺序与回合识别、回复序列化与图片选择，以及分层与依赖规则的守卫。


## 0.3.0 升级与故障恢复

升级包含插件和 Chrome 扩展两部分；只重启一边不能启用全部修复。等待当前任务结束后，重启 Koishi 实例，并在 Chrome 扩展管理页重新加载本项目扩展。令牌和端口不变时无需重跑 setup 脚本。package.json 和扩展清单版本应均为 0.3.0。

故障定位按实际阶段检查任务目录，避免把所有问题统称为“网页没回 QQ”：

1. 没有 job.json：检查授权、群聊 @、输入校验、下载错误和 Koishi 日志。
2. queued/running：查看 progress、扩展弹窗和专用标签页；关闭/刷新该页可能使提交状态不可判定。
3. failed：查看 errorCode、failure.json、dom-probe.json；不要仅凭画面有旧回复就认定本轮成功。
4. 存在 result.json：结构化结果已持久化。进程中断后重启会把对应未完成任务恢复为 ready；用“/retry 任务编号”从当前 QQ 消息建立新的回复窗口。
5. ready 且 delivery=failed/sending/pending：查看 deliveryCursor、deliveryError 和 deliveryPlan。显式重发从未确认片段继续；sent 任务显式重发会从头发。
6. QQ 收到截断提示：读取本机 reply.md；重发不会绕过长度上限。

sendTimeoutMs 默认 20000；它限制等待确认，不会取消适配器已经发出的网络请求。因此超时的一段可能稍后到达，不进行自动盲重试。状态命令显示已确认段数，便于与 QQ 实际消息对照。

建议真实验收覆盖：短文字、纯图片、图文混合、引用图文、连续两轮同会话、长单行/代码、多段回复、生成中取消、扩展短暂断线后恢复、QQ 发送拒绝后手动重发。分别核对网页新增用户轮次、回传内容、QQ 段数与任务记录。本轮自动化结果不能替代这一步真实验收。


## 0.3.1 多输入框与会话准备故障

安装新代码后在 Chrome 扩展管理页重新加载扩展，确认版本 0.3.1。此次会话修复在扩展侧；插件运行时代码未变。不要在仍在生成的任务中途重载扩展。

遇到“多个输入框”，扩展先排除回复内的写作块等编辑区域，再等待页面稳定；符合安全条件时最多刷新原专用标签页一次。这个过程保持原会话上下文。无需因输入框问题反复“/new”。

如果仍失败，点击扩展弹窗中的“查看最近故障网页”，或查看任务目录 dom-probe.json 的 editorCandidates（excluded、selected、score、ancestors）、sendCandidates、expectedThreadId、recoveryCount。新探针不保存输入框正文，仅记录长度与结构属性。不要将完整探针作为公开日志分享，其他回复探针字段仍可能含对话内容。

实际验收：在曾出现可编辑写作块的同一会话发送一条短文字，确认只修改底部消息输入框、网页只新增一轮用户消息且 QQ 收到本轮回复；再验证图片附件只出现在该撰写区。原失败任务 bb40e293ae7d 不会自动重发，需在扩展更新后重新发送所需消息。


## 0.3.2 网页已回复但 QQ 没有结果

完成当前任务后重启 Koishi 实例，并在 Chrome 扩展管理页重新加载扩展，确认版本 0.3.2。网页提取修复在扩展侧；重启插件可启用 submission.json 和复用会话 threadId 诊断记录。

本次已确认的漏图原因是末尾 assistant 块为空、生成画廊在其外侧，且可见历史数量会回落。新版本按本轮用户消息边界收集多个回复块；检查新探针中的 replyRoots、readableImages、baselineUsers、baselineAssistants、assistantId 和 workerVersion，可验证识别结果。

真实验收应在同一会话连续发两条不同的短消息，再验证一次图像回复。确认每轮网页新增正确的用户消息、只提取本轮画廊，并检查 job.json 的 ready、delivery=sent 与 QQ 实际收到的消息。历史失败任务没有落盘 result.json/result-*.png 时，“/retry”不会重新读取网页，也不会再次生成；所需旧图片需从保留的网页会话中获取。
