const { test }=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {WebBridge,webFailure,PROTOCOL_VERSION}=require('../../src/adapters/transports/web-bridge.cjs');
const {createRunner}=require('../../src/app/engines.cjs');
const {adapters}=require('../helpers/adapters.cjs');
const {saveAsset}=require('../../src/lib/reply-assets.cjs');
const {animatedGif}=require('../helpers/media.cjs');
const temp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'web-bridge-test-'));
const chatGPT='provider-chatgpt-unified-v1';

test('unsupported website models and missing thinking controls are actionable browser failures',()=>{
 assert.equal(webFailure('当前账号无法使用 Gemini 模型 Carbon；本次未提交','gemini').code,'browser_interaction');
 assert.equal(webFailure('无法定位可用的 DeepSeek 深度思考开关；本次未提交','deepseek').code,'browser_interaction');
 assert.equal(webFailure('当前页面是 Codex，请切回 ChatGPT；本次未提交').code,'browser_interaction');
 assert.equal(webFailure('无法确认当前为 ChatGPT 页面，已停止操作').code,'browser_interaction');
});

for(const provider of ['gemini','deepseek'])test(provider+' settings require site-specific upgrade capability even when legacy reasoning is advertised',async t=>{
 const {b,job}=await setup(t);Object.assign(job,{provider,mode:'chat',reasoningEffort:provider==='gemini'?'high':'off',...(provider==='gemini'?{webModel:'Hydrogen'}:{})});
 const heartbeat=async caps=>b.handle({method:'GET',url:'/state',headers:{'x-bridge-token':b.token,'x-bridge-capabilities':caps}},{writeHead(){},end(){}});
 const legacy='reasoning,provider-'+provider+'-v1';await heartbeat(legacy);
 await assert.rejects(b.run(job),e=>e.code==='browser_upgrade');assert.equal(b.pending,null);
 await heartbeat(legacy+',provider-'+provider+'-settings-v1');
 const result=b.run(job).catch(e=>e);await new Promise(setImmediate);
 assert.equal(b.requestInfo().reasoningEffort,job.reasoningEffort);assert.equal(b.requestInfo().webModel,job.webModel);
 await heartbeat(legacy);assert.equal((await result).code,'browser_upgrade');assert.equal(b.pending,null);
});

for(const token of ['', '  \n', 'malformed-token'])test('invalid persisted tokens fail closed before listening: '+JSON.stringify(token),t=>{
 const root=temp();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const file=path.join(root,'web-bridge-token');fs.writeFileSync(file,token);
 let bridge;
 try{assert.throws(()=>{bridge=new WebBridge({root,port:0});},/令牌.*无效|令牌.*为空/);}
 finally{bridge?.close();}
 assert.equal(fs.readFileSync(file,'utf8'),token,'must preserve the invalid file for explicit repair');
 assert.equal(fs.existsSync(path.join(root,'web-bridge-port')),false);
});

test('restarting the bridge reuses its token without rewriting or truncating it',async t=>{
 const root=temp();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const first=new WebBridge({root,port:0});await first.ready;first.close();
 const token=first.token,writes=[];const write=fs.writeFileSync;
 t.mock.method(fs,'writeFileSync',function(file,...args){writes.push(file);return write.call(this,file,...args);});
 const next=new WebBridge({root,port:0});t.after(()=>next.close());await next.ready;
 assert.equal(next.token,token);
 assert.ok(!writes.includes(path.join(root,'web-bridge-token')));
 assert.equal((await fetch('http://127.0.0.1:'+next.port+'/state')).status,401);
 assert.equal(next.lastSeen,0);
});

