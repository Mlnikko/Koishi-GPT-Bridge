# Koishi Studio Worker

独立可启停的站点生图工作台轮询插件。通过 `koishi-plugin-chatgpt-bridge` 暴露的 `ctx.chatgptBridge.web` 服务轮询远端工作台 `/api/studio/worker`，复用共享浏览器连接并自动让位给 QQ 对话队列。

## 配置

```yaml
plugins:
  studio-worker:
    dataDir: data/chatgpt-bridge # 默认复用原数据目录中的 studio-worker.json 与 studio-jobs/
    # url: https://studio.example/api/studio/worker
    # key: studio_...
```

当 `url` 与 `key` 留空时，自动读取 `dataDir/studio-worker.json`，无缝衔接旧版本配置和未回传任务。
