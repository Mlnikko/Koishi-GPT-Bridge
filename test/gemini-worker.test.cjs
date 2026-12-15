'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const source=['worker-state.js','provider-settings.js','providers/gemini/settings.js','providers/gemini/worker.js'].map(file=>fs.readFileSync(path.join(__dirname,'../browser-extension',file),'utf8')).join('\n');
const task={id:'gemini-task',provider:'gemini',mode:'chat',text:'prompt',images:[]};
const plain=v=>JSON.parse(JSON.stringify(v));
function worker(current,result,tabs={},windows){
 const values={'current:gemini':current},calls=[];
 const storage={get current(){return values['current:gemini'];},set current(value){values['current:gemini']=value;}};const sandbox={Date,clearInputs(){},loadInputs:async()=>[],geminiPageStep(){},geminiOriginalImage(){},
  api:async(route,body)=>{calls.push({route,body});return {ok:true,cancelled:false};},uploadAsset:async(...args)=>{calls.push({upload:args});},
  chrome:{windows,storage:{local:{get:async()=>values,set:async data=>Object.assign(values,plain(data))}},
   tabs:{get:async()=>({url:'https://gemini.google.com/app/0123456789abcdef'}),create:async()=>({id:4}),remove:async()=>{},...tabs},
   scripting:{executeScript:async options=>{const [op,job]=options.args;calls.push({op,job});return [{result:await result(op,job)}];}}}};
 vm.createContext(sandbox);vm.runInContext(source,sandbox);return {storage,calls,step:(job,options)=>vm.runInContext('geminiWorker',sandbox).step({job:job||task,...options})};
}
const current=extra=>({...task,tabId:4,threadId:'0123456789abcdef',baseline:['old'],openedAt:Date.now()-15000,...extra});
test('a resumed Gemini worker never repeats an uncertain send',async()=>{
 const w=worker(current({phase:'sending',sentAt:Date.now()-25000}),()=>({owns:false}));await w.step();
 assert.equal(w.calls.filter(c=>c.op==='send').length,0);assert.match(w.calls.find(c=>c.route==='/failure').body.message,/未重复发送/);assert.equal(w.storage.current,null);
});
test('Gemini persists send intent before clicking and does not repeat it after a script error',async()=>{
 let w;w=worker(current({phase:'filled'}),op=>{if(op==='inspect')return {};assert.equal(w.storage.current.phase,'sending');throw Error('lost DOM response');});
 await w.step();assert.equal(w.calls.filter(c=>c.op==='send').length,1);assert.equal(w.calls.find(c=>c.route==='/failure').body.beforeSubmission,false);
});
test('Gemini never sends a text-only fallback for a missing uploaded attachment',async()=>{
 const w=worker(current({phase:'attaching',images:[{index:0}],attachSent:true,attachAt:Date.now()-50000}),()=>({attachments:0,uploading:false}));
 await w.step({...task,images:[{index:0}]});assert.match(w.calls.find(c=>c.route==='/failure').body.message,/参考图片上传超时/);assert.equal(w.calls.some(c=>c.op==='send'),false);
});
test('Gemini return phase resumes uploaded images and tags the final receipt',async()=>{
 const w=worker(current({phase:'returning',uploaded:1,reply:{threadId:'0123456789abcdef',images:[{source:'a'},{source:'b'}],segments:[{type:'image',asset:0},{type:'image',asset:1}]}}),()=>({base64:'aGVsbG8=',mime:'image/jpeg'}));
 await w.step();const upload=w.calls.find(c=>c.upload).upload;assert.equal(upload[1],1);assert.equal(upload[4],'gemini');
 assert.equal(w.calls.find(c=>c.route==='/result').body.provider,'gemini');assert.equal(w.storage.current,null);assert.equal(w.calls.some(c=>c.op==='send'),false);
});
test('Gemini waits for complete and stable replies rather than returning a partial image',async()=>{
 const w=worker(current({phase:'waiting',sentAt:Date.now(),turnId:'new'}),()=>({owns:true,turnId:'new',threadId:'0123456789abcdef',busy:false,completed:true,loading:true,images:1,signature:'preview'}));
 await w.step();assert.equal(w.storage.current.phase,'waiting');assert.equal(w.calls.some(c=>c.route==='/result'),false);
});