test('native skill tasks send only a skill name and the original input and image attachments', async t => {
 const {parseSkill}=require('../../src/core/skills.cjs');
 const {b,job,call}=await setup(t);
 await b.handle({method:'GET',url:'/state',headers:{'x-bridge-token':b.token,'x-bridge-capabilities':chatGPT+',native-skills,reasoning,chatgpt-model-picker-v1'}},{writeHead:()=>{},end:()=>{}});
 Object.assign(job,{mode:'chat',reasoningEffort:'high',webModel:'GPT-6.3 Astra'});
 job.skill=parseSkill('---\nname: summarize\ndescription: 整理材料\n---\n保留事实与时间', 'summarize');
 job.input.push({type:'image',file:'input-0.png',mime:'image/png',size:128});
 const result=b.run(job).catch(e=>e);await new Promise(setImmediate);
 const request=b.requestInfo();
 assert.ok(request,'ChatGPT must accept a native skill in the same composer as the chosen model');
 assert.equal(request.mode,'chat');
 assert.equal(request.webModel,'GPT-6.3 Astra');
 assert.equal(request.reasoningEffort,'high');
 assert.equal(request.text,'a blue circle');
 assert.deepEqual(request.skill,{name:'summarize'});
 assert.ok(!JSON.stringify(request).includes(job.skill.instructions));
 assert.equal(request.images[0].name,'input-0.png');
 assert.equal(job.input[0].text,'a blue circle');
 await call('/failure',{id:job.id,message:'结束验收'});await result;
});
test('native skills fail before submission with older extensions, including a capability change during polling',async t=>{
 const {parseSkill}=require('../../src/core/skills.cjs');
 const {b,job,call}=await setup(t);
 job.skill=parseSkill('---\nname: summarize\ndescription: 整理材料\n---\n正文','summarize');
 await call('/state');
 await assert.rejects(b.run(job),err=>err.code==='browser_upgrade'&&/@技能/.test(err.message));
 await b.handle({method:'GET',url:'/state',headers:{'x-bridge-token':b.token,'x-bridge-capabilities':chatGPT+',native-skills'}},{writeHead:()=>{},end:()=>{}});
 const result=b.run(job).catch(err=>err);await new Promise(setImmediate);
 assert.ok(b.requestInfo().skill);
 assert.equal(b.requestInfo().mode,'chat','selecting a skill does not change mode');
 assert.equal((await(await call('/state')).json()).job,null);
 assert.equal((await result).code,'browser_upgrade');
});
const id='11111111-2222-3333-4444-555555555555';
test('polling exposes one fixed attempt deadline using the configured collection budget',async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 const started=Date.now(),timeoutMs=600000;
 const result=b.run(job,{timeoutMs}).catch(e=>e);await new Promise(setImmediate);
 const first=(await(await call('/state')).json()).job;
 assert.ok(first.deadlineAt>=started+timeoutMs);
 assert.ok(first.deadlineAt<=Date.now()+timeoutMs);
 const second=(await(await call('/state')).json()).job;
 assert.equal(second.deadlineAt,first.deadlineAt,'polling must not renew the attempt budget');
 await call('/failure',{id:job.id,message:'结束验收'});await result;
});
for(const [wait,budget,expired] of [[30000,300000,false],[270000,300000,true],[310000,300000,true],[20000,20000,true]])
test('QQ web admission after an external web job: wait '+wait+', budget '+budget,async t=>{
 const {b,job,call}=await setup(t);
 const start=Date.now();let now=start;t.mock.method(Date,'now',()=>now);
 await call('/state');
 const external=b.run({...job,id:'external'},{timeoutMs:420000});
 const runner=createRunner({...adapters({web:b}),replyTimeoutMs:budget,
  getSession:()=>({platform:'qq',timestamp:start}),onProgress(){}});
 const outcome=runner(job,new AbortController().signal,()=>{}).catch(err=>err);
 await new Promise(setImmediate);
 now+=wait;
 assert.equal((await(await call('/state')).json()).job.id,'external');
 b.pending.finish(null,[]);await external;await new Promise(setImmediate);
 const offered=(await(await call('/state')).json()).job;
 if(expired){
  assert.equal(offered,null);assert.equal((await outcome).code,'reply_expired');
 }else{
  assert.equal(offered.id,job.id);assert.equal(offered.deadlineAt,start+budget);
  now=start+299000;
  const segments=[{type:'text',text:'完整回复'}];
  assert.equal((await call('/result',{id:job.id,threadId:id,segments})).status,200);
  assert.deepEqual(await outcome,segments,'already submitted results survive QQ delivery expiry');
 }
});
test('cancelling a FIFO waiter settles it immediately and keeps the next job behind the active job',async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 const active=b.run({...job,id:'active'});
 const controller=new AbortController();
 let failure;
 const cancelled=b.run({...job,id:'cancelled'},{signal:controller.signal}).catch(err=>{failure=err;});
 const next=b.run({...job,id:'next'});
 await new Promise(setImmediate);controller.abort();await new Promise(setImmediate);
 assert.equal(failure?.code,'cancelled');assert.equal(b.requestInfo().id,'active');
 b.pending.finish(null,[]);await active;await cancelled;await new Promise(setImmediate);
 assert.equal(b.requestInfo().id,'next');b.pending.finish(null,[]);await next;
});
test('pre-unification workers cannot admit or claim even plain ChatGPT jobs, but still support other providers',async t=>{
 const {b,job,call}=await setup(t);
 const legacy='web-modes,native-skills,reasoning,chatgpt-model-picker-v1,provider-gemini-v1';
 const poll=async caps=>(await (await fetch(`http://127.0.0.1:${b.port}/state`,{
  headers:{'x-bridge-token':b.token,'x-bridge-capabilities':caps},
 })).json()).job;
 await poll(legacy);
 assert.equal(b.health().online,true);
 assert.equal(b.supportsProvider('chatgpt'),false);
 assert.equal(b.supportsProvider('gemini'),true);
 for(const settings of [{},{reasoningEffort:'instant'},{mode:'chat',skill:{name:'some-skill'}}])
  await assert.rejects(b.run({...job,...settings}),err=>err.code==='browser_upgrade'&&/ChatGPT.*扩展/.test(err.message));
 await call('/state');
 const result=b.run(job).catch(err=>err);await new Promise(setImmediate);
 assert.equal(b.requestInfo().id,job.id);
 assert.equal(await poll(legacy),null);
 assert.equal((await result).code,'browser_upgrade');
});
for (const submitted of [false,true])
test('a stale worker poll cannot claim or interrupt an offered ChatGPT task, submitted='+submitted,async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 const result=b.run(job).catch(err=>err);
 const active=(await (await call('/state')).json()).job;
 assert.equal(active.id,job.id);
 if(submitted)assert.equal((await call('/progress',{id:active.id,phase:'submitted',threadId:id})).status,200);
 const stale=await fetch(`http://127.0.0.1:${b.port}/state`,{
  headers:{'x-bridge-token':b.token,'x-bridge-capabilities':'web-modes,reasoning,chatgpt-model-picker-v1'},
 });
 assert.equal((await stale.json()).job,null);
 assert.equal(b.pending?.requestId,active.id);
 assert.equal((await (await call('/state')).json()).job.id,job.id);
 const segments=[{type:'text',text:'已提交的回复'}];
 assert.equal((await call('/result',{id:job.id,threadId:id,segments})).status,200);
 assert.deepEqual(await result,segments);
});
test('the webpage transport rejects unsupported modes, unknown providers, and unsupported native skills before publishing',async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 await assert.rejects(b.run({...job,mode:'local'}),err=>err.code==='mode_mismatch'&&/不支持当前模式/.test(err.message));
 await assert.rejects(b.run({...job,mode:'unknown'}),err=>err.code==='mode_mismatch'&&/不支持当前模式/.test(err.message));
 await assert.rejects(b.run({...job,mode:'work'}),err=>err.code==='mode_mismatch'&&/不支持当前模式/.test(err.message));
 await assert.rejects(b.run({...job,provider:'lmstudio'}),/未知的网页供应商/);
 for(const provider of ['gemini','deepseek']){
  await assert.rejects(b.run({...job,provider,mode:'chat',skill:{name:'some-skill'}}),err=>err.code==='mode_mismatch'&&/技能/.test(err.message));
 }
 assert.equal(b.pending,null);
});
test('cancellation inside the initial progress callback is registered before notification',async t=>{
 const {b,job,call}=await setup(t);await call('/state');const controller=new AbortController();
 const result=b.run(job,{signal:controller.signal,onProgress:()=>controller.abort()}).catch(e=>e);
 await new Promise(setImmediate);
 const wasCancelled=!!b.pending?.cancelled;
 await call('/failure',{id:job.id,message:'结束验收'});
 assert.equal(wasCancelled,true);assert.equal((await result).code,'cancelled');
});

test('closing inside the thread callback cannot create a task on the closed connector',async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 const result=b.run(job,{threadId:id,onThread:()=>b.close()}).catch(e=>e);
 await new Promise(setImmediate);const late=b.pending;
 if(late)late.finish(Object.assign(Error('cleanup'),{code:'test_cleanup'}));
 assert.equal((await result).code,'interrupted');assert.equal(late,null);
});
test('explicit reasoning requires a capable extension and is advertised in the task', async t=>{
 const {b,job,call}=await setup(t);
 job.reasoningEffort='high';
 await call('/state');
 await assert.rejects(b.run(job),err=>err.code==='browser_upgrade');
 const request={method:'GET',url:'/state',headers:{'x-bridge-token':b.token,'x-bridge-capabilities':chatGPT+',reasoning,chatgpt-model-picker-v1'}};
 await b.handle(request,{writeHead:()=>{},end:()=>{}});
 const result=b.run(job).catch(err=>err);await new Promise(setImmediate);
 assert.equal(b.requestInfo().reasoningEffort,'high');
 // An older extension appearing during polling must never receive this job.
 const old=await(await call('/state')).json();
 assert.equal(old.job,null);
 assert.equal((await result).code,'browser_upgrade');
});

test('ChatGPT model and Instant settings require both picker and reasoning capabilities at admission and polling',async t=>{
 const {b,job}=await setup(t);
 const picker='chatgpt-model-picker-v1';
 const poll=async caps=>(await (await fetch(`http://127.0.0.1:${b.port}/state`,{
  headers:{'x-bridge-token':b.token,'x-bridge-capabilities':chatGPT+','+caps},
 })).json()).job;
 for(const settings of [{reasoningEffort:'即时'},{reasoningEffort:'light'},{reasoningEffort:'max'},{reasoningEffort:'high'},
   {webModel:'自动',reasoningEffort:'instant'},{webModel:'GPT-6.3 Astra'}]){
  const task={...job,...settings};
  for(const caps of ['reasoning',picker]){
   await poll(caps);
   await assert.rejects(b.run(task),err=>err.code==='browser_upgrade');
   assert.equal(b.pending,null);
  }
  await poll('reasoning,'+picker);
  const result=b.run(task).catch(err=>err);
  const payload=await poll('reasoning,'+picker);
  assert.ok(payload);
  assert.equal(payload.reasoningEffort,settings.reasoningEffort==='即时'?'instant':settings.reasoningEffort);
  assert.equal(payload.webModel,settings.webModel==='自动'?'auto':settings.webModel);
  assert.equal(task.reasoningEffort,settings.reasoningEffort);
  assert.equal(task.webModel,settings.webModel);
  assert.equal(await poll('reasoning'),null);
  assert.equal((await poll('reasoning,'+picker)).id,task.id);
  b.pending.finish(null,[]);
  assert.deepEqual(await result,[]);
 }
});

