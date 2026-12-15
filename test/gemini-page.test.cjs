'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {el,img,createDocument,matches}=require('./helpers/dom.cjs');
const source=fs.readFileSync(path.join(__dirname,'../browser-extension/providers/gemini/page.js'),'utf8');
const THREAD='28977ad0b71f52a0',TURN='d44b5597988bf3fa';
const prompt='这是网页接入测试。请记住校验码 G1106-5831，并回复一小段中文、一个包含两行数据的 Markdown 表格，以及一个 JavaScript 代码块，最后单独写出校验码。';
const decode=n=>n.text!==undefined?n.text:el(n.tag,n.attrs,(n.children||[]).map(decode));
function page(nodes,job={},extraNodes=[]){
 const document=createDocument();document.body.appendChild(el('div',{class:'conversation-container',id:TURN},nodes));for(const node of extraNodes)document.body.appendChild(node);
 const augment=node=>{if(node.nodeType!==1)return;node.matches=s=>matches(node,s);node.getBoundingClientRect=()=>({width:400,height:100});for(const c of node.children)augment(c);};augment(document.body);
 const sandbox={document,location:{origin:'https://gemini.google.com',pathname:'/app/'+THREAD}};
 vm.createContext(sandbox);vm.runInContext(source,sandbox);
 return {document,run:(op='read',extra={})=>sandbox.geminiPageStep(op,{text:prompt,threadId:THREAD,turnId:TURN,baseline:[],...job,...extra})};
}
const user=()=>el('user-query',{},[el('div',{class:'query-text'},[el('p',{class:'query-text-line'},[prompt])])]);
const response=children=>el('model-response',{},[el('message-content',{},children),el('button',{'aria-label':'答得好'})]);
const original=()=>require('./fixtures/gemini-text.json').map(decode);
test('Gemini real text DOM preserves table, code and following paragraphs without controls',async()=>{
 const result=await page(original()).run();assert.equal(result.error,undefined);
 assert.match(result.segments[0].text,/\| 项目 \| 状态 \| 延迟/);
 const code=result.segments.find(s=>s.type==='code');assert.equal(code.language,'JavaScript');assert.match(code.text,/verifyConnection/);
 assert.equal(result.segments.at(-1).text,'G1106-5831');assert.doesNotMatch(JSON.stringify(result.segments),/答得好|复制代码|更多选项|Gemini 说/);
});

test('Gemini keeps paragraph-wrapped list items on the same line as their markers',async()=>{
 const result=await page([user(),response([
  el('ul',{},[
   el('li',{},[el('p',{},[el('strong',{},['左侧']),'：红色正方形'])]),
   el('li',{},[el('p',{},[el('strong',{},['右侧']),'：蓝色圆形'])]),
  ]),
  el('ol',{},[el('li',{},[el('p',{},['检查原图'])]),el('li',{},[el('p',{},['检查回传'])])]),
 ])]).run();
 const reply=result.segments.map(s=>s.text).join('\n');
 assert.match(reply,/- \*\*左侧\*\*：红色正方形/);
 assert.match(reply,/- \*\*右侧\*\*：蓝色圆形/);
 assert.match(reply,/1\. 检查原图/);
 assert.match(reply,/2\. 检查回传/);
 assert.doesNotMatch(reply,/(?:^|\n)(?:- |\d+\. )\n/);
});
test('Gemini rejects history, prompt mismatches, changed turn IDs and thread mismatches',async()=>{
 for(const job of [{baseline:[TURN]},{text:'different'},{turnId:'new-turn'},{threadId:'0000000000000000'}]){
  const result=await page(original(),job).run();assert.ok(result.error);assert.equal(result.segments,undefined);
 }
});
test('Gemini reads all generated images in message order and excludes uploaded inputs and avatar',async()=>{
 const make=src=>el('generated-image',{},[el('single-image',{},[img(src)])]);
 const result=await page([user(),response([el('p',{},['before']),make('blob:one'),el('p',{},['between']),make('blob:two'),el('p',{},['after'])]),img('avatar')]).run();
 assert.equal(result.error,undefined);assert.deepEqual(result.segments.map(s=>s.type).join(','),'text,image,text,image,text');
 assert.equal(result.images.length,2);assert.equal(result.images[1].source,'blob:two');
});
test('Gemini does not return a partial image while generated media is loading',async()=>{
 const result=await page([user(),response([el('generated-image',{},[el('single-image',{},[img('blob:loading',{complete:false})])])])]).run();
 assert.match(result.error,/未生成完成/);
});
test('Gemini rechecks the deadline in the same turn as the send click',async()=>{
 const button=el('button',{'aria-label':'发送'});
 const editor=el('div',{contenteditable:'true',role:'textbox'},[prompt]);
 const state=page(original(),{baseline:[TURN]},[el('rich-textarea',{},[editor]),button]);
 let clicks=0;button.click=()=>clicks++;
 assert.match((await state.run('send',{deadlineAt:Date.now()})).error,/已过期/);
 assert.equal(clicks,0);
 assert.equal((await state.run('send')).clicked,true);
 assert.equal(clicks,1);
});
test('Gemini stop never clicks the stop control for an unowned turn',async()=>{
 const state=page(original(),{baseline:[TURN]});const button=el('button',{'aria-label':'停止回答'});button.getBoundingClientRect=()=>({width:20});button.click=()=>assert.fail('unowned stop');state.document.body.appendChild(button);
 await state.run('stop');
});

