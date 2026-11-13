const {test}=require('node:test');
const assert=require('node:assert/strict');
const {Delivery}=require('../../src/app/delivery.cjs');
const {createQQPlatform}=require('../../src/adapters/platforms/qq.cjs');
const {Platforms}=require('../../src/core/platforms.cjs');
const platforms=new Platforms([createQQPlatform({allowedUsers:['alice']})]);

const job=(id,conversation='qq:alice')=>({id,conversation,status:'ready',delivery:'pending',output:[{type:'text',text:id}]});
const setup=()=>new Delivery({platforms,save:()=>{},status:()=>'',maxChars:16,maxTotal:1000,sendTimeoutMs:1000,mediaSendTimeoutMs:1000});
const wait=()=>new Promise(setImmediate);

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
