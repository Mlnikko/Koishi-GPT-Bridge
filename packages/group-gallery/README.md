# QQ 群画廊

独立的 Koishi 4 插件。它订阅 `chatgpt-bridge/generated-images` 事件，将指定 QQ 群的 ChatGPT 结果图上传到现有画廊服务。普通群任务、有效的群友任务和 Coser 盲盒的新图都会进入上传队列。每次上传只发送生成的图片文件及发布所需的认证和群标识。

在 Koishi 插件配置中启用 `group-gallery`，填写 `url`（HTTPS，路径为 `/api/koishi/publish`）、`groupId`（QQ 群的字符串 channelId）和 `key`（画廊密钥）。新图片由同一 Koishi 实例中已启用的 chatgpt-bridge 提供。只启用群画廊时，它也会继续处理此前的待传图片。

## 复用原配置和队列

将 `dataDir` 指向原桥接的数据目录，三个发布字段一起留空即可读取其中的 `gallery-upload.json`。相对目录从 Koishi 实例目录解析，默认使用 `data/codex-image-local`。请先停止旧版内置画廊，再启用独立插件。

上传队列位于 `gallery-outbox/`，按发布地址和群标识分别保存。插件收到画廊的 HTTP 201 和同源图片地址后删除相应待传文件，上传失败会退避重试。关闭插件会中断正在执行的上传并保留队列，停用期间生成的新图片不加入队列。