test('ChatGPT with no requested model or effort only requires the unified composer',async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 const result=b.run({...job,reasoningEffort:'default',webModel:'default'});
 await new Promise(setImmediate);
 assert.equal(b.requestInfo().reasoningEffort,undefined);
 assert.equal(b.requestInfo().webModel,undefined);
 b.pending.finish(null,[]);
 await result;
});

test('ChatGPT rejects obsolete numeric tiers and conflicting Instant requests before publishing',async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 const task={...job,provider:'chatgpt',webModel:'GPT-6.3 Astra'};
 await assert.rejects(b.run({...task,mode:'chat',reasoningEffort:'tier-2'}),/用法|档位/);
 await assert.rejects(b.run({...task,mode:'chat',reasoningEffort:'即时'}),err=>err.code==='mode_mismatch'&&/即时.*默认模型/.test(err.message));
 await assert.rejects(b.run({...task,reasoningEffort:'unknown'}),/用法/);
 assert.equal(b.pending,null);
});

test('a legacy poll rejecting the first parallel job cannot receive an unchecked ChatGPT Instant job',async t=>{
 const {b,job,call}=await setup(t);
 const caps=chatGPT+',parallel-providers-v1,provider-gemini-v1,reasoning,chatgpt-model-picker-v1';
 const poll=async()=>await (await fetch(`http://127.0.0.1:${b.port}/state`,{
  headers:{'x-bridge-token':b.token,'x-bridge-capabilities':caps},
 })).json();
 await poll();
 const gemini=b.run({...job,id:'gemini',provider:'gemini'}).catch(err=>err);
 const instant=b.run({...job,reasoningEffort:'instant'}).catch(err=>err);
 await new Promise(setImmediate);
 assert.deepEqual([...b.pendingByProvider.keys()],['gemini','chatgpt']);
 assert.equal((await(await call('/state')).json()).job,null);
 assert.equal((await gemini).code,'browser_upgrade');
 assert.equal((await poll()).jobs[0]?.reasoningEffort,'instant');
 b.pending.finish(null,[]);
 await instant;
});

test('local doctor uses the actual port without changing browser availability or exposing its token', async t=>{
 const {b,root,call}=await setup(t);
 const {inspect}=require('../../scripts/doctor.cjs');
 const before=await inspect({dataDir:root});
 assert.equal(before.port,b.port);assert.equal(before.online,false);
 assert.equal(b.lastSeen,0);assert.ok(!JSON.stringify(before).includes(b.token));
 await call('/state');
 assert.equal((await inspect({dataDir:root})).online,true);
});
test('closing while a task awaits bridge readiness cannot create a pending task afterwards', async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 let release;b.ready=new Promise(resolve=>{release=resolve;});
 const result=b.run(job).catch(err=>err);await new Promise(setImmediate);
 b.close();release();await new Promise(setImmediate);
 if(b.pending)b.pending.finish(Object.assign(Error('late pending task'),{code:'test_cleanup'}));
 assert.equal((await result).code,'interrupted');
 assert.equal(b.pending,null);
});

test('failed thread persistence fails the task immediately instead of losing its binding', async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 const result=b.run(job,{onThread:()=>{throw Error('disk full at /private/secret');}}).catch(err=>err);
 await new Promise(setImmediate);
 const response=await call('/progress',{id:job.id,threadId:id,phase:'submitted'});
 assert.equal(response.status,400);
 if(b.pending)b.pending.finish(Object.assign(Error('binding remained pending'),{code:'test_cleanup'}));
 const err=await result;
 assert.equal(err.code,'state_write_failed');
 assert.ok(!err.message.includes('/private/secret'));
 assert.equal(b.pending,null);
});
test('health and rejected diagnostic routes never advertise a nonexistent browser', async t=>{
 const {b,job,call}=await setup(t);
 assert.equal((await call('/health',undefined,'wrong')).status,401);
 assert.equal((await(await call('/health')).json()).online,false);
 assert.equal((await call('/input?id=probe')).status,409);
 assert.equal((await call('/inputs')).status,404);
 assert.equal(b.lastSeen,0);
 await assert.rejects(b.run(job),err=>err.code==='browser_offline');
 await call('/state');
 const health=await(await call('/health')).json();
 assert.equal(health.online,true);
 assert.equal(health.version,PROTOCOL_VERSION);
 assert.ok(!JSON.stringify(health).includes(b.token));
});
test('a late upload from an ended task cannot write assets or fail the next task', async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 const first=b.run(job).catch(e=>e);await new Promise(setImmediate);
 let release;
 const body=new Promise(resolve=>{release=resolve;});
 let status;
 const request={method:'POST',url:`/result-asset?id=${job.id}&i=0`,headers:{'x-bridge-token':b.token},
  async *[Symbol.asyncIterator](){yield await body;}};
 const upload=b.handle(request,{writeHead:code=>{status=code;},end:()=>{}});
 await call('/failure',{id:job.id,message:'页面加载失败'});await first;
 const next={...job,id:'123456abcdef'};
 const second=b.run(next).catch(e=>e);await new Promise(setImmediate);
 release(png());await upload;
 assert.equal(status,409);assert.equal(b.pending.job.id,next.id);
 assert.equal(fs.existsSync(path.join(job.dir,'result-0.png')),false);
 await call('/failure',{id:next.id,message:'页面加载失败'});await second;
});
test('an asset retry after a lost acknowledgement is idempotent', async t=>{
 const {b,job,call,asset}=await setup(t); await call('/state');
 const result=b.run(job); await new Promise(setImmediate);
 for(let attempt=0;attempt<2;attempt++)assert.equal((await asset(`/result-asset?id=${job.id}&i=0`,png())).status,200);
 assert.equal((await call('/result',{id:job.id,threadId:id,segments:[{type:'image',asset:0}]})).status,200);
 assert.equal((await result)[0].asset,0);
 assert.equal(JSON.parse(fs.readFileSync(path.join(job.dir,'result.json'))).id,job.id);
});

test('failure diagnostics cannot strand a promise when the job directory disappears', async t=>{
 const {b,job,call}=await setup(t); await call('/state');
 job.dir=path.join(job.dir,'missing');
 const result=b.run(job).catch(e=>e); await new Promise(setImmediate);
 await call('/failure',{id:job.id,message:'ChatGPT 页面加载超时'});
 assert.equal((await result).code,'browser_interaction');
 assert.equal(b.pending,null);
});

