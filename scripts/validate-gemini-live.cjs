'use strict';
// Uses the real exported extension and Gemini website, with isolated Koishi
// state. The QQ transport is simulated and no contact or group is messaged.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {randomUUID,createHash}=require('node:crypto');
const net=require('node:net');
const plugin=require('../src/index.cjs');
const {install}=require('./install-browser-extension.cjs');
const {visionPng}=require('./vision-fixture.cjs');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function validate({root,port=5149,prepare=false,settingsOnly=false,model}={}){
 if(settingsOnly&&!model&&!prepare)throw Error('模型切换验收需要 GEMINI_MODEL（网页实际模型或模式名称）');
 if(!Number.isSafeInteger(port)||port<1||port>65535)throw Error('Gemini 验收端口必须是 1–65535 的整数');
 root=path.resolve(root||path.join(__dirname,'../data/acceptance/gemini-live'));
 fs.mkdirSync(root,{recursive:true,mode:0o700});
 if(prepare){const output=path.join(require('node:os').homedir(),'.koishi-gemini-acceptance-extension');
  install({instanceDir:path.join(__dirname,'..'),dataDir:root,outputDir:output,port});console.log('验收扩展：'+output);return;}
 // A second invocation must not borrow another process's heartbeat or replace
 // its report while it is using this port. Probe before creating runtime state.
 const probe=net.createServer();
 await new Promise((resolve,reject)=>{probe.once('error',reject);probe.listen(port,'127.0.0.1',resolve);});
 await new Promise(resolve=>probe.close(resolve));
 const owner='gemini-live',stages=[],disposes=[],marker='GEMINI-'+randomUUID().slice(0,8);
 const report={startedAt:new Date().toISOString(),backend:'real-gemini-web',qqTransport:'simulated',scope:settingsOnly?'settings-only':'text-and-images',marker,turns:[],passed:false};
 const save=()=>fs.writeFileSync(path.join(root,'validation.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
 const session=(prompt,image)=>({platform:'qq',userId:owner,channelId:owner,isDirect:true,messageId:randomUUID(),timestamp:Date.now(),sent:[],stripped:{content:prompt},
  elements:[{type:'text',attrs:{content:prompt}},...(image?[{type:'img',attrs:{src:'data:image/png;base64,'+image.toString('base64')}}]:[])],
  async send(content){this.sent.push(content);return ['simulated-'+this.sent.length];}});
 const dispatch=async s=>{const run=async i=>{if(i>=stages.length)return;const stage=stages[i];if(!stage.filter(s))return run(i+1);
  return stage.fn(s,async fallback=>{const out=await run(i+1);return out===undefined&&typeof fallback==='function'?fallback():out;});};return run(0);};
 const command=prompt=>dispatch(session(prompt));
 async function turn(name,prompt,image){
  const s=session(prompt,image),row={name,prompt,startedAt:Date.now()};report.turns.push(row);save();
  const out=await dispatch(s);if(out)throw Error(out);console.log('开始：'+name);
  while(Date.now()-row.startedAt<290000){
   const dir=path.join(root,'jobs');const jobs=fs.existsSync(dir)?fs.readdirSync(dir).map(id=>JSON.parse(fs.readFileSync(path.join(dir,id,'job.json')))):[];
   const job=jobs.find(j=>j.messageId===s.messageId);
   if(job){
    if(row.progress!==job.progress){row.progress=job.progress;console.log(name+'：'+job.progress);save();}
    if(['failed','cancelled','interrupted'].includes(job.status))throw Error(job.error||job.status);
    if(job.status==='ready'&&job.delivery==='failed')throw Error(job.deliveryError);
    if(job.status==='ready'&&job.delivery==='sent'){
     const receipt=JSON.parse(fs.readFileSync(path.join(job.dir,'result.json')));
     assert.equal(receipt.provider,'gemini');assert.equal(job.provider,'gemini');assert.ok(s.sent.length>0);
     Object.assign(row,{jobId:job.id,threadId:job.threadId,elapsedMs:Date.now()-row.startedAt,reply:fs.readFileSync(path.join(job.dir,'reply.md'),'utf8'),segments:receipt.segments,
      images:receipt.segments.filter(s=>s.type==='image').map(s=>{
       const {replyAssetPath}=require('../src/lib/reply-assets.cjs');const actual=replyAssetPath(job.dir,s.asset,s.mime),bytes=fs.readFileSync(actual);return {file:actual,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};}),passed:true});
     save();console.log(JSON.stringify({name,jobId:row.jobId,threadId:row.threadId,images:row.images.length,elapsedMs:row.elapsedMs}));return row;
    }
   }
   await pause(500);
  }
  throw Error('实际 Gemini 验收超时；未自动重发');
 }
 try{
  plugin.apply({intersect:filter=>({middleware:fn=>stages.push({filter,fn})}),setInterval(){},on:(event,fn)=>{if(event==='dispose')disposes.push(fn);},logger:()=>({info(){},warn(){}})},
   {allowedUsers:[owner],adminUsers:[owner],dataDir:root,webBridgePort:port,notifyProgress:false,defaultWebProvider:'gemini'});
  save();console.log('等待真实扩展连接；验收记录：'+path.join(root,'validation.json'));
  const token=fs.readFileSync(path.join(root,'web-bridge-token'),'utf8').trim();
  const started=Date.now();
  for(;;){const health=await(await fetch('http://127.0.0.1:'+port+'/health',{headers:{'x-bridge-token':token},signal:AbortSignal.timeout(5000)})).json();if(health.online)break;if(Date.now()-started>20*60*1000)throw Error('验收扩展未连接');await pause(1000);}
  // Each run starts independently; earlier image-editing turns can steer a
  // reused remote conversation into returning images even for text prompts.
  assert.match(await command('/new Gemini 网页链路验收'),/已开启/);
  assert.match(await command('/provider gemini'),/Gemini/);
  if(settingsOnly){
   assert.match(await command('/admin webmodel '+model),/已设为/);
   for(const level of ['low','high']){
    assert.match(await command('/admin reasoning '+level),/已设为/);
    const row=await turn('model-thinking-'+level,'网页选项切换验收。只回复：'+marker+'-'+level);
    assert.match(row.reply,new RegExp(marker));
    const evidence=JSON.parse(fs.readFileSync(path.join(root,'jobs',row.jobId,'submission.json')));
    assert.equal(evidence.settings.reasoning,level);assert.ok(evidence.settings.model.id);
    row.settings=evidence.settings;save();
   }
   report.passed=true;return report;
  }
  const first=await turn('text-table-code','网页桥接验收。请记住校验码 '+marker+'，回复一段简短中文、一张含两行数据的 Markdown 表格和一个 JavaScript 代码块，最后写出校验码。');
  assert.match(first.reply,new RegExp(marker));assert.ok(first.segments.some(s=>s.type==='code'));assert.match(first.reply,/\|/);
  assert.match(await command('/provider chatgpt'),/ChatGPT/);assert.match(await command('/provider gemini'),/Gemini/);
  const follow=await turn('image-follow-up','请描述附件左右的颜色、形状，并写出上一条让你记住的校验码。',visionPng());
  assert.equal(follow.threadId,first.threadId);assert.match(follow.reply,new RegExp(marker));assert.match(follow.reply,/红/);assert.match(follow.reply,/蓝/);
  const generated=await turn('generated-image','Create an image of a crisp orange five-pointed star centered on a plain white background. Generate the image directly.');
  assert.equal(generated.threadId,first.threadId);assert.ok(generated.images.length>0);
  const edited=await turn('edit-image','Edit the orange star image you generated above: change only the star color from orange to green. Keep its shape, position, size and white background unchanged. Return the edited image.');
  assert.equal(edited.threadId,first.threadId);assert.ok(edited.images.length>0);assert.notEqual(edited.images[0].sha256,generated.images[0].sha256);
  assert.match(await command('/new Gemini 新话题验收'),/已开启/);
  const fresh=await turn('new-topic','只回复：新的 Gemini 话题已就绪。');assert.notEqual(fresh.threadId,first.threadId);
  report.passed=true;
 }catch(err){report.error=err.message;throw err;}
 finally{for(const fn of disposes)fn();report.finishedAt=new Date().toISOString();save();}
 return report;
}
if(require.main===module)validate({prepare:process.argv.includes('--prepare'),settingsOnly:process.argv.includes('--settings-only'),model:process.env.GEMINI_MODEL,root:process.env.GEMINI_ACCEPTANCE_ROOT,port:Number(process.env.WEB_BRIDGE_PORT||5149)}).catch(err=>{console.error(err.message);process.exitCode=1;});
module.exports={validate};
