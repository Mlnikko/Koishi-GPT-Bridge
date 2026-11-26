'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomInt } = require('node:crypto');
const { writeAtomic, writeJson } = require('./state.cjs');

const tiers = [
  { rarity: '普通', probability: 60, border: '银灰色细边', varieties: [
    ['初雪冻梨', '清晨雪地里，一层细霜覆在梨身上，留着一片干叶'],
    ['窗花冻梨', '放在东北老屋的木窗台上，身后是朦胧窗花和暖黄灯火'],
    ['柴火冻梨', '搪瓷盘衬着深色梨皮，背后是烧得正旺的砖炉'],
  ] },
  { rarity: '稀有', probability: 28, border: '冰蓝色珐琅边框', varieties: [
    ['蓝冰冻梨', '半透明冰壳内有冰蓝色裂纹，脚下是封冻的湖面'],
    ['月白冻梨', '月光照亮梨肩的白霜，冰面上倒映着一弯银月'],
    ['花窗冻梨', '冰晶在梨皮上结成六角窗花，远处点着红灯笼'],
  ] },
  { rarity: '史诗', probability: 10, border: '紫水晶与银丝装饰的边框', varieties: [
    ['极光冻梨', '青紫色极光映在乌黑的冰壳上，雪原与北极光铺向远方'],
    ['星砂冻梨', '结霜的梨皮嵌着细小星芒，暗蓝星河从枝梗后流过'],
    ['紫晶冻梨', '梨腰长出一簇紫色冰晶，四周是亮着紫光的冰洞'],
  ] },
  { rarity: '传说', probability: 2, border: '精致的金色浮雕边框', varieties: [
    ['金乌冻梨', '金色日冕环绕漆黑梨身，霜纹像熔金，背景是雪山日出'],
    ['龙鳞冻梨', '深黑梨皮上的冰晶排成金色龙鳞，云海中透出金光'],
    ['日蚀冻梨', '金环日食悬在冰原上方，细密金色冰纹勾出冻梨轮廓'],
  ] },
];
const PEAR_ODDS = tiers.map(({ rarity, probability }) => `${rarity} ${probability}%`).join(' · ');
const calendar = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' });

function pearCaption(card) {
  return card?.name && card.rarity && Number.isFinite(card.probability)
    ? `今日冻梨：【${card.rarity}】${card.name}（该稀有度概率 ${card.probability}%）。` : '今日冻梨';
}

function rollCard(day, roll) {
  let ticket = roll(100);
  const tier = tiers.find(({ probability }) => (ticket -= probability) < 0);
  const [name, scene] = tier.varieties[roll(tier.varieties.length)];
  const prompt = [
    `请直接生成一张竖版收藏卡插画。卡名「${name}」，稀有度${tier.rarity}。`,
    '画面主角是一颗完整的东北冻梨，乌黑梨皮、圆润梨身、短果梗和细密霜晶清晰可见。',
    scene + '。' + tier.border + '。用有层次的光影和材质展示这颗冻梨。',
    `在卡面底部清晰排印中文卡名「${name}」，角标写「${tier.rarity}」。仅保留这两处文字。`,
  ].join('\n');
  return { day, name, rarity: tier.rarity, probability: tier.probability, prompt };
}

// A dead process can leave a claim behind. Never unlink another process's claim:
// all contenders skip the same abandoned slot and compete for the next one.
function acquireClaim(file) {
  for (let slot = 0; ;) {
    const lock = file + '.lock.' + slot;
    try { writeAtomic(lock, String(process.pid), { exclusive: true }); return lock; }
    catch (err) { if (err.code !== 'EEXIST') throw err; }
    let pid;
    try { pid = Number(fs.readFileSync(lock, 'utf8')); }
    catch (err) {
      if (err.code !== 'ENOENT') throw err;
      continue; // Released between link and read; compete for the same slot again.
    }
    if (!Number.isSafeInteger(pid) || pid < 1) throw Error('每日冻梨抽取记录异常');
    try { process.kill(pid, 0); }
    catch (err) {
      if (err.code === 'ESRCH') { slot++; continue; }
      if (err.code !== 'EPERM') throw err;
    }
    throw Error('你的每日冻梨正在抽取，请稍后查看。');
  }
}

class DailyPear {
  constructor(root, { now = Date.now, roll = randomInt } = {}) {
    Object.assign(this, { root, now, roll });
  }
  draw(userId, queue) {
    if (typeof userId !== 'string' || !userId.trim()) throw Error('无法识别抽取每日冻梨的 QQ 用户。');
    const parts = Object.fromEntries(calendar.formatToParts(this.now()).map(({ type, value }) => [type, value]));
    const day = [parts.year, parts.month, parts.day].join('-');
    const user = createHash('sha256').update(userId).digest('hex');
    const key = 'daily-pear:' + day + ':' + user;
    const dir = path.join(this.root, day), file = path.join(dir, user + '.json');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const lock = acquireClaim(file);
    try {
      let record, created = false;
      try { record = JSON.parse(fs.readFileSync(file, 'utf8')); }
      catch (err) {
        if (err.code !== 'ENOENT') throw err;
        record = { card: rollCard(day, this.roll) };
        writeJson(file, record);
        created = true;
      }
      if (!record?.card || record.card.day !== day) throw Error('每日冻梨抽取记录异常');
      if (!queue) return { ...record, duplicate: !created };
      let jobKey = key;
      let existing = record.jobId || queue.findJob(key);
      const requests = record.requests || [];
      if (existing && !requests.includes(queue.requestId) && queue.canRetry?.(existing)) {
        // A crash after enqueue leaves the old receipt. The failed job ID makes
        // the replacement discoverable even when recovery uses a new QQ event.
        jobKey = key + ':retry:' + existing;
        existing = queue.findJob(jobKey);
      }
      const jobId = existing || queue.submit(record.card, jobKey);
      if (typeof jobId !== 'string' || !jobId) throw Error('每日冻梨生图任务尚未入队，可稍后再点。');
      if (jobId !== record.jobId) {
        record.jobId = jobId;
        if (queue.requestId) record.requests = [...requests, queue.requestId];
        writeJson(file, record);
      }
      return { card: record.card, jobId, duplicate: !!existing };
    } finally { fs.unlinkSync(lock); }
  }
}

module.exports = { DailyPear, PEAR_ODDS, pearCaption };