test('a same-character-length non-ASCII token is rejected without crashing', async t=>{
 const {b,call}=await setup(t);
 assert.equal((await call('/state',undefined,'é'.repeat(b.token.length))).status,401);
 assert.equal((await call('/state')).status,200);
});
function png(width=8,height=8,size=256){const bytes=Buffer.alloc(size);Buffer.from('89504e470d0a1a0a','hex').copy(bytes,0);bytes.writeUInt32BE(13,8);Buffer.from('IHDR','latin1').copy(bytes,12);bytes.writeUInt32BE(width,16);bytes.writeUInt32BE(height,20);return bytes;}
async function setup(t){
 const root=temp(),b=new WebBridge({root,port:0});await b.ready;t.after(()=>b.close());
 const call=async(route,body,token=b.token)=>fetch(`http://127.0.0.1:${b.port}${route}`,{method:body?'POST':'GET',headers:{'x-bridge-token':token,'x-bridge-capabilities':chatGPT,'Content-Type':'application/json'},body:body?JSON.stringify(Object.hasOwn(body,'provider')?body:{provider:'chatgpt',...body}):undefined});
 const asset=(route,bytes,token=b.token,provider='chatgpt')=>fetch(`http://127.0.0.1:${b.port}${route}`,{method:'POST',headers:{'x-bridge-token':token,'Content-Type':'image/png',...(provider?{'x-bridge-provider':provider}:{})},body:bytes});
 return {b,root,call,asset,job:{id:'abcdef123456',input:[{type:'text',text:'a blue circle'}],dir:root}};
}

test('before-send checks the current attempt without changing progress or submission evidence', async t => {
 const {b,root,call,job}=await setup(t);
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 await call('/state');
 const controller=new AbortController(),progress=[];
 const result=b.run(job,{signal:controller.signal,onProgress:message=>progress.push(message)}).catch(err=>err);
 const {job:state}=await(await call('/state')).json();
 const before=progress.slice();
 const check=async()=>await(await call('/progress',{id:state.id,phase:'before-send'})).json();
 assert.deepEqual(await check(),{ok:true,cancelled:false,submitted:false,deadlineAt:state.deadlineAt});
 assert.deepEqual(progress,before);
 await call('/progress',{id:state.id,phase:'submitted'});
 assert.equal((await check()).submitted,true);
 controller.abort();
 assert.equal((await check()).cancelled,true);
 await call('/failure',{id:state.id,message:'cancelled'});
 assert.equal((await result).code,'cancelled');
 assert.equal((await call('/progress',{id:state.id,phase:'before-send'})).status,409);
});

test('parallel polling keeps provider FIFO, assets, cancellation and result receipts isolated', async t => {
 const {b,root,call,asset,job}=await setup(t);
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const caps=chatGPT+',parallel-providers-v1,provider-gemini-v1,provider-deepseek-v1';
 const poll=async()=>await (await fetch(`http://127.0.0.1:${b.port}/state`,{
  headers:{'x-bridge-token':b.token,'x-bridge-capabilities':caps},
 })).json();
 assert.deepEqual((await poll()).jobs,[]);
 const tasks=['chatgpt','gemini','deepseek'].map((provider,index)=>{
  const dir=path.join(root,provider);
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir,'input.png'),Buffer.from([index]));
  return {...job,provider,dir,id:'same-id',input:[...job.input,{type:'image',file:'input.png',mime:'image/png'}]};
 });
 const controller=new AbortController();
 const chat=b.run(tasks[0]),gemini=b.run(tasks[1]),deep=b.run(tasks[2],{signal:controller.signal}).catch(err=>err);
 const next=b.run({...tasks[0],id:'next-chatgpt'});
 assert.deepEqual((await poll()).jobs.map(task=>[task.provider,task.id]),tasks.map(task=>[task.provider,task.id]));
 const makeInput=provider=>`/input?id=same-id&i=0${provider?'&provider='+provider:''}`;
 assert.equal((await call(makeInput())).status,409);
 for(const [index,task] of tasks.entries()){
  const response=await call(makeInput(task.provider));
  assert.equal(response.status,200);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()),Buffer.from([index]));
 }
 const pictures=[png(8,8),png(24,24)];
 for(const [index,task] of tasks.slice(0,2).entries())
  assert.equal((await asset('/result-asset?id=same-id&i=0',pictures[index],b.token,task.provider)).status,200);
 controller.abort();
 assert.deepEqual((await poll()).jobs.filter(task=>task.cancelled).map(task=>task.provider),['deepseek']);
 assert.equal((await call('/failure',{id:'same-id',provider:'deepseek',message:'cancelled'})).status,200);
 assert.equal((await deep).code,'cancelled');
 const payloads=[
  {id:'same-id',provider:'gemini',threadId:'0123456789abcdef',segments:[{type:'image',asset:0}]},
  {id:'same-id',provider:'chatgpt',threadId:id,segments:[{type:'image',asset:0}]},
 ];
 assert.equal((await call('/result',payloads[0])).status,200);
 await gemini;
 assert.deepEqual((await poll()).jobs.map(task=>task.id),['same-id']);
 assert.equal((await call('/result',payloads[1])).status,200);
 await chat;
 assert.deepEqual((await poll()).jobs.map(task=>task.id),['next-chatgpt']);
 assert.equal((await call('/result',payloads[0])).status,200,'Gemini retry remains idempotent after ChatGPT finishes');
 for(const [index,task] of tasks.slice(0,2).entries())
  assert.deepEqual(fs.readFileSync(path.join(task.dir,'result-0.png')),pictures[index]);
 const cancelled=next.catch(err=>err);
 b.close();
 assert.equal((await cancelled).code,'interrupted');
});

test('extensions without the parallel capability get one job across all providers', async t => {
 const {b,job}=await setup(t);
 const poll=async()=>await (await fetch(`http://127.0.0.1:${b.port}/state`,{
  headers:{'x-bridge-token':b.token,'x-bridge-capabilities':chatGPT+',provider-gemini-v1'},
 })).json();
 await poll();
 const first=b.run(job);
 const second=b.run({...job,id:'gemini-next',provider:'gemini'});
 assert.equal((await poll()).job.id,job.id);
 assert.equal(b.pendingByProvider.size,1);
 b.pending.finish(null,[]);
 await first;
 assert.equal((await poll()).job.id,'gemini-next');
 b.pending.finish(null,[]);
 await second;
});

