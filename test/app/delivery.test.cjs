const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Delivery}=require('../../src/app/delivery.cjs');
const {createQQPlatform}=require('../../src/adapters/platforms/qq.cjs');
const {Platforms}=require('../../src/core/platforms.cjs');
const {captionedDeliveryPolicy,deliveryPolicyFor,captionedImageCaption}=require('../../src/app/image-jobs.cjs');
const platforms=new Platforms([createQQPlatform({allowedUsers:['alice']})]);

const job=(id,conversation='qq:alice')=>({id,conversation,status:'ready',delivery:'pending',output:[{type:'text',text:id}]});
const setup=options=>new Delivery({platforms,save:()=>{},status:()=>'',maxChars:16,maxTotal:1000,sendTimeoutMs:1000,mediaSendTimeoutMs:1000,...options});
const wait=()=>new Promise(setImmediate);

test('多次续取分别预留最后一条提示，提示不计入正文游标', async () => {
  const delivery = setup({ retryCommand: id => '/bridge.task retry ' + id }), current = job('long');
  const parts = Array.from({ length: 10 }, (_, index) => String(index).repeat(16));
  current.output = [{ type: 'text', text: parts.join('') }];
  for (const offset of [0, 4, 8]) {
    const sent = [], confirmed = [];
    const session = { platform: 'qq', timestamp: Date.now(), async send(text) { sent.push(text); return ['ok']; } };
    await delivery.deliver(current, session, { onPart: (_, item) => confirmed.push(item.text) });
    if (offset < 8) assert.match(sent.pop(), /\/bridge\.task retry long/);
    assert.deepEqual(sent, parts.slice(offset, offset + 4));
    assert.deepEqual(confirmed, sent);
    assert.equal(current.deliveryCursor, offset + sent.length);
  }
  assert.equal(current.delivery, 'sent');
  assert.deepEqual(current.deliveryPlan.map(part => part.text), parts);
});

test('最后一条 QQ 续取提示未确认时保留正文游标，不再尝试第六条反馈', async () => {
  const delivery = setup(), current = job('notice');
  current.output = [{ type: 'text', text: 'x'.repeat(96) }];
  const sent = [];
  const session = { platform: 'qq', timestamp: Date.now(), async send(text) {
    sent.push(text);
    return sent.length === 5 ? [] : ['ok'];
  } };
  assert.equal(await delivery.deliver(current, session), undefined);
  assert.equal(sent.length, 5);
  assert.match(sent[4], /\/task retry notice/);
  assert.equal(current.deliveryCursor, 4);
  assert.equal(current.delivery, 'failed');
  await delivery.deliver(current, { ...session });
  assert.equal(sent.length, 7);
  assert.equal(current.delivery, 'sent');
});

test('无被动回复上限的平台一次发完所有正文', async () => {
  const delivery = setup(), current = job('unlimited'), sent = [];
  const adapter = { assertFresh() {}, render: part => part.text, send: (_, text) => sent.push(text) };
  delivery.platforms = { forSession: () => adapter };
  current.output = [{ type: 'text', text: 'x'.repeat(160) }];
  await delivery.deliver(current, {});
  assert.equal(sent.length, 10);
  assert.equal(current.delivery, 'sent');
});

test('a rejected image yields one text fallback; an uncertain send keeps the image for explicit retry',async()=>{
 const delivery=setup(),current={...job('coser'),output:[{type:'image',asset:0}]};
 const imageCaption='博丽灵梦 · 《东方 Project》';
 const image={type:'image',asset:0,imageReply:true};
 const caption={type:'text',text:imageCaption,imageReply:true};
 let sendError=Error('素材上传被拒绝');
 const attempts=[];
 delivery.platforms={forSession:()=>({render:item=>item,assertFresh(){},async send(_,item){
  attempts.push(item);if(sendError)throw sendError;
 }})};
 const failure=await delivery.deliver(current,{},{policy:captionedDeliveryPolicy(imageCaption)});
 assert.equal(failure,imageCaption+'\n图片发送失败：素材上传被拒绝\n可发送 /task retry coser 取回图片。');
 assert.equal(current.delivery,'failed');
 assert.deepEqual(attempts,[image]);
 sendError=Object.assign(Error('QQ 消息回执超时'),{code:'delivery_uncertain'});
 assert.equal(await delivery.deliver(current,{},{policy:captionedDeliveryPolicy(imageCaption)}),undefined);
 assert.equal(current.deliveryErrorCode,'delivery_uncertain');
 assert.equal(current.deliveryCursor||0,0);
 sendError=undefined;
 assert.equal(await delivery.deliver(current,{},{policy:captionedDeliveryPolicy(imageCaption)}),undefined);
 assert.equal(current.delivery,'sent');
 assert.equal(current.deliveryErrorCode,undefined);
 assert.equal(current.deliveryCursor,2);
 assert.deepEqual(attempts,[image,image,image,caption]);
});

