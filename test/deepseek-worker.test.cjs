'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const source=['worker-state.js','provider-settings.js','providers/deepseek/settings.js','providers/deepseek/worker.js'].map(file=>fs.readFileSync(path.join(__dirname,'../browser-extension',file),'utf8')).join('\n');
const THREAD='ca37877b-db66-4a69-a97a-337f3d15387d';
const task={id:'ds-task',provider:'deepseek',mode:'chat',text:'prompt',images:[]};
const current=extra=>({...task,tabId:4,threadId:THREAD,baseline:[],openedAt:Date.now()-15000,...extra});
function worker(saved,result,tabs={}){
 const values={'current:deepseek':saved},calls=[];
 const storage={get current(){return values['current:deepseek'];},set current(value){values['current:deepseek']=value;}};const sandbox={Date,clearInputs(){},loadInputs:async()=>[],deepseekPageStep(){},
  api:async(route,body)=>{calls.push({route,body});return {ok:true,cancelled:false};},
  chrome:{storage:{local:{get:async()=>values,set:async d=>Object.assign(values,JSON.parse(JSON.stringify(d)))}},
   tabs:{get:async()=>({url:'https://chat.deepseek.com/a/chat/s/'+THREAD}),create:async opts=>{calls.push({create:opts});return {id:4};},remove:async()=>{},...tabs},
   scripting:{executeScript:async o=>{const [op,job]=o.args;calls.push({op,job});return [{result:await result(op,job)}];}}}};
 vm.createContext(sandbox);vm.runInContext(source,sandbox);return {storage,calls,step:job=>vm.runInContext('deepseekWorker',sandbox).step({job:job===undefined?task:job})};
}
test('DeepSeek persists intent before send and never repeats uncertain submission after restart',async()=>{
 let w;w=worker(current({phase:'filled'}),op=>{if(op==='inspect')return {};assert.equal(w.storage.current.phase,'sending');throw Error('script disconnected');});
 await w.step();assert.equal(w.calls.filter(c=>c.op==='send').length,1);assert.equal(w.calls.find(c=>c.route==='/failure').body.beforeSubmission,false);
 const r=worker(current({phase:'sending',sentAt:Date.now()-25000}),()=>({owns:false}));await r.step();
 assert.equal(r.calls.some(c=>c.op==='send'),false);assert.match(r.calls.find(c=>c.route==='/failure').body.message,/未重复发送/);
});
test('DeepSeek busy response immediately fails without another send',async()=>{
 const w=worker(current({phase:'waiting',sentAt:Date.now()}),()=>({owns:true,failure:'服务器繁忙，请稍后重试'}));await w.step();
 assert.equal(w.calls.find(c=>c.route==='/failure').body.provider,'deepseek');assert.equal(w.calls.some(c=>c.op==='send'),false);assert.equal(w.storage.current,null);
});
test('DeepSeek cannot execute Work, native skills or reasoning settings',async()=>{
 for(const extra of [{mode:'work'},{skill:{}},{reasoningEffort:'high'}]){
  const w=worker(null,()=>({}));await w.step({...task,...extra});assert.equal(w.calls.some(c=>c.create),false);assert.match(w.calls.find(c=>c.route==='/failure').body.message,/能力不匹配/);
 }
});
test('DeepSeek submits a drawing request once and returns the website capability explanation',async()=>{
 const job={...task,text:'画星星'};
 const reply='我无法直接生成图片，但可以帮你编写提示词。';
 const w=worker(current({...job,phase:'filled'}),op=>op==='inspect'?{owns:true,turnId:'-2',responseId:'2',threadId:THREAD,completed:true,replyLength:reply.length,signature:reply}:{threadId:THREAD,segments:[{type:'text',text:reply}],images:[]});
 await w.step(job);assert.equal(w.calls.filter(c=>c.op==='send').length,1);assert.equal(w.calls.find(c=>c.op==='send').job.text,job.text);
 Object.assign(w.storage.current,{phase:'waiting',signature:reply,stableAt:Date.now()-5000});
 await w.step(job);assert.equal(w.calls.filter(c=>c.op==='send').length,1);
 assert.equal(w.calls.some(c=>c.route==='/failure'),false);assert.equal(w.calls.find(c=>c.route==='/result').body.segments[0].text,reply);
});
test('DeepSeek does not silently discard an unready input image',async()=>{
 const w=worker(current({phase:'attaching',images:[{index:0}],attachSent:true,attachAt:Date.now()-61000}),()=>({attachments:0,uploading:false}));await w.step({...task,images:[{index:0}]});
 assert.match(w.calls.find(c=>c.route==='/failure').body.message,/图片上传超时/);assert.equal(w.calls.some(c=>c.op==='send'),false);
});
test('DeepSeek returns only a complete stable reply and tags the provider',async()=>{
 const w=worker(current({phase:'waiting',sentAt:Date.now()-10000,signature:'answer',stableAt:Date.now()-5000}),op=>op==='inspect'?{owns:true,turnId:'-2',responseId:'2',threadId:THREAD,completed:true,replyLength:6,signature:'answer'}:{threadId:THREAD,segments:[{type:'text',text:'answer'}],images:[]});
 await w.step();assert.equal(w.calls.find(c=>c.route==='/result').body.provider,'deepseek');assert.equal(w.storage.current,null);
});
test('DeepSeek cancellation before task start never opens or sends a page',async()=>{
 const w=worker(null,()=>({}));await w.step({...task,cancelled:true});assert.equal(w.calls.some(c=>c.create||c.op==='send'),false);
});
test('DeepSeek slow thinking retains reply budget and stops at its deadline',async()=>{
 for(const elapsed of [65000,241000]){
  const w=worker(current({phase:'waiting',sentAt:Date.now()-elapsed}),()=>({owns:true,turnId:'-2',busy:true}));await w.step();assert.equal(w.calls.some(c=>c.route==='/failure'),elapsed>240000);
 }
});
test('DeepSeek can resume after a late page reload and another reload cannot extend generation',async t=>{
 let now=Date.now(),url='about:blank',status='loading';
 t.mock.method(Date,'now',()=>now);
 const w=worker(current({phase:'waiting',sentAt:now-90000,turnId:'-2'}),
  ()=>({owns:true,turnId:'-2',busy:true}),{get:async()=>({url,status})});
 await w.step();assert.equal(w.storage.current.navigationAt,now);
 now+=1000;url='https://chat.deepseek.com/a/chat/s/'+THREAD;status='complete';await w.step();
 assert.equal(w.storage.current.phase,'waiting');assert.equal(w.storage.current.navigationAt,undefined);
 now+=148000;status='loading';await w.step();assert.equal(w.storage.current.navigationAt,now);
 now+=2000;await w.step();
 const failure=w.calls.find(c=>c.route==='/failure').body;
 assert.match(failure.message,/等待 DeepSeek 网页回复超时/);assert.equal(failure.beforeSubmission,false);
 assert.equal(w.calls.some(c=>c.op==='send'),false);
});
test('DeepSeek never clicks send while its prepared page is hidden',async()=>{
 const w=worker(current({phase:'filled'}),()=>({visibility:'hidden'}));await w.step();
 assert.equal(w.calls.some(c=>c.op==='send'),false);assert.equal(w.storage.current.sentAt,undefined);assert.equal(w.storage.current.phase,'filled');
});
test('DeepSeek restores hidden reply rendering once without resubmitting',async()=>{
 const w=worker(current({phase:'sending',sentAt:Date.now()-25000}),()=>({visibility:'hidden',owns:false}));await w.step();
 assert.ok(w.storage.current.ownershipFocusAt);assert.equal(w.calls.some(c=>c.op==='send'||c.route==='/failure'),false);
 w.storage.current.ownershipFocusAt=Date.now()-21000;await w.step();assert.match(w.calls.find(c=>c.route==='/failure').body.message,/未重复发送/);
});

test('DeepSeek applies and rechecks thinking before a single durable send',async()=>{
 const job={...task,reasoningEffort:'off'},w=worker(current({...job,phase:'settings'}),op=>op==='settings'?{applied:true,selection:{reasoning:'off'}}:op==='fill'?{filled:true}:{});
 await w.step(job);assert.equal(w.storage.current.phase,'filling');await w.step(job);await w.step(job);
 assert.equal(w.calls.filter(c=>c.op==='settings').length,2);assert.equal(w.calls.filter(c=>c.op==='send').length,1);
 assert.equal(w.calls.find(c=>c.op==='send').job.settingsSelection.reasoning,'off');
 await w.step(job);assert.equal(w.calls.filter(c=>c.op==='send').length,1);
});
test('DeepSeek refuses to send if the thinking switch cannot be confirmed',async()=>{
 const job={...task,reasoningEffort:'on'},w=worker(current({...job,phase:'filled'}),op=>op==='settings'?{error:'DeepSeek 推理程度与任务不一致；本次未提交'}:{});
 await w.step(job);assert.equal(w.calls.some(c=>c.op==='send'),false);assert.equal(w.calls.find(c=>c.route==='/failure').body.beforeSubmission,true);
});