test('parallel Gemini revisits a reply hidden by a peer task while respecting a manually selected tab',async()=>{
 for(const activeTab of [7,9]){
  let active=activeTab;
  const changes=[];
  const w=worker(current({phase:'waiting',sentAt:Date.now(),turnId:'new'}),()=>({
   owns:true,turnId:'new',threadId:'0123456789abcdef',busy:true,visibility:active===4?'visible':'hidden',
  }),{
   get:async id=>({url:'https://gemini.google.com/app/0123456789abcdef',windowId:1,active:active===id}),
   query:async()=>[{id:active}],
   update:async id=>{active=id;changes.push(id);},
  });
  await w.step(task,{parallel:true,taskTabs:new Set([4,7])});
  assert.deepEqual(changes,activeTab===7?[4]:[]);
  assert.equal(w.calls.filter(call=>call.op==='inspect').length,activeTab===7?2:1);
  assert.equal(w.storage.current.phase,'waiting');
 }
});

test('Gemini image generation may exceed the navigation timeout without failing',async()=>{
 const w=worker(current({phase:'waiting',sentAt:Date.now()-65000,turnId:'new'}),()=>({
  owns:true,turnId:'new',threadId:'0123456789abcdef',busy:true,completed:false,loading:true,images:0,
 }));
 await w.step();
 assert.equal(w.storage.current?.phase,'waiting');
 assert.equal(w.calls.some(c=>c.route==='/failure'),false);
 assert.equal(w.calls.some(c=>c.route==='/result'),false);
});

test('Gemini image generation still stops at its generation deadline',async()=>{
 const w=worker(current({phase:'waiting',sentAt:Date.now()-241000,turnId:'new'}),()=>({
  owns:true,turnId:'new',threadId:'0123456789abcdef',busy:true,completed:false,loading:true,images:0,
 }));
 await w.step();
 assert.match(w.calls.find(c=>c.route==='/failure').body.message,/等待 Gemini 网页回复超时/);
});

test('Gemini navigation retains its own timeout before any submission',async()=>{
 const w=worker(current({phase:'opening',openedAt:Date.now()-65000}),()=>assert.fail('loading tab must not run DOM scripts'),
  {get:async()=>({url:'https://gemini.google.com/app/0123456789abcdef',status:'loading'})});
 await w.step();
 const failure=w.calls.find(c=>c.route==='/failure').body;
 assert.match(failure.message,/页面加载超时/);
 assert.equal(failure.beforeSubmission,true);
 assert.equal(w.calls.some(c=>c.op==='send'),false);
});
test('Gemini reloads during a long answer get separate continuous navigation windows across worker restarts',async t=>{
 let now=Date.now(),status='complete';
 t.mock.method(Date,'now',()=>now);
 const tabs={get:async()=>({url:'https://gemini.google.com/app/0123456789abcdef',status})};
 const inspect=()=>({owns:true,turnId:'new',busy:true});
 let w=worker(current({phase:'waiting',sentAt:now-90000,turnId:'new'}),inspect,tabs);
 await w.step();status='loading';await w.step();
 const first=w.storage.current.navigationAt;assert.equal(first,now);
 w=worker(w.storage.current,inspect,tabs);
 now+=59000;await w.step();assert.equal(w.storage.current.navigationAt,first);
 status='complete';await w.step();assert.equal(w.storage.current.navigationAt,undefined);
 status='loading';now+=2000;await w.step();assert.equal(w.storage.current.navigationAt,now);
 now+=60000;await w.step();
 const failure=w.calls.find(c=>c.route==='/failure').body;
 assert.match(failure.message,/页面加载超时/);assert.equal(failure.beforeSubmission,false);
 assert.equal(w.calls.some(c=>c.op==='send'),false);
});

test('Gemini keeps its task visible through generation and restores the original tab after the result',async()=>{
 let active=9;const changes=[];
 const tabs={get:async id=>({url:'https://gemini.google.com/app/0123456789abcdef',active:active===id,windowId:1}),
  query:async()=>[{id:active}],update:async(id)=>{changes.push(id);active=id;}};
 const w=worker(current({phase:'attach-menu',images:[{index:0}]}),op=>op==='inspect'?{owns:true,turnId:'new',threadId:'0123456789abcdef',busy:true}:{opened:true},tabs);
 await w.step();assert.equal(active,4);assert.equal(w.storage.current.previousResourceTab,9);
 w.storage.current.phase='sending';w.storage.current.sentAt=Date.now();
 await w.step();assert.equal(active,4);assert.equal(w.storage.current.previousResourceTab,9);
 w.storage.current.phase='returning';w.storage.current.reply={images:[],segments:[{type:'text',text:'ok'}],threadId:'0123456789abcdef'};
 await w.step();assert.equal(active,9);assert.equal(w.storage.current,null);assert.deepEqual(changes,[4,9]);
});
test('Gemini leaves a tab selected by the user alone when restoring upload focus',async()=>{
 const changes=[];
 const w=worker(current({phase:'returning',previousResourceTab:9,reply:{images:[],segments:[{type:'text',text:'ok'}]}}),()=>({}),
  {get:async()=>({url:'https://gemini.google.com/app/0123456789abcdef',active:false,windowId:1}),update:async id=>changes.push(id)});
 await w.step();assert.deepEqual(changes,[]);assert.equal(w.storage.current,null);
});