test('automatic browser selection keeps standby heartbeats and old extensions from claiming tasks',async t=>{
 const {b,job}=await setup(t);
 const request=(browser,route='/state',body)=>fetch(`http://127.0.0.1:${b.port}${route}`,{
  method:body?'POST':'GET',headers:{'x-bridge-token':b.token,'x-bridge-capabilities':chatGPT,'Content-Type':'application/json',...(browser?{'x-bridge-browser':browser}:{})},
  body:body?JSON.stringify(body):undefined});
 b.selectBrowser('chrome');
 assert.equal((await(await request('edge')).json()).paused,true);assert.equal(b.health().online,false);
 const old=await(await request()).json();assert.equal(old.job,null);assert.match(old.status,/新版扩展/);
 assert.equal(b.health().online,false);
 await request('chrome');assert.equal(b.health().online,true);
 b.selectBrowser('edge');assert.equal(b.health().online,false,'the previous browser heartbeat must not satisfy a fallback');
 assert.equal((await(await request('chrome')).json()).paused,true);assert.equal(b.health().online,false);
 await request('edge');assert.equal(b.health().online,true);
 const task=b.run(job).catch(error=>error);await new Promise(setImmediate);
 assert.throws(()=>b.selectBrowser('chrome'),/任务执行中/);
 const active=(await(await request('edge')).json()).job;assert.equal(active.id,job.id);
 const standby=await(await request('chrome')).json();assert.equal(standby.job,null);assert.equal(standby.paused,true);
 for(const route of ['/progress','/failure','/result'])
  assert.equal((await request('chrome',route,{id:job.id,message:'late',phase:'submitted'})).status,409);
 assert.equal(b.pending.submitted,undefined);
 assert.equal((await fetch(`http://127.0.0.1:${b.port}/input?id=${job.id}&i=0`,{headers:{'x-bridge-token':b.token,'x-bridge-browser':'chrome'}})).status,409);
 assert.equal((await fetch(`http://127.0.0.1:${b.port}/result-asset?id=${job.id}&i=0`,{method:'POST',
  headers:{'x-bridge-token':b.token,'x-bridge-browser':'chrome','Content-Type':'image/png'},body:png()})).status,409);
 assert.equal(b.pending.assets.size,0);
 assert.equal((await request('edge','/result',{id:job.id,provider:'chatgpt',threadId:id,segments:[{type:'text',text:'selected browser reply'}]})).status,200);
 assert.deepEqual(await task,[{type:'text',text:'selected browser reply'}]);
});

test('web bridge requires local token and online extension before accepting a task',async t=>{
 const {b,job,call}=await setup(t);
 assert.equal((await call('/state',undefined,'wrong')).status,401);
 await assert.rejects(b.run(job),err=>err.code==='browser_offline');
 await call('/state');const p=b.run(job).catch(e=>e);await new Promise(setImmediate);
 assert.equal((await call('/state')).status,200);
 const state=await(await call('/state')).json();
 assert.equal(state.version,PROTOCOL_VERSION);
 assert.equal(state.job.id,job.id);
 assert.equal(state.job.text,'a blue circle');
 assert.equal((await call('/progress',{id:'foreign',phase:'submitted'})).status,409);
 await call('/failure',{id:job.id,message:'ChatGPT 页面加载超时'});
 assert.equal((await p).code,'browser_interaction');
});
test('web result thread must match saved conversation; a mismatch cannot return a reply',async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 const p=b.run(job,{threadId:id}).catch(e=>e);await new Promise(setImmediate);
 const response=await call('/result',{id:job.id,threadId:'99999999-2222-3333-4444-555555555555',segments:[{type:'text',text:'hi'}]});
 assert.equal(response.status,400);assert.equal((await p).code,'thread_mismatch');
 assert.equal(fs.existsSync(path.join(job.dir,'reply.md')),false);
});
test('browser cancellation waits for acknowledgement and never accepts a late reply',async t=>{
 const {b,job,call}=await setup(t);await call('/state');const controller=new AbortController();
 const p=b.run(job,{signal:controller.signal}).catch(e=>e);await new Promise(setImmediate);controller.abort();
 assert.equal((await(await call('/state')).json()).job.cancelled,true);
 await call('/result',{id:job.id,threadId:id,segments:[{type:'text',text:'late'}]});
 assert.equal((await p).code,'cancelled');assert.equal(fs.existsSync(path.join(job.dir,'reply.md')),false);
});
test('a text reply is stored whole and keeps its code fences on disk',async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 const p=b.run(job).catch(e=>e);await new Promise(setImmediate);
 const segments=[{type:'text',text:'两种写法：'},{type:'code',language:'js',text:'const a = 1;'},{type:'text',text:'第二种同理。'}];
 assert.equal((await call('/result',{id:job.id,threadId:id,segments})).status,200);
 assert.deepEqual(await p,[
  {type:'text',text:'两种写法：'},
  {type:'code',language:'js',text:'const a = 1;'},
  {type:'text',text:'第二种同理。'},
 ]);
 assert.equal(fs.readFileSync(path.join(job.dir,'reply.md'),'utf8'),'两种写法：\n\n```js\nconst a = 1;\n```\n\n第二种同理。');
});
test('a model refusal is an ordinary reply, not a failure',async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 const p=b.run(job).catch(e=>e);await new Promise(setImmediate);
 assert.equal((await call('/result',{id:job.id,threadId:id,segments:[{type:'text',text:'抱歉，我不能帮你做这个。'}]})).status,200);
 // 关键：拒绝必须原样回传，而不是被归成某个失败码丢掉。
 assert.deepEqual(await p,[{type:'text',text:'抱歉，我不能帮你做这个。'}]);
});
test('only technical problems are classified as failures',()=>{
 assert.equal(webFailure('请登录 ChatGPT').code,'authentication');
 assert.equal(webFailure('429 rate_limit_exceeded').code,'rate_limit');
 assert.equal(webFailure('参考图片上传超时，未提交请求').code,'browser_interaction');
 assert.equal(webFailure('当前网页会话无法确认工作模式；本次未提交').code,'browser_interaction');
 assert.equal(webFailure('读取不到回复内容').code,'reply_unreadable');
 assert.equal(webFailure('ECONNRESET').code,'network');
 // 会话消失必须是独立的码：调用方解绑后，只在确认未提交时自动恢复本条消息。
 assert.equal(webFailure('ChatGPT 网页会话已不存在或无法打开').code,'thread_gone');
 assert.equal(webFailure('ChatGPT 会话不匹配，未执行操作').code,'thread_mismatch');
 // 拒绝文案不再被当成失败分类。
 assert.equal(webFailure('抱歉，我不能生成该图片。').code,'execution_failed');
});