test('a rejected caption can be retried without sending the acknowledged image again',async()=>{
 const delivery=setup(),current={...job('coser'),output:[{type:'image',asset:0}]};
 const attempts=[];
 const options={policy:captionedDeliveryPolicy('博丽灵梦 · 《东方 Project》')};
 let rejectCaption=true;
 delivery.platforms={forSession:()=>({render:item=>item,assertFresh(){},async send(_,item){
  attempts.push(item.type);
  if(item.type==='text'&&rejectCaption)throw Error('文字发送被拒绝');
 }})};
 assert.match(await delivery.deliver(current,{},options),/图片已送达，说明发送失败.*\n.*补发说明/);
 assert.equal(current.deliveryCursor,1);
 rejectCaption=false;
 assert.equal(await delivery.deliver(current,{},options),undefined);
 assert.equal(current.delivery,'sent');
 assert.equal(current.deliveryCursor,2);
 assert.deepEqual(attempts,['image','text','text']);
});

test('a persistence failure after QQ acknowledges the full reply does not resend either part',async()=>{
 const delivery=setup(),current={...job('coser'),output:[{type:'image',asset:0}]};
 const sent=[];
 delivery.platforms={forSession:()=>({render:item=>item,assertFresh(){},async send(_,item){sent.push(item);}})};
 let failed=false;
 delivery.save=j=>{if(j.deliveryCursor===2&&!failed){failed=true;throw Error('磁盘空间不足');}};
 assert.equal(await delivery.deliver(current,{},{policy:captionedDeliveryPolicy('博丽灵梦 · 《东方 Project》')}),undefined);
 assert.equal(failed,true);assert.equal(current.delivery,'sent');assert.equal(sent.length,2);
 assert.equal(current.deliveryCursor,2);
});

test('replaying a partially delivered image reply resumes from the confirmed cursor and full replay sends both parts', async () => {
 const delivery = setup(), sent = [];
 delivery.platforms = { forSession: () => ({
  render: item => item, assertFresh() {}, async send(_, item) { sent.push(item); },
 }) };
 const caption = '博丽灵梦 · 《东方 Project》';
 const messageId = 'draw:' + '0'.repeat(64);
 assert.equal(captionedImageCaption({ messageId, imageCaption: caption }), caption);
 const image = { type: 'image', asset: 0, imageReply: true };
 const description = { type: 'text', text: caption, imageReply: true };
 const current = { ...job('coser'), messageId, imageCaption: caption,
  delivery: 'failed', deliveryCursor: 1, deliveryPlan: [image, description] };
 const options = { policy: deliveryPolicyFor(current) };
 await delivery.deliver(current, {}, options);
 assert.deepEqual(sent, [description]);
 assert.equal(current.delivery, 'sent');
 assert.deepEqual(current.deliveryPlan, [image, description]);
 await delivery.deliver(current, {}, options);
 assert.deepEqual(sent, [description, image, description]);
});

test('the final QQ acknowledgement commits the ordinary reply cursor and sent state together', async () => {
 const delivery = setup(), current = job('two-parts');
 const parts = ['a'.repeat(16), 'b'.repeat(16)];
 current.output = [{ type: 'text', text: parts.join('') }];
 const sent = [], writes = [], acknowledged = [];
 let failOnce = true;
 delivery.save = j => {
  writes.push([j.delivery, j.deliveryCursor || 0]);
  if (failOnce && j.delivery === 'sent') { failOnce = false; throw Error('temporary disk failure'); }
 };
 const session = { platform: 'qq', timestamp: Date.now(), async send(text) { sent.push(text); return ['ok']; } };
 assert.equal(await delivery.deliver(current, session, { onPart: (_, item) => acknowledged.push(item.text) }), undefined);
 assert.deepEqual(sent, parts);
 assert.deepEqual(acknowledged, parts);
 assert.deepEqual(writes, [['sending', 0], ['sending', 1], ['sent', 2], ['sent', 2]]);
 assert.equal(current.delivery, 'sent'); assert.equal(current.deliveryError, undefined);
 await delivery.deliver(current, session);
 assert.deepEqual(sent, [...parts, ...parts], 'explicit replay sends the complete reply');
});