for(const method of ['click','dispatchEvent','sandbox-blob','sandbox-bytes','sandbox-transfer','sandbox-url','sandbox-extensionless'])test('original image download restores its hook and returns the full blob via '+method,async()=>{
 const preview=img('blob:https://gemini.google.com/preview');const button=el('button');
 const container=el('single-image',{},[preview,el('download-generated-image-button',{},[button])]);
 const document=createDocument();document.body.appendChild(el('div',{class:'conversation-container',id:TURN},[el('model-response',{},[el('message-content',{},[el('generated-image',{},[container])])])]));
 class Anchor {click(){throw Error('must capture');}dispatchEvent(){throw Error('must capture event');}}
 let forwarded=0;class Port {postMessage(){forwarded++;}}
 class ForeignPort {postMessage(){forwarded++;}}
 const foreign=new ForeignPort(),frame=el('iframe',{sandbox:'allow-scripts allow-downloads'});frame.contentWindow={};document.body.appendChild(frame);
 let messageListener;const window={addEventListener:(type,fn)=>{messageListener=fn;},removeEventListener:(type,fn)=>{assert.equal(fn,messageListener);messageListener=null;}};
 const savedPort=Port.prototype.postMessage;const saved=Anchor.prototype.click;document.addEventListener=()=>{};document.removeEventListener=()=>{};
 button.click=()=>{
  if(method.startsWith('sandbox-')){new Port().postMessage({values:[new Blob([Buffer.alloc(512,9)],{type:'image/jpeg'}),'unrelated.jpeg']});const bytes=Buffer.alloc(2048,42);const port=method==='sandbox-transfer'?foreign:new Port();if(method==='sandbox-transfer')messageListener({origin:'null',source:frame.contentWindow,ports:[foreign]});port.postMessage({values:[method==='sandbox-blob'?new Blob([bytes],{type:'image/jpeg'}):method==='sandbox-url'?'blob:https://gemini.google.com/original':bytes,'image/jpeg',method==='sandbox-extensionless'?'Gemini_Generated_Image_test':'Gemini_Generated_Image_test.jpeg']});return;}
  const a=new Anchor();a.href='blob:https://gemini.google.com/original';a.download='Gemini_Generated_Image_test.jpeg';a[method]({type:'click'});};
 const sandbox={document,window,location:{origin:'https://gemini.google.com',pathname:'/app/'+THREAD},HTMLAnchorElement:Anchor,MessagePort:Port,Blob,ArrayBuffer,Object,setTimeout,clearTimeout,
  fetch:async url=>{assert.match(url,/original$/);return {blob:async()=>new Blob([Buffer.alloc(2048,42)],{type:'image/jpeg'})};},
  btoa:value=>Buffer.from(value,'binary').toString('base64')};
 vm.createContext(sandbox);vm.runInContext(source,sandbox);
 const result=await sandbox.geminiOriginalImage({threadId:THREAD,turnId:TURN,source:preview.currentSrc});
 assert.equal(result.error,undefined);assert.equal(Buffer.from(result.base64,'base64').length,2048);assert.equal(Anchor.prototype.click,saved);assert.equal(Port.prototype.postMessage,savedPort);assert.equal(forwarded,method.startsWith('sandbox-')?2:0);assert.equal(messageListener,null);assert.equal(Object.hasOwn(foreign,'postMessage'),false);
});