test('Gemini opens and activates text tasks before rendering can stall in the background',async()=>{
 const changes=[];
 const w=worker(null,()=>({}),{get:async()=>({active:false,windowId:1}),query:async()=>[{id:9}],update:async id=>changes.push(id)});
 await w.step();assert.deepEqual(changes,[4]);assert.equal(w.storage.current.phase,'opening');assert.equal(w.storage.current.previousResourceTab,9);
 assert.equal(w.calls.find(c=>c.route==='/progress').body.timing.workerRevision,10);
});

for(const userMovesAway of [false,true])test('Gemini focuses a background browser window and respects later user focus: '+userMovesAway,async()=>{
 let focused=false;const updates=[];
 const windows={get:async()=>({id:1,focused}),getLastFocused:async()=>({id:1,focused:false}),update:async(id,state)=>{updates.push({id,...state});focused=state.focused;}};
 const w=worker(null,()=>({}),{get:async()=>({active:true,windowId:1})},windows);
 await w.step();assert.deepEqual(updates,[{id:1,focused:true}]);assert.equal(w.storage.current.resourceWindowFocus.previousFocusedWindow,null);
 w.storage.current.phase='returning';w.storage.current.reply={images:[],segments:[{type:'text',text:'done'}]};
 if(userMovesAway)focused=false;
 await w.step();assert.equal(w.storage.current,null);
 assert.equal(updates.length,userMovesAway?1:2);if(!userMovesAway)assert.equal(updates[1].focused,false);
});

test('Gemini explicitly focuses the browser window when activating a new inactive tab',async()=>{
 const updates=[];const w=worker(null,()=>({}),{
  get:async()=>({active:false,windowId:1}),query:async()=>[{id:9}],update:async()=>{}
 },{get:async()=>({focused:true}),update:async(id,state)=>updates.push({id,...state})});
 await w.step();assert.deepEqual(updates,[{id:1,focused:true}]);
});
test('Gemini retries hidden-page activation once and refuses to submit if it stays hidden',async()=>{
 let focus=0;const w=worker(current({phase:'opening'}),()=>({editor:true,visibility:'hidden',turns:[],draft:'',threadId:'0123456789abcdef'}),
  {get:async()=>({url:'https://gemini.google.com/app/0123456789abcdef',active:true,windowId:1})},
  {get:async()=>({focused:true}),update:async()=>{focus++;}});
 await w.step();assert.equal(focus,1);assert.equal(w.storage.current.visibilityFocusRetried,true);
 await w.step();assert.match(w.calls.find(c=>c.route==='/failure').body.message,/仍不可见/);assert.equal(w.calls.some(c=>c.op==='send'),false);
});

test('Gemini settings are confirmed before attachment and rechecked before the durable send',async()=>{
 const job={...task,webModel:'Hydrogen',reasoningEffort:'high'},selection={model:{id:'h',label:'4 Hydrogen'},reasoning:'high'};
 const w=worker(current({...job,phase:'settings',settingsChoice:{model:selection.model}}),op=>op==='settings'?{applied:true,selection}:op==='fill'?{filled:true}:{});
 await w.step(job);assert.equal(w.storage.current.phase,'filling');assert.equal(w.calls.some(c=>c.op==='send'),false);
 await w.step(job);assert.equal(w.storage.current.phase,'filled');
 await w.step(job);assert.equal(w.storage.current.phase,'sending');assert.equal(w.calls.filter(c=>c.op==='settings').length,2);assert.equal(w.calls.filter(c=>c.op==='send').length,1);
 await w.step(job);assert.equal(w.calls.filter(c=>c.op==='send').length,1);
});
test('Gemini never submits an unconfirmed setting or a setting changed before send',async()=>{
 for(const phase of ['settings','filled']){
  const job={...task,reasoningEffort:'high'},w=worker(current({...job,phase}),op=>op==='settings'?{applied:true,selection:{reasoning:'low'}}:{});
  await w.step(job);assert.equal(w.calls.some(c=>c.op==='send'),false);assert.match(w.calls.find(c=>c.route==='/failure').body.message,/未经确认/);
 }
});
test('Gemini settings retries are bounded and survive worker restart without a send',async()=>{
 const job={...task,reasoningEffort:'high'},w=worker(current({...job,phase:'settings',settingsAttempts:19}),()=>({next:'thinking',choice:{}}));
 await w.step(job);assert.equal(w.storage.current.settingsAttempts,20);await w.step(job);
 assert.match(w.calls.find(c=>c.route==='/failure').body.message,/切换超时/);assert.equal(w.calls.some(c=>c.op==='send'),false);
});
