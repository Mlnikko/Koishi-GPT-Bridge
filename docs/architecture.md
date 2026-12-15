# 项目架构

`src/index.cjs` 将 Koishi、QQ 适配器、任务队列和网页供应商组装成主桥。查找实现与测试见[开发指南](extending.md#按改动找代码和测试)，追踪一条任务见[运行机制](runtime.md)。

## 运行关系

```mermaid
flowchart TD
  QQ["QQ 消息"] --> K["Koishi 与平台过滤器"]
  K -->|主桥命令| C["命令处理与权限检查"]
  K -->|普通对话| A["bot.cjs"]
  K -->|其他插件的命令| P["外部插件"]
  C -->|无参帮助| M["可选的 QQ 按钮菜单"]
  A --> Q["JobQueue"]
  P -->|images.submit| Q
  P -->|web.run| W["WebBridge"]
  Q -->|执行任务| R["执行器与网页供应商"]
  R --> W
  W <-->|本机 HTTP| X["浏览器扩展"]
  Q -->|结果就绪| D["Delivery"]
  D -->|逐段确认| S["QQ 回复"]
```

有两处排队。普通对话和 `images.submit` 先进入 `JobQueue`，由主桥保存任务、处理恢复和 QQ 投递。`web.run` 直接进入 `WebBridge`，调用方负责历史、文件与投递。两条路径在同一网页后台依次执行。支持并行的扩展可让不同后台同时生成，QQ 回复按聊天串行发送。

## 目录与依赖

| `src/` 下的模块 | 主要职责 | 可导入的项目内模块 |
| --- | --- | --- |
| `index.cjs` | 创建资源、注入依赖、注册服务与清理回调 | 全部 |
| `commands/` | 参数解析、权限检查、命令与帮助 | 本层、app、core、lib |
| `app/` | 对话、任务执行、投递、插件服务、浏览器启动与安装向导 | 本层、core、lib |
| `adapters/` | Koishi 消息与命令、机器人平台、网页供应商、HTTP 传输 | 本层、core、lib |
| `core/` | 配置、话题、技能、队列、权限与能力声明 | 本层、lib |
| `lib/` | 文件、媒体、回复片段、扩展打包和系统操作 | 本层 |

`app/` 通过参数使用适配器。平台和供应商适配器互不导入。`test/architecture.test.cjs` 检查依赖方向、循环、入口可达性与浏览器脚本分工。

**浏览器端**位于 `browser-extension/`。`background.js` 轮询与分发，`providers.js` 注册站点，`bridge-client.js` 负责 HTTP。`providers/<id>/` 管理站点流程与 DOM，共用 `worker-state.js` 和 `provider-settings.js`。`popup.*` 显示连接状态并打开 `library/` 图片导出页。Koishi 控制台的配对向导在仓库根目录的 `client/`。

## 关键接口与所有权

| 边界 | 谁负责 |
| --- | --- |
| 机器人平台 | `Platforms` 按 `session.platform` 选择适配器。QQ 负责触发条件、用户身份、消息转换、回执与回复期限。未知平台拒绝访问。 |
| 网页供应商 | `core/web-providers.cjs` 声明站点能力、模型选项与上下文存储。`Providers.forRecord()` 选择后台，`forTask()` 另查任务所需能力。 |
| 生成 | `app/engines.cjs` 校验话题和入队快照，将剩余时间、取消信号与回调交给供应商。`adapters/providers/web.cjs` 负责续聊与失效恢复，`adapters/transports/` 负责协议、传输和收据。 |
| 投递 | `core/job-store.cjs` 保存任务。`app/delivery.cjs` 根据有序回复生成发送计划，平台逐段确认后才推进游标。 |
| 生命周期 | 入口负责回收初始化失败时已创建的资源。运行后由 bot 关闭队列和投递，`Providers.onClose` 释放浏览器启动器及 HTTP 服务，保留用户的浏览器进程。 |

### 会话归属与权限

`app/session-scope.cjs` 计算话题和任务的归属。`core/command-catalog.cjs` 声明命令角色与帮助分类，`core/command-permissions.cjs` 同时约束执行和帮助可见性。共享群使用独立历史，变更权限见[权限表](command-permissions.md)。

## QQ 消息按钮菜单与外部插件桥接服务

- 独立的 `qq-button-menu` 插件负责布局和回调。主桥通过 `ctx.qqButtonMenu` 注册帮助分类并委托无参 `/bridge.help`。LM Studio 和 Danbooru 各自注册 Koishi 命令。
- 外部插件通过 `ctx.chatgptBridge` 调用网页、提交生图、查询任务与帮助，或监听生成图片事件。[接口与示例](extending.md#复用-ctxchatgptbridge-服务)说明调用方的授权和清理责任。

## 兼容边界

主桥配置键为 `chatgpt-bridge`。新任务只用 `mode: 'chat'`，由 `provider` 指定网站。旧任务可保留 `work`。会话文件 v3、任务文件 v2 和网页协议 v2 分别演进，详见[迁移与恢复](runtime.md#状态落盘)。升级主桥后请[重新导出并加载扩展](installation.md#更新插件与扩展)。