test('a lasting disk error after the final acknowledgement keeps the reply sent in memory until the next lookup', async t => {
 const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
 const { JobQueue } = require('../../src/core/queue.cjs');
 const root = fs.mkdtempSync(path.join(os.tmpdir(), 'delivery-final-ack-'));
 t.after(() => fs.rmSync(root, { recursive: true, force: true }));
 const queue = new JobQueue(root, () => assert.fail('must not generate'));
 t.after(() => queue.close());
 const current = queue.enqueue({ owner: 'alice', conversation: 'qq:alice', segments: [{ type: 'text', text: 'question' }] }).job;
 Object.assign(current, { status: 'ready', output: [{ type: 'text', text: 'answer' }] });
 queue.save(current);
 const delivery = setup(), file = path.join(current.dir, 'job.json'), sent = [];
 delivery.save = j => queue.save(j);
 const rename = fs.renameSync;
 let blocked = true;
 t.mock.method(fs, 'renameSync', function (from, to) {
  if (to === file && blocked && current.delivery === 'sent') throw Error('disk full');
  return rename(from, to);
 });
 const session = { platform: 'qq', timestamp: Date.now(), async send(text) { sent.push(text); return ['ok']; } };
 assert.equal(await delivery.deliver(current, session), undefined);
 assert.deepEqual(sent, ['answer']); assert.equal(current.delivery, 'sent');
 assert.equal(JSON.parse(fs.readFileSync(file)).delivery, 'sending');
 blocked = false;
 assert.equal(queue.find(current.id, current.owner, current.conversation).delivery, 'sent');
 assert.equal(JSON.parse(fs.readFileSync(file)).delivery, 'sent');
});

test('a retry racing an in-flight image delivery remains silent',async()=>{
 const delivery=setup(),current={...job('coser'),output:[{type:'image',asset:0}]};
 let release;const held=new Promise(resolve=>{release=resolve;});
 let sent=0;
 delivery.platforms={forSession:()=>({render:item=>item,assertFresh(){},async send(){sent++;await held;}})};
 const options={policy:captionedDeliveryPolicy('博丽灵梦 · 《东方 Project》')},first=delivery.deliver(current,{},options);
 try {assert.equal(await delivery.deliver(current,{},options),undefined);}
 finally {release();await first;}
 assert.equal(sent,2);
});

test('retention cannot remove an old image reply waiting behind another delivery',async t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const {JobQueue}=require('../../src/core/queue.cjs');
 const {visionPng}=require('../../scripts/vision-fixture.cjs');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'delivery-prune-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const q=new JobQueue(root,()=>assert.fail('must not generate'));t.after(()=>q.close());
 const create=messageId=>q.enqueue({owner:'alice',conversation:'qq:alice',messageId,
  segments:[{type:'text',text:messageId}]}).job;
 const first=create('first'),second=create('second');
 for(const j of [first,second]){j.status='ready';j.finishedAt=Date.now()-10*86400000;q.save(j);}
 first.output=[{type:'text',text:'held'}];second.output=[{type:'image',asset:0}];
 const image=path.join(second.dir,'result-0.png');fs.writeFileSync(image,visionPng());
 let release;const held=new Promise(resolve=>{release=resolve;});t.after(()=>release());
 const delivery=new Delivery({platforms,save:j=>q.save(j),status:()=>'',maxChars:1500,maxTotal:6000,sendTimeoutMs:1000,mediaSendTimeoutMs:1000});
 const sent=[],session={platform:'qq',timestamp:Date.now(),send:async text=>{sent.push(text);if(text==='held')await held;return ['ok'];}};
 const a=delivery.deliver(first,session);await wait();const b=delivery.deliver(second,session);
 const removed=q.prune(7),exists=fs.existsSync(image);release();await Promise.all([a,b]);
 assert.equal(removed,0);assert.equal(exists,true);assert.equal(second.delivery,'sent');
 assert.equal(sent.length,2);assert.match(sent[1],/^<img/);
 assert.equal(q.prune(7),2,'completed deliveries become eligible again');
});

