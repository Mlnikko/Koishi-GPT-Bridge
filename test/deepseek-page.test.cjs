'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const {el,img,createDocument,matches}=require('./helpers/dom.cjs');
const fixture=require('./fixtures/deepseek/completed.json');
const source=fs.readFileSync(path.join(__dirname,'../browser-extension/providers/deepseek/page.js'),'utf8');
const decode=n=>typeof n==='string'?n:el(n.tag,n.attrs,(n.children||[]).map(decode));
function page(job={}) {
 const document=createDocument();for(const n of fixture.nodes)document.body.appendChild(decode(n));
 const augment=n=>{if(n.nodeType!==1)return;n.matches=s=>matches(n,s);n.getBoundingClientRect=()=>({width:400});n.click=()=>{n.clicked=true;};for(const c of n.children)augment(c);};augment(document.body);
 document.querySelector('textarea').value='';
 const sandbox={document,location:new URL(fixture.url),getComputedStyle:n=>({opacity:n.opacity||'0'})};vm.createContext(sandbox);vm.runInContext(source,sandbox);
 return {document,run:(op='read',extra={})=>sandbox.deepseekPageStep(op,{text:fixture.prompt,baseline:[],threadId:new URL(fixture.url).pathname.split('/').at(-1),...job,...extra}),augment};
}
test('real DeepSeek DOM returns only final text, table and code; excludes thinking and controls',async()=>{
 const p=page(),info=await p.run('inspect');assert.equal(info.completed,true);assert.equal(info.busy,false);assert.equal(info.responseId,'2');
 const r=await p.run();assert.equal(r.error,undefined);assert.equal(r.segments.length,2);
 assert.match(r.segments[0].text,/\| 校验码 \| DS1107-4826 \|/);
 assert.equal(r.segments[1].language,'javascript');assert.match(r.segments[1].text,/function getVerificationCode\(\)/);
 assert.doesNotMatch(JSON.stringify(r.segments),/我们需要|已思考|复制|下载|最终只输出/);
});
test('DeepSeek refuses old history, foreign prompt, wrong response or wrong thread',async()=>{
 for(const j of [{baseline:['-2','2']},{text:'foreign'},{responseId:'4'},{threadId:'another-thread'}])assert.ok((await page(j).run()).error);
});
test('DeepSeek tolerates a user optimistic key becoming durable while keeping response identity',async()=>{
 const p=page({turnId:'-2',responseId:'2'});p.document.querySelector('[data-virtual-list-item-key="-2"]').setAttribute('data-virtual-list-item-key','1');
 assert.equal((await p.run()).error,undefined);
});
test('DeepSeek keeps a pinned response when the virtual list removes its user row',async()=>{
 const p=page({turnId:'-2',responseId:'2'});p.document.body.childNodes.shift();
 assert.equal((await p.run()).error,undefined);
 assert.ok((await p.run('read',{responseId:undefined})).error);
});
test('DeepSeek refuses partial text while stop control is present and only stops an owned turn',async()=>{
 const p=page();const button=p.document.querySelector('[class~="ds-button--primary"]');button.querySelector('path').setAttribute('d','M2 4.88C2');
 assert.ok((await p.run()).error);await p.run('stop',{text:'another'});assert.equal(button.clicked,undefined);
 await p.run('stop');assert.equal(button.clicked,true);
});
test('DeepSeek busy error is scoped to the owned latest user turn, never model text',async()=>{
 const p=page();const user=p.document.querySelector('[data-virtual-list-item-key="-2"]');
 user.appendChild(el('span',{class:'_1ce76f5'},['服务器繁忙，请稍后重试']));
 assert.equal((await p.run('inspect')).failure,'服务器繁忙，请稍后重试');
 assert.equal((await p.run('inspect',{text:'another'})).failure,'');
});
test('DeepSeek rejects a draft change or a missing image before clicking send',async()=>{
 const p=page({baseline:['-2','2']});p.document.querySelector('textarea').value='other draft';
 assert.match((await p.run('send')).error,/其他草稿/);
 p.document.querySelector('textarea').value=fixture.prompt;
 assert.match((await p.run('send',{images:[{index:0}]})).error,/参考图片尚未就绪/);
});
test('DeepSeek rechecks the deadline in the same turn as the send click',async()=>{
 const p=page({baseline:['-2','2']});
 p.document.querySelector('textarea').value=fixture.prompt;
 const button=p.document.querySelector('[class~="ds-button--primary"]');
 button.setAttribute('class','ds-button ds-button--primary');
 assert.match((await p.run('send',{deadlineAt:Date.now()})).error,/已过期/);
 assert.equal(button.clicked,undefined);
 assert.equal((await p.run('send')).clicked,true);
});
test('DeepSeek requires completion controls even after final text first appears',async()=>{
 const p=page();p.document.querySelector('[aria-label="朗读"]').setAttribute('aria-label','pending');
 assert.equal((await p.run('inspect')).completed,false);assert.ok((await p.run()).error);
});
test('DeepSeek recognizes an image-only user turn without a text bubble',async()=>{
 const p=page({text:''}),bubble=p.document.querySelector('[class~="ds-collapsible-text"]');
 bubble.parentElement.childNodes=[];
 assert.equal((await p.run('inspect')).owns,true);assert.equal((await p.run()).error,undefined);
});
test('DeepSeek waits for the upload overlay even if the thumbnail and send button are ready',async()=>{
 const p=page(),composer=p.document.querySelector('textarea').parentElement.parentElement.parentElement;
 const overlay=el('div',{class:'fb3b3771'},[el('div',{class:'ds-loading'})]);overlay.opacity='1';
 composer.appendChild(el('div',{class:'d5fa3d1b',role:'button'},[img('blob:input'),overlay]));p.augment(p.document.body);
 p.document.querySelector('[class~="ds-button--primary"]').setAttribute('class','ds-button ds-button--primary');
 assert.equal((await p.run('inspect')).uploading,true);overlay.opacity='0';assert.equal((await p.run('inspect')).uploading,false);
});