test('Gemini confirms empty-alt attachment previews and ignores sidebar loading',async()=>{
 const preview=img('blob:uploaded',{alt:''});preview.setAttribute('class','gem-attachment-style-img');
 const composer=el('div',{class:'text-input-field'},[
  el('uploader-file-preview',{},[preview]),el('rich-textarea',{},[el('div',{role:'textbox',contenteditable:'true'})])]);
 const sidebar=el('nav',{},[el('mat-progress-spinner',{role:'progressbar','aria-label':'正在加载 Gem 和近期对话'})]);
 const p=page(original(),{},[composer,sidebar]);const info=await p.run('inspect');
 assert.equal(info.attachments,1);assert.equal(info.uploading,false);assert.equal(info.editor,true);
});
test('Gemini never confirms a pending or non-image attachment as a loaded image',async()=>{
 const composer=el('div',{class:'text-input-field'},[
  el('uploader-file-preview',{},[]),el('rich-textarea',{},[el('div',{role:'textbox',contenteditable:'true'})])]);
 const info=await page(original(),{},[composer]).run('inspect');
 assert.equal(info.attachments,1);assert.equal(info.uploading,true);
});

for(const failure of ['timeout','click-error','fetch-error'])test('Gemini download restores browser hooks after '+failure,async()=>{
 const preview=img('blob:https://gemini.google.com/preview'),button=el('button');
 const container=el('single-image',{},[preview,el('download-generated-image-button',{},[button])]);
 const document=createDocument();document.body.appendChild(el('div',{class:'conversation-container',id:TURN},[el('model-response',{},[el('message-content',{},[el('generated-image',{},[container])])])]));
 class Anchor {click(){}dispatchEvent(){}}
 let forwarded=0;class Port {postMessage(){forwarded++;}}
 const descriptors={click:Object.getOwnPropertyDescriptor(Anchor.prototype,'click'),dispatchEvent:Object.getOwnPropertyDescriptor(Anchor.prototype,'dispatchEvent'),postMessage:Object.getOwnPropertyDescriptor(Port.prototype,'postMessage')};
 const listeners=new Set();document.addEventListener=(type,fn)=>listeners.add(fn);document.removeEventListener=(type,fn)=>listeners.delete(fn);
 button.click=()=>{
  if(failure==='click-error')throw Error('click failed');
  if(failure==='fetch-error'){const anchor=new Anchor();anchor.href='blob:https://gemini.google.com/original';anchor.download='Gemini_Generated_Image_test.jpeg';anchor.click();return;}
  const image=new Blob(['other'],{type:'image/jpeg'});
  new Port().postMessage({values:[image,'unrelated.jpeg']});
  new Port().postMessage({values:[image,image,'Gemini_Generated_Image_ambiguous.jpeg']});
 };
 const sandbox={document,location:{origin:'https://gemini.google.com',pathname:'/app/'+THREAD},HTMLAnchorElement:Anchor,MessagePort:Port,Blob,ArrayBuffer,Object,
  setTimeout:cb=>{if(failure==='timeout')queueMicrotask(cb);return 1;},clearTimeout:()=>{},fetch:async()=>{throw Error('download failed');}};
 vm.createContext(sandbox);vm.runInContext(source,sandbox);
 const result=await sandbox.geminiOriginalImage({threadId:THREAD,turnId:TURN,source:preview.currentSrc});
 assert.match(result.error,failure==='timeout'?/下载超时/:failure==='click-error'?/click failed/:/download failed/);
 assert.equal(result.base64,undefined);assert.equal(listeners.size,0);
 assert.deepEqual(Object.getOwnPropertyDescriptor(Anchor.prototype,'click'),descriptors.click);
 assert.deepEqual(Object.getOwnPropertyDescriptor(Anchor.prototype,'dispatchEvent'),descriptors.dispatchEvent);
 assert.deepEqual(Object.getOwnPropertyDescriptor(Port.prototype,'postMessage'),descriptors.postMessage);
 assert.equal(forwarded,failure==='timeout'?2:0);
});