for(const submitted of ['none','submitted','reading','asset','unknown'])
test('thread recovery requires explicit pre-submission evidence: '+submitted,async t=>{
 const {b,job,call,asset}=await setup(t);await call('/state');
 const result=b.run(job,{threadId:id}).catch(err=>err);await new Promise(setImmediate);
 if(['submitted','reading'].includes(submitted))await call('/progress',{id:job.id,phase:submitted});
 if(submitted==='asset')await asset(`/result-asset?id=${job.id}&i=0`,png());
 await call('/failure',{id:job.id,message:'conversation not found',
  ...(submitted==='unknown'?{}:{beforeSubmission:true})});
 const err=await result;
 assert.equal(err.code,'thread_gone');assert.equal(err.beforeSubmission,submitted==='none');
});
test('a page-structure probe from the extension is kept beside the job, never breaking the report',async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 const p=b.run(job).catch(e=>e);await new Promise(setImmediate);
 const probe={turns:3,roleNodes:['h4@assistant'],images:[{src:'blob:',alt:'',w:1024,h:1024,complete:true,inUser:false}],assistantHtml:'<article></article>'};
 assert.equal((await call('/failure',{id:job.id,message:'读取不到回复内容',probe})).status,200);
 assert.equal((await p).code,'reply_unreadable');
 const file=path.join(job.dir,'dom-probe.json');
 const saved=JSON.parse(fs.readFileSync(file,'utf8'));
 assert.equal(saved.turns,3);assert.equal(saved.images[0].w,1024);assert.ok(saved.at>0);
 // An oversized probe is dropped, and the failure is still reported normally.
 await call('/state');const q=b.run(job).catch(e=>e);await new Promise(setImmediate);
 await call('/failure',{id:job.id,message:'读取不到回复内容',probe:{blob:'x'.repeat(40000)}});
 assert.equal((await q).code,'reply_unreadable');
 assert.equal(JSON.parse(fs.readFileSync(file,'utf8')).turns,3);
});
test('a probe rides along with a result so a suspicious reply stays auditable',async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 const p=b.run(job).catch(e=>e);await new Promise(setImmediate);
 const probe={turns:2,images:[{src:'https:',alt:'',testid:'profile-button',w:512,h:512,complete:true,chrome:true,picked:true}],assistantHtml:'<article></article>'};
 assert.equal((await call('/result',{id:job.id,threadId:id,segments:[{type:'text',text:'hi'}],probe})).status,200);
 assert.deepEqual(await p,[{type:'text',text:'hi'}]);
 const saved=JSON.parse(fs.readFileSync(path.join(job.dir,'result-probe.json'),'utf8'));
 assert.equal(saved.images[0].chrome,true);assert.equal(saved.images[0].w,512);assert.ok(saved.at>0);
 // A result without a probe writes nothing extra and still lands normally.
 const second=await setup(t);await second.call('/state');
 const q=second.b.run(second.job).catch(e=>e);await new Promise(setImmediate);
 await second.call('/result',{id:second.job.id,threadId:id,segments:[{type:'text',text:'ok'}]});
 assert.deepEqual(await q,[{type:'text',text:'ok'}]);
 assert.equal(fs.existsSync(path.join(second.job.dir,'result-probe.json')),false);
});
test('reply images are uploaded as raw bytes and referenced by index',async t=>{
 const {b,job,call,asset}=await setup(t);await call('/state');
 const p=b.run(job).catch(e=>e);await new Promise(setImmediate);
 assert.equal((await asset(`/result-asset?id=${job.id}&i=0`,png(1024,768))).status,200);
 assert.equal((await asset(`/result-asset?id=${job.id}&i=1`,png(512,512))).status,200);
 assert.equal((await call('/result',{id:job.id,threadId:id,segments:[
   {type:'text',text:'两个版本：'},
   {type:'image',asset:0,mime:'image/png'},
   {type:'text',text:'或者：'},
   {type:'image',asset:1,mime:'image/png'},
 ]})).status,200);
 assert.deepEqual(await p,[
  {type:'text',text:'两个版本：'},
  {type:'image',asset:0,mime:'image/png'},
  {type:'text',text:'或者：'},
  {type:'image',asset:1,mime:'image/png'},
 ]);
 assert.equal(fs.existsSync(path.join(job.dir,'result-0.png')),true);
 assert.equal(fs.existsSync(path.join(job.dir,'result-1.png')),true);
});

test('public web references become native QQ images in place and unavailable previews keep their text', async t => {
 const { b, job, call, asset } = await setup(t);
 const { Readable } = require('node:stream');
 const { createQQPlatform } = require('../../src/adapters/platforms/qq.cjs');
 const requests = [];
 t.mock.method(require('node:https'), 'get', (url, options, callback) => {
  requests.push(url.pathname);
  assert.match(options.headers['User-Agent'],/Koishi-GPT-Bridge/);
  const response = Readable.from([url.pathname === '/invalid' ? Buffer.alloc(40) : animatedGif()]);
  response.statusCode = url.pathname === '/private' ? 302 : 200;
  response.headers = response.statusCode === 302 ? { location: 'http://127.0.0.1/private' } : {};
  callback(response);
  return response;
 });
 await call('/state');
 const result = b.run(job);
 await new Promise(setImmediate);
 await asset('/result-asset?id='+job.id+'&i=0',png());
 const notice = { type:'text', text:'（网页参考配图可在 ChatGPT 原回复中查看。）' };
 const web = path => ({ ...notice, webImageUrl:'https://1.1.1.1'+path });
 const title = { type:'text', text:'2004 年原版' }, source = { type:'text', text:'来源 (https://example.com)' };
 const generated = { type:'image', asset:0, mime:'image/png' };
 const body = { id:job.id, threadId:id, segments:[
  title, web('/photo?signature=private'), source, web('/private'), web('/invalid'), generated, web('/second'),
  { ...notice, webImageUrl:'https://user:password@1.1.1.1/credentials' },
 ] };
 assert.equal((await call('/result',body)).status,200);
 const reference = asset => ({ type:'image', asset, mime:'image/gif', webReference:true });
 const output = await result;
 assert.deepEqual(output,[title,reference(1),source,notice,notice,generated,reference(2),notice]);
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(job.dir,'result.json'))).segments,output);
 assert.equal((await call('/result',body)).status,200);
 assert.deepEqual(requests,['/photo','/private','/invalid','/second']);
 const messages = require('../../src/lib/reply.cjs').toMessages(output).messages;
 const qq = createQQPlatform({allowedUsers:[]});
 assert.equal(qq.render(messages[1],job),'<img src="data:image/gif;base64,'+animatedGif().toString('base64')+'"/>');
 assert.ok(!fs.readFileSync(path.join(job.dir,'reply.md'),'utf8').includes('signature'));
});

