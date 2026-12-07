# QQ 趣味抽图

`koishi-plugin-qq-image-draw` 提供 Coser 盲盒，需要启用 ChatGPT Bridge 和 QQ 适配器。

从 0.5.0 起，`/anime` 随机抽图和每日群日榜由独立插件 `koishi-plugin-danbooru` 提供。旧版用户同时使用两个插件时，请先将旧包的 `enableAnime` 设为 `false`，再将抽图白名单和标签配置移到 `danbooru`。[Danbooru 插件安装与迁移](https://github.com/Mlnikko/Koishi-Danbooru#安装与迁移)

## Coser 盲盒

与主桥一起启用时，点击 QQ 帮助菜单里的「Coser 盲盒」或发送 `/coser`。机器人从已有 ACGN 作品中抽取角色，生成一张成年女性 Coser 的写实风格照片。发图后另发一行「角色名 · 《作品名》」。

每天不限次数。每次主动点击或发送命令都会提交一个新的随机任务，按主桥队列执行。机器人会回复任务编号，已生成的图片及原图注可以用 `/task retry 任务编号` 取回。可在插件设置中通过 `enableCoser` 关闭盲盒。

### 配置作品与角色

在 Koishi 控制台打开「QQ 趣味抽图」的 `coserWorks` 作品表，每行填写一部作品。内置作品和支持 Wiki 的作品可以只填作品名。填写角色列时，按填写的名单抽取，多个角色用顿号或逗号分隔。其他作品需填写角色名。

抽取时先从表中的作品等概率选一部，再从这部作品的角色中等概率选一位。整张表留空时使用内置作品。Wiki 作品的角色列留空时，首次抽中会读取名录。成功结果缓存到 `dataDir/coser-wiki/`，满一天后在再次抽中时尝试后台刷新。Wiki 暂时不可用时可继续使用上次成功缓存。

```yaml
plugins:
  qq-image-draw:
    coserWorks:
      - work: 间谍过家家
      - work: 航海王
        characters: 娜美、妮可·罗宾
      - work: 东方 Project
      - work: 明日方舟
      - work: 碧蓝档案
```

### 支持自动读取的作品

| 作品 | 读取范围 |
| --- | --- |
| 东方 Project | [THBWiki 官方角色列表](https://thbwiki.cc/官方角色列表)的中文角色名，包含游戏与出版物条目，同名角色合并 |
| 明日方舟 | [PRTS 干员一览](https://prts.wiki/w/干员一览)的常规干员，包括单列的异格和升变 |
| 碧蓝航线 | [碧蓝海事局舰船图鉴](https://wiki.biligame.com/blhx/舰船图鉴)的图鉴条目，包括单列的改造、META 和联动 |
| 碧蓝档案 | [GAGETHER 日服学生图鉴](https://gagether.wiki/zh/games/bluearchive/characters?region=jp)的学生条目，包括单列的服装版本与联动 |
| 原神 | [BWIKI 角色筛选](https://wiki.biligame.com/ys/角色筛选)的角色条目 |
| 绝区零 | [BWIKI 角色图鉴](https://wiki.biligame.com/zzz/角色图鉴)的代理人条目 |

名单范围以各来源的收录标准为准。Wiki 作品的图像根据角色主题生成原创的真人 Cosplay 摄影。

### 内置角色池与官方出处

| 作品 | 角色 | 官方资料 |
| --- | --- | --- |
| SPY×FAMILY 间谍过家家 | 约尔·福杰、西尔维娅·舍伍德 | [动画角色页](https://spy-family.net/tvseries/#character) |
| ONE PIECE 航海王 | 娜美、妮可·罗宾 | [娜美](https://one-piece.com/character/nami/index.html)、[妮可·罗宾](https://one-piece.com/character/robin/) |
| 攻壳机动队 STAND ALONE COMPLEX | 草薙素子 | [系列角色页](https://theghostintheshell.jp/series/stand_alone_complex) |
| 福音战士新剧场版：破 | 葛城美里、赤木律子 | [影片角色页](https://www.evangelion.jp/2_0/chara.html) |
| 药屋少女的呢喃 | 梨花妃 | [动画角色页](https://kusuriyanohitorigoto.jp/season1/index.html) |
| 为美好的世界献上祝福！ | 维兹 | [动画角色页](https://konosuba.com/3rd/character/) |
| 小林家的龙女仆 | 小林 | [动画制作与配音名单](https://maidragon.jp/1st/staff/) |
| 星际牛仔 | 菲·瓦伦坦 | [动画角色页](https://www.cowboy-bebop.net/character/) |
| NANA | 大崎娜娜 | [日本电视台作品页](https://www.ntv.co.jp/nana/) |