test('unsupported MIME and invalid asset indices cannot resolve a result path',()=>{
 const {replyAssetPath}=require('../../src/lib/reply-assets.cjs');
 for(const mime of ['text/html','toString','constructor','__proto__',null])
  assert.throws(()=>replyAssetPath('/unused',0,mime),err=>err.code==='image_invalid');
 for(const index of [-1,10,NaN,0.5])
  assert.throws(()=>replyAssetPath('/unused',index,'image/png'),err=>err.code==='image_invalid');
});

test('two collected images survive QQ expiry and retry sends both using a fresh message window',async t=>{
 const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
 const {visionPng}=require('../../scripts/vision-fixture.cjs');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'late-multi-reply-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 for(const index of [0,1])fs.writeFileSync(path.join(root,`result-${index}.png`),visionPng());
 const delivery=setup(),current={...job('late-images'),dir:root,
  output:[{type:'image',asset:0},{type:'image',asset:1}]};
 const sent=[],session={platform:'qq',timestamp:Date.now()-310000,send:async text=>{sent.push(text);return ['ok'];}};
 const failure=await delivery.deliver(current,session);
 assert.match(failure,/回复窗口已过期/);assert.equal(sent.length,0);
 assert.equal(current.status,'ready');assert.equal(current.delivery,'failed');
 assert.equal(current.deliveryPlan.length,2);
 session.timestamp=Date.now();
 assert.equal(await delivery.deliver(current,session),undefined);
 assert.equal(current.delivery,'sent');assert.equal(current.deliveryCursor,2);
 assert.equal(sent.length,2);assert.ok(sent.every(message=>message.startsWith('<img')));
});

test('reply segments keep channel order while another channel can send independently',async()=>{
 const delivery=setup(),events=[];let release;
 const blocked=new Promise(resolve=>{release=resolve;});
 const first=job('first');first.output=[{type:'text',text:'a'.repeat(16)+'b'.repeat(16)}];
 const session={platform:'qq',timestamp:Date.now(),send:async text=>{events.push(text);if(text.startsWith('a'))await blocked;return ['ok'];}};
 const a=delivery.deliver(first,session);await wait();
 const second=job('second'),b=delivery.deliver(second,session);
 assert.match(await delivery.deliver(second,session),/正在发送/);
 await delivery.deliver(job('other','qq:bob'),session);await wait();
 assert.deepEqual(events,['a'.repeat(16),'other']);
 release();await Promise.all([a,b]);
 assert.deepEqual(events,['a'.repeat(16),'other','b'.repeat(16),'second']);
 assert.equal(delivery.locks.size,0);assert.equal(delivery.tails.size,0);
});

test('shutdown stops queued and later segments while preserving acknowledged delivery cursors',async()=>{
 const delivery=setup(),events=[];let release;
 const blocked=new Promise(resolve=>{release=resolve;});
 const first=job('first');first.output=[{type:'text',text:'a'.repeat(16)+'b'.repeat(16)}];
 const session={platform:'qq',timestamp:Date.now(),send:async text=>{events.push(text);await blocked;return ['ok'];}};
 const second=job('second'),a=delivery.deliver(first,session);await wait();const b=delivery.deliver(second,session);
 delivery.close();release();await Promise.all([a,b]);
 assert.deepEqual(events,['a'.repeat(16)]);assert.equal(first.deliveryCursor,1);
 assert.equal(first.delivery,'failed');assert.equal(second.delivery,'failed');
 assert.equal(delivery.locks.size,0);assert.equal(delivery.tails.size,0);
});

test('a failed queued-delivery save cannot let a later reply overtake the current stream',async()=>{
 const delivery=setup(),events=[];let release,failed=false;
 const held=new Promise(resolve=>{release=resolve;});
 delivery.save=j=>{if(j.id==='second'&&!failed){failed=true;throw Error('disk full');}};
 const session={platform:'qq',timestamp:Date.now(),send:async text=>{events.push(text);if(text==='first')await held;return ['ok'];}};
 const a=delivery.deliver(job('first'),session);await wait();
 const b=delivery.deliver(job('second'),session),c=delivery.deliver(job('third'),session);
 await wait();const whileBlocked=[...events];release();await Promise.all([a,b,c]);
 assert.deepEqual(whileBlocked,['first']);assert.deepEqual(events,['first','third']);
 assert.equal(delivery.locks.size,0);assert.equal(delivery.tails.size,0);
});