for (const cancel of [false,true]) test('an in-flight web reference download is shared by result retries, cancelled: '+cancel, async t => {
 const { b, job, call } = await setup(t);
 const { PassThrough } = require('node:stream');
 let finishDownload, downloads = 0;
 const started = new Promise(resolve => t.mock.method(require('node:https'),'get',(_url,_options,callback)=>{
  const response = new PassThrough();
  response.statusCode = 200; response.headers = {};
  callback(response);
  downloads++; finishDownload = () => response.end(animatedGif()); resolve();
  return response;
 }));
 await call('/state');
 const controller = new AbortController();
 const result = b.run(job,{signal:controller.signal}).catch(err=>err);
 await new Promise(setImmediate);
 const body = {id:job.id,threadId:id,segments:[{type:'text',text:'查看原图',webImageUrl:'https://1.1.1.1/photo'}]};
 const first = call('/result',body);
 await started;
 const retry = call('/result',body);
 if (cancel) controller.abort();
 finishDownload();
 assert.deepEqual((await Promise.all([first,retry])).map(response=>response.status),cancel?[409,409]:[200,200]);
 const outcome = await result;
 assert.equal(downloads,1);
 assert.equal(fs.existsSync(path.join(job.dir,'result-0.gif')),!cancel);
 if (cancel) assert.equal(outcome.code,'cancelled');
 else assert.deepEqual(outcome,[{type:'image',asset:0,mime:'image/gif',webReference:true}]);
});
test('GIF and PNG files keep their bytes and order, including upload retries and a forged MIME',async t=>{
 const {b,job,call,asset}=await setup(t);await call('/state');
 const result=b.run(job).catch(e=>e);await new Promise(setImmediate);
 const gif=animatedGif();
 for(let attempt=0;attempt<2;attempt++)assert.equal((await asset(`/result-asset?id=${job.id}&i=0`,gif)).status,200);
 assert.equal((await asset(`/result-asset?id=${job.id}&i=1`,png())).status,200);
 assert.equal((await call('/result',{id:job.id,threadId:id,segments:[
  {type:'text',text:'动画：'},{type:'image',asset:0,mime:'image/png'},
  {type:'text',text:'静态图：'},{type:'image',asset:1,mime:'image/gif'},
 ]})).status,200);
 const segments=await result;
 assert.equal(segments[1].mime,'image/gif');assert.equal(segments[3].mime,'image/png');
 assert.deepEqual(fs.readFileSync(path.join(job.dir,'result-0.gif')),gif);
 assert.equal(fs.existsSync(path.join(job.dir,'result-0.png')),false);
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(job.dir,'result.json'))).segments,segments);
});
test('GIF upload retries cannot replace the original animation with a different file',async t=>{
 const {b,job,call,asset}=await setup(t);await call('/state');
 const result=b.run(job).catch(e=>e);await new Promise(setImmediate);
 assert.equal((await asset(`/result-asset?id=${job.id}&i=0`,animatedGif())).status,200);
 assert.equal((await asset(`/result-asset?id=${job.id}&i=0`,png())).status,400);
 assert.equal((await result).code,'image_invalid');
 assert.deepEqual(fs.readFileSync(path.join(job.dir,'result-0.gif')),animatedGif());
});
test('truncated GIF and HTML error pages are refused without saving an asset',()=>{
 const dir=temp(),destination=path.join(dir,'result-0.gif');
 for(const bytes of [animatedGif().subarray(0,-1),Buffer.from('<html>'+ 'not a gif'.repeat(10)+'</html>')])
  assert.throws(()=>saveAsset(bytes,dir,0),err=>err.code==='image_invalid');
 assert.equal(fs.existsSync(destination),false);
});
test('a reply that references an image the page never uploaded is refused whole',async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 const p=b.run(job).catch(e=>e);await new Promise(setImmediate);
 assert.equal((await call('/result',{id:job.id,threadId:id,segments:[{type:'image',asset:0}]})).status,400);
 assert.equal((await p).code,'reply_invalid');
 assert.equal(fs.existsSync(path.join(job.dir,'reply.md')),false);
});
test('an out-of-order asset upload is refused, so indices cannot be faked',async t=>{
 const {b,job,call,asset}=await setup(t);await call('/state');
 const p=b.run(job).catch(e=>e);await new Promise(setImmediate);
 assert.equal((await asset(`/result-asset?id=${job.id}&i=1`,png(64,64))).status,400);
 assert.equal((await asset(`/result-asset?id=foreign&i=0`,png(64,64))).status,409);
 assert.equal(fs.existsSync(path.join(job.dir,'result-1.png')),false);
 await call('/failure',{id:job.id,message:'页面加载超时'});
 await p;
});
test('unknown or empty reply segments are refused',async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 const p=b.run(job).catch(e=>e);await new Promise(setImmediate);
 assert.equal((await call('/result',{id:job.id,threadId:id,segments:[{type:'script',text:'evil'}]})).status,400);
 assert.equal((await p).code,'reply_invalid');
 const second=await setup(t);await second.call('/state');
 const q=second.b.run(second.job).catch(e=>e);await new Promise(setImmediate);
 assert.equal((await second.call('/result',{id:second.job.id,threadId:id,segments:[]})).status,400);
 assert.equal((await q).code,'empty_reply');
});
test('reply images are validated from their PNG header without external tools',()=>{
 const dir=temp(),destination=path.join(dir,'result-0.png');
 assert.throws(()=>saveAsset(Buffer.from('not an image at all, definitely not a png'),dir,0),err=>err.code==='image_invalid');
 assert.throws(()=>saveAsset(png(8,8).subarray(0,20),dir,0),err=>err.code==='image_invalid');
 assert.deepEqual(saveAsset(png(1254,1254),dir,0),{mime:'image/png',ext:'png'});
 assert.equal(fs.existsSync(destination),true);
 if(process.platform!=='win32')assert.equal(fs.statSync(destination).mode & 0o777,0o600);
});
test('reference images are advertised on /state and streamed from /input behind the token',async t=>{
 const {b,job,call}=await setup(t);
 fs.writeFileSync(path.join(job.dir,'input-0.png'),png(4,4));
 const task={...job,input:[{type:'text',text:'看看这个'},{type:'image',file:'input-0.png',mime:'image/png',size:256}]};
 await call('/state');
 const p=b.run(task).catch(e=>e);await new Promise(setImmediate);
 const state=await(await call('/state')).json();
 assert.deepEqual(state.job.images,[{index:0,mime:'image/png',name:'input-0.png',size:256}]);
 assert.equal(state.job.text,'看看这个');
 const image=await call('/input?id='+job.id+'&i=0');
 assert.equal(image.status,200);assert.equal(image.headers.get('content-type'),'image/png');
 assert.equal((await image.arrayBuffer()).byteLength,256);
 assert.equal((await call('/input?id=foreign&i=0')).status,409);
 assert.equal((await call('/input?id='+job.id+'&i=9')).status,404);
 assert.equal((await call('/input?id='+job.id+'&i=0',undefined,'wrong-token')).status,401);
 await call('/failure',{id:job.id,message:'页面加载超时'});
 await p;
});
test('a task without reference images advertises an empty list',async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 const p=b.run(job).catch(e=>e);await new Promise(setImmediate);
 const state=await(await call('/state')).json();
 assert.deepEqual(state.job.images,[]);
 assert.equal((await call('/input?id='+job.id+'&i=0')).status,404);
 await call('/failure',{id:job.id,message:'页面加载超时'});
 await p;
});


test('bound conversation ID and first submission evidence remain available for diagnosis',async t=>{
 const {b,job,call}=await setup(t);await call('/state');let bound;
 const result=b.run(job,{threadId:id,onThread:value=>{bound=value;}});await new Promise(setImmediate);
 assert.equal(bound,id);
 const evidence={workerVersion:'0.3.2',userId:'user-message',userBaseline:5,users:3,replyBlocks:2};
 await call('/progress',{id:job.id,threadId:id,phase:'submitted',evidence});
 await call('/progress',{id:job.id,threadId:id,phase:'submitted',evidence:{users:99}});
 const saved=JSON.parse(fs.readFileSync(path.join(job.dir,'submission.json')));
 assert.equal(saved.users,3);assert.equal(saved.userId,'user-message');
 await call('/result',{id:job.id,threadId:id,segments:[{type:'text',text:'done'}]});await result;
});

test('progress timing snapshots overwrite bounded state without breaking failure reports',async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 const result=b.run(job).catch(e=>e);await new Promise(setImmediate);
 const timing={sentAt:100,firstImageAt:200,waitReason:'generating'};
 await call('/progress',{id:job.id,phase:'submitted',timing});
 const updated={...timing,firstIdleAt:300,waitReason:'reading'};
 await call('/progress',{id:job.id,phase:'reading',timing:updated});
 const file=path.join(job.dir,'timing.json'),saved=JSON.parse(fs.readFileSync(file));
 assert.equal(saved.firstImageAt,200);assert.equal(saved.firstIdleAt,300);assert.equal(saved.waitReason,'reading');
 assert.ok(saved.at>0);
 assert.equal((await call('/progress',{id:'another-task',phase:'reading',timing:{sentAt:999}})).status,409);
 await call('/progress',{id:job.id,phase:'reading',timing:{oversize:'x'.repeat(20000)}});
 assert.deepEqual(JSON.parse(fs.readFileSync(file)),saved);
 await call('/failure',{id:job.id,message:'ChatGPT 页面加载超时',probe:{timing:updated}});
 assert.equal((await result).code,'browser_interaction');
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(job.dir,'dom-probe.json'))).timing,updated);
});

