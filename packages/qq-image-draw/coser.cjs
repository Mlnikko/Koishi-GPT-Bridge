'use strict';
const { createHash, randomInt } = require('node:crypto');
const { wikiSources } = require('./wiki-rosters.cjs');

// Official character references are listed in the plugin README.
const characters = [
  ['约尔·福杰', 'SPY×FAMILY 间谍过家家', '黑色长发、金色玫瑰发饰、黑色礼服和长手套', '暖灯照亮的复古剧院走廊'],
  ['西尔维娅·舍伍德', 'SPY×FAMILY 间谍过家家', '红色长发、细框眼镜、黑色宽檐帽和深色大衣', '夜晚的车站月台'],
  ['娜美', 'ONE PIECE 航海王', '橘色长发、牛仔裤和海上冒险风服装，手持海图', '阳光充足的木质帆船甲板'],
  ['妮可·罗宾', 'ONE PIECE 航海王', '黑色长发、墨镜别在头顶，穿考古旅行风外套，手持古文字拓片', '覆盖苔藓的石刻遗迹'],
  ['草薙素子', '攻壳机动队 STAND ALONE COMPLEX', '深紫色短发、暗红眼睛、深色战术夹克和灰色长裤', '霓虹灯照亮的雨后天桥'],
  ['葛城美里', '福音战士新剧场版：破', '深紫色长发、红色制服夹克、黑色内搭和银色十字吊坠', '冷白灯照亮的指挥室走廊'],
  ['赤木律子', '福音战士新剧场版：破', '金色短发、左眼下方的泪痣、白色实验服和紫色内搭', '摆有终端设备的实验室'],
  ['梨花妃', '药屋少女的呢喃', '深色长发盘成宫廷发髻，佩戴金色发饰，身着蓝色系宫廷长衣', '有竹影和檐廊的宫廷庭院'],
  ['维兹', '为美好的世界献上祝福！', '棕色长发、紫色斗篷和金色滚边，手持魔法道具', '摆有古书、药瓶与暖灯的魔道具店'],
  ['小林', '小林家的龙女仆', '红棕色马尾、细框眼镜、米色衬衫和细领带', '傍晚的办公室窗边'],
  ['菲·瓦伦坦', '星际牛仔', '紫色短发、黄色发带、黄色服饰和红色外套', '装有旧式仪表盘的飞船舱室'],
  ['大崎娜娜', 'NANA', '黑色短发、深色皮夹克、银色饰品和朋克风项圈', '演出前亮起侧灯的小型音乐现场'],
];
const compositions = [
  '竖幅全身照，让服装层次和道具清晰可见',
  '竖幅三分之二身肖像，主体清晰，保留周围布景',
  '竖幅环境肖像，以场景的线条引导视线，再落到人物与道具上',
];

const catalogue = new Map();
for (const [role, work, outfit, scene] of characters) {
  if (!catalogue.has(work)) catalogue.set(work, new Map());
  catalogue.get(work).set(role, { role, outfit, scene });
}

const titleKey = title => title.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
const titles = new Map([...catalogue.keys()].map(work => [titleKey(work), work]));
for (const work of wikiSources.keys()) titles.set(titleKey(work), work);
for (const [work, ...aliases] of [
  ['SPY×FAMILY 间谍过家家', '间谍过家家', 'SPY×FAMILY', 'SPYxFAMILY'],
  ['ONE PIECE 航海王', '航海王', '海贼王', 'ONE PIECE'],
  ['攻壳机动队 STAND ALONE COMPLEX', '攻壳机动队'],
  ['福音战士新剧场版：破', '新世纪福音战士新剧场版：破', 'EVA 新剧场版：破'],
  ['东方 Project', '东方Project', '東方 Project', '東方Project', 'Touhou Project'],
  ['碧蓝档案', '蔚蓝档案', 'Blue Archive'],
  ['明日方舟', 'Arknights'],
  ['碧蓝航线', 'Azur Lane'],
  ['原神', 'Genshin Impact'],
  ['绝区零', 'Zenless Zone Zero'],
]) {
  for (const alias of aliases) titles.set(titleKey(alias), work);
}

function configuredPool(works) {
  const pool = new Map();
  for (const entry of works) {
    const title = entry.work.trim().replace(/^《(.+)》$/u, '$1').trim();
    const id = titleKey(title);
    const work = titles.get(id) || title;
    const available = catalogue.get(work);
    const names = (entry.characters || '').split(/[、,，\r\n]+/u).map(name => name.trim()).filter(Boolean);
    const cast = names.length ? names.map(role => available?.get(role) || { role }) : [...(available?.values() || [])];
    if (!cast.length && !wikiSources.has(work)) throw Error(`请在 Coser 盲盒配置中为《${work}》填写角色。`);

    const workKey = titleKey(work);
    if (!pool.has(workKey)) pool.set(workKey, { work, cast: new Map() });
    const selected = pool.get(workKey).cast;
    for (const character of cast) selected.set(character.role, character);
  }
  return [...pool.values()].map(({ work, cast }) => [work, cast]);
}

async function drawCoser(bridge, session, works = [], roll = randomInt, loadRoster) {
  const raw = session.qq || session.event?._data;
  const isClick = raw?.t === 'INTERACTION_CREATE';
  const eventId = isClick ? raw.d?.id || raw.id : session.messageId;
  if (!eventId) throw Error('无法识别本次 QQ 点击或消息，请重新发送 /coser。');
  // QQ may redeliver the same interaction with a different envelope ID.
  const identity = [session.selfId || session.bot?.selfId || '', session.channelId, session.userId,
    isClick ? 'button' : 'message', eventId];
  const key = 'daily-coser:' + createHash('sha256').update(JSON.stringify(identity)).digest('hex');
  if (bridge.findImageJob(key)) return;

  const pool = works.length ? configuredPool(works) : [...catalogue];
  const [work, cast] = pool[roll(pool.length)];
  let character;
  if (cast.size) character = [...cast.values()][roll(cast.size)];
  else {
    const names = await loadRoster(work);
    if (bridge.findImageJob(key)) return;
    character = { role: names[roll(names.length)] };
  }
  const { role, outfit = '依据原作中该成年角色常见的造型', scene = '与原作背景相符的真人摄影布景' } = character;
  const composition = compositions[roll(compositions.length)];
  const styling = wikiSources.has(work)
    ? '为成年 Coser 设计原创实拍改编服装，以角色的代表配色和少量道具表现主题，穿着日常得体，画面采用自然站姿。'
    : `保留该角色可辨识的发型、配色、服装和配饰。造型参考：${outfit}。拍摄场景：${scene}。`;
  const prompt = [
    `直接生成一张真人写实的 Cosplay 摄影作品。主角是一位成年女性 Coser，扮演《${work}》中的「${role}」。`,
    styling,
    `构图：${composition}。请呈现自然的人体比例、真实肤质和服装布料，光线像真实摄影布景。`,
    '画面只出现一位 Coser，造型完整，保留 Cosplay 特征。使用真人摄影质感，画面不要加文字、标志、水印或卡片边框。',
  ].join('\n');
  const caption = `${role} · 《${work}》`;
  const id = bridge.submitImage(session, { key, prompt, caption });
  return `已提交Coser 盲盒（任务 ${id}）。`;
}

module.exports = { drawCoser };
