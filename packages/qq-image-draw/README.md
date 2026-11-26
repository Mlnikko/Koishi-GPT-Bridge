# QQ 趣味抽图

`koishi-plugin-qq-image-draw` 提供每日冻梨和Coser 盲盒。每日冻梨每个 QQ openid 每天抽一张卡，北京时间零点刷新。普通、稀有、史诗、传说的概率分别为 60%、28%、10%、2%。

## 单独启用

在 Koishi 实例安装本包和 QQ 适配器，在实例的 `koishi.yml` 中启用插件。以下配置允许指定账号私聊发送 `/pear`，也允许群成员 @ 机器人发送 `/pear`。

```yaml
plugins:
  qq-image-draw:
    allowedUsers: ['替换为你的 QQ openid']
    groupChat: true
```

单独启用时，机器人直接回复卡名、稀有度和该档概率。当天再次发送命令会显示同一张卡。`allowedUsers` 默认为空数组，填入 `['*']` 可开放私聊。`groupChat` 默认为 `false`。

## 使用 ChatGPT 出卡图

同一 Koishi 实例启用提供 `chatgptBridge` 服务的新版 `koishi-plugin-chatgpt-bridge` 后，`/pear` 和桥接帮助菜单中的「每日冻梨」按钮都会生成卡图。插件使用桥接的私聊白名单、群聊设置和网页生图队列。机器人在发起抽取的聊天中一起发送卡图与抽取结果。重复点击等待同一任务，完成后可在原聊天再次取回。

如果卡图生成失败、取消或中断，当天在原聊天再发一次 `/pear`，或再点「每日冻梨」，即可为已抽中的那张卡重新生成图片。如果图片已经生成，只是 QQ 发送失败，可用 `/task retry 任务编号` 取回。

## Coser 盲盒

与主桥一起启用时，点击 QQ 帮助菜单里的「Coser 盲盒」或发送 `/coser`。机器人从已有 ACGN 作品中抽取角色，生成一张成年女性 Coser 的写实风格照片。发图后另发一行「角色名 · 《作品名》」。

每天不限次数。每次主动点击或发送命令都会提交一个新的随机任务，按主桥队列执行。机器人会回复任务编号，已生成的图片及原图注可以用 `/task retry 任务编号` 取回。若只需要冻梨，在本插件设置中关闭 `enableCoser`。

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

## 沿用已有抽卡记录

从早期的 `koishi-plugin-daily-pear` 升级时，用新的 `qq-image-draw` 条目替换 `koishi.yml` 里的 `daily-pear` 条目。只填写原 `dataDir`，其余参数使用新版默认值。安装本包并移除旧包后重启实例。

卡片以日期和用户编号的 SHA-256 摘要存放于 `dataDir/daily-pear/<日期>/<摘要>.json`。默认数据目录为实例的 `data/codex-image-local`，连接桥接后默认跟随桥接的数据目录。原安装使用自定义目录或旧版源码部署时，将 `dataDir` 设为原桥接数据目录，即包含 `daily-pear/` 的父目录。独立模式抽过的卡，当天接入桥接后可以继续生成同一张卡的图片。