test('Gemini transport gates old workers and rejects cross-provider result callbacks',async t=>{
 const {b,job,call}=await setup(t);job.provider='gemini';job.mode='chat';await call('/state');
 await assert.rejects(b.run(job),err=>err.code==='browser_upgrade');
 const cap=()=>b.handle({method:'GET',url:'/state',headers:{'x-bridge-token':b.token,'x-bridge-capabilities':'provider-gemini-v1'}},{writeHead(){},end(){}});
 await cap();const result=b.run(job);await new Promise(setImmediate);
 assert.equal(b.requestInfo().provider,'gemini');
 const payload={id:job.id,threadId:'0123456789abcdef',segments:[{type:'text',text:'Gemini response'}]};
 assert.equal((await call('/result',{...payload,provider:undefined})).status,409);
 assert.equal((await call('/result',{...payload,provider:'chatgpt'})).status,409);
 assert.ok(b.pending);assert.equal((await call('/result',{...payload,provider:'gemini'})).status,200);
 assert.equal((await result)[0].text,'Gemini response');
 assert.equal(JSON.parse(fs.readFileSync(path.join(job.dir,'result.json'))).provider,'gemini');
});

test('Gemini reports an offline browser before missing worker capabilities',async t=>{
 const {b,job}=await setup(t);job.provider='gemini';job.mode='chat';
 for(const lastSeen of [0,Date.now()-91000]){
  b.lastSeen=lastSeen;
  await assert.rejects(b.run(job),err=>err.code==='browser_offline');
  assert.equal(b.pending,null);
 }
});

test('explicit foreign-provider or missing-provider image uploads cannot contaminate ChatGPT',async t=>{
 const {b,job,call,asset}=await setup(t);await call('/state');
 const result=b.run(job).catch(err=>err);await new Promise(setImmediate);
 const response=await fetch(`http://127.0.0.1:${b.port}/result-asset?id=${job.id}&i=0`,{
  method:'POST',headers:{'x-bridge-token':b.token,'Content-Type':'image/png','x-bridge-provider':'gemini'},body:png(),
 });
 assert.equal(response.status,409);
 assert.equal((await asset(`/result-asset?id=${job.id}&i=0`,png(),b.token,null)).status,409);
 assert.equal(b.pending.assets.size,0);
 assert.equal(fs.existsSync(path.join(job.dir,'result-0.png')),false);
 assert.equal((await asset(`/result-asset?id=${job.id}&i=0`,png())).status,200);
 assert.equal((await call('/result',{id:job.id,threadId:id,segments:[{type:'image',asset:0}]})).status,200);
 assert.equal((await result)[0].asset,0);
});
test('a worker capability downgrade cannot execute a queued Gemini request as ChatGPT',async t=>{
 const {b,job,call}=await setup(t);job.provider='gemini';job.mode='chat';
 b.lastSeen=Date.now();b.geminiSupported=true;
 const result=b.run(job).catch(err=>err);await new Promise(setImmediate);
 assert.equal((await(await call('/state')).json()).job,null);assert.equal((await result).code,'browser_upgrade');
});

test('a closed Gemini tab is reported under the selected provider',()=>{
 const failure=webFailure('No tab with id: 123','gemini');
 assert.equal(failure.code,'browser_interaction');assert.match(failure.message,/Gemini/);assert.doesNotMatch(failure.message,/ChatGPT/);
});

test('an invisible Gemini task is classified as a browser interaction failure',()=>{
 const failure=webFailure('Gemini 任务页仍不可见，请保持浏览器窗口在前台；本次未提交','gemini');
 assert.equal(failure.code,'browser_interaction');assert.match(failure.message,/本次未提交/);assert.doesNotMatch(failure.message,/ChatGPT/);
});

test('DeepSeek transport gates old workers and rejects cross-provider result callbacks',async t=>{
 const {b,job,call}=await setup(t);job.provider='deepseek';job.mode='chat';await call('/state');
 await assert.rejects(b.run(job),err=>err.code==='browser_upgrade');
 const cap=()=>b.handle({method:'GET',url:'/state',headers:{'x-bridge-token':b.token,'x-bridge-capabilities':'provider-deepseek-v1'}},{writeHead(){},end(){}});
 await cap();const result=b.run(job);await new Promise(setImmediate);
 assert.equal(b.requestInfo().provider,'deepseek');
 const payload={id:job.id,threadId:'ca37877b-db66-4a69-a97a-337f3d15387d',segments:[{type:'text',text:'DeepSeek response'}]};
 assert.equal((await call('/result',{...payload,provider:undefined})).status,409);
 assert.equal((await call('/result',{...payload,provider:'chatgpt'})).status,409);
 assert.ok(b.pending);assert.equal((await call('/result',{...payload,provider:'deepseek'})).status,200);
 assert.equal((await result)[0].text,'DeepSeek response');
 assert.equal(JSON.parse(fs.readFileSync(path.join(job.dir,'result.json'))).provider,'deepseek');
});

test('DeepSeek reports an offline browser before missing worker capabilities',async t=>{
 const {b,job}=await setup(t);job.provider='deepseek';job.mode='chat';
 for(const lastSeen of [0,Date.now()-91000]){
  b.lastSeen=lastSeen;
  await assert.rejects(b.run(job),err=>err.code==='browser_offline');
  assert.equal(b.pending,null);
 }
});

test('a worker capability downgrade cannot execute a queued DeepSeek request as ChatGPT',async t=>{
 const {b,job,call}=await setup(t);job.provider='deepseek';job.mode='chat';
 b.lastSeen=Date.now();b.deepseekSupported=true;
 const result=b.run(job).catch(err=>err);await new Promise(setImmediate);
 assert.equal((await(await call('/state')).json()).job,null);assert.equal((await result).code,'browser_upgrade');
});


test('DeepSeek server busy is actionable and provider-specific',()=>{const e=webFailure('服务器繁忙，请稍后重试','deepseek');assert.equal(e.code,'unavailable');assert.match(e.message,/DeepSeek.*服务器繁忙/);});

test('POST /result-asset rejects index >= MAX_ASSETS before reading the request body',async t=>{
 const {b,job,call}=await setup(t);await call('/state');
 const result=b.run(job).catch(err=>err);await new Promise(setImmediate);
 for(let i=0;i<10;i++)b.pending.assets.set(i,{mime:'image/png',ext:'png'});
 let readStarted=false,status,body='';
 const request={method:'POST',url:`/result-asset?id=${job.id}&i=10`,
  headers:{'x-bridge-token':b.token,'x-bridge-provider':'chatgpt'},
  async *[Symbol.asyncIterator](){readStarted=true;yield Buffer.from('should-not-read');}};
 await b.handle(request,{writeHead:code=>{status=code;},end:chunk=>{body=String(chunk||'');}});
 assert.equal(status,400);
 assert.equal(readStarted,false);
 assert.match(JSON.parse(body).error,/序号无效/);
 assert.equal((await result).code,'image_invalid');
});
