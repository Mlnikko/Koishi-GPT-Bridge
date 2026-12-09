'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {el,createDocument,matches}=require('./helpers/dom.cjs');
const sources={
 gemini:fs.readFileSync(path.join(__dirname,'../browser-extension/providers/gemini/settings.js'),'utf8'),
 deepseek:fs.readFileSync(path.join(__dirname,'../browser-extension/providers/deepseek/settings.js'),'utf8'),
};
function runtime(document,provider){
 const augment=e=>{if(e.nodeType!==1)return;e.matches=s=>matches(e,s);e.getBoundingClientRect=()=>{let n=e;while(n){if(n.hidden)return {width:0};n=n.parentElement;}return {width:20};};for(const c of e.children)augment(c);};augment(document.body);
 const sandbox={document,location:{origin:provider==='gemini'?'https://gemini.google.com':'https://chat.deepseek.com',pathname:'/app'},inputs:new Map()};
 vm.createContext(sandbox);vm.runInContext(sources[provider],sandbox);
 const fn=provider==='gemini'?sandbox.geminiSettingsPageStep:sandbox.deepseekSettingsPageStep;
 return {run:job=>fn('settings',{provider,...job}),sandbox};
}
function gemini(){
 const document=createDocument();document.visibilityState='visible';
 const label=s=>el('span',{class:'label'},[s]);
 const trigger=el('button',{'data-test-id':'bard-mode-menu-button','aria-controls':'models'});
 const menu=el('gem-menu',{role:'menu',id:'models'}),sub=el('gem-menu',{role:'menu',id:'thinking'});
 menu.hidden=true;sub.hidden=true;
 const rows=[['fast','快速解答','3.5 Flash-Lite'],['hydrogen','日常帮助','4 Hydrogen'],['upsell_ultra','高难任务','4 Carbon']].map(([id,title,name],i)=>el('gem-menu-item',{'data-mode-id':id,role:'menuitemradio','aria-checked':String(i===0)},[label(title),el('div',{class:'sublabel'},[name])]));
 const efforts=['低','中','高'].map((s,i)=>el('gem-menu-item',{role:'menuitemradio','aria-checked':String(i===0)},[label(s)]));
 const entry=el('gem-menu-item',{role:'menuitem',value:'thinking_level','aria-controls':'thinking'},[label('思考等级')]);
 rows.forEach(row=>{row.click=()=>{rows.forEach(r=>r.setAttribute('aria-checked',String(r===row)));menu.hidden=true;sub.hidden=true;};menu.appendChild(row);});
 efforts.forEach(row=>{row.click=()=>{efforts.forEach(r=>r.setAttribute('aria-checked',String(r===row)));menu.hidden=true;sub.hidden=true;};sub.appendChild(row);});
 entry.click=()=>{sub.hidden=false;};trigger.click=()=>{menu.hidden=!menu.hidden;if(menu.hidden)sub.hidden=true;};
 menu.appendChild(entry);menu.appendChild(sub);document.body.appendChild(trigger);document.body.appendChild(menu);
 return {...runtime(document,'gemini'),menu,sub,rows,efforts,entry,document};
}
function apply(p,extra){
 const job={...extra};let result;
 for(let i=0;i<20;i++){
  result=p.run(job);if(result.error||result.applied)return {result,job};
  assert.ok(result.next);job.settingsStep=result.next;job.settingsChoice=result.choice;
 }
 assert.fail('settings did not settle');
}
test('Gemini selects a model and an independent thinking level, closes menus, and verifies again before send',()=>{
 const p=gemini(),{result,job}=apply(p,{webModel:'Hydrogen',reasoningEffort:'high'});
 assert.equal(result.error,undefined);assert.equal(result.selection.model.id,'hydrogen');assert.equal(result.selection.reasoning,'high');assert.equal(p.menu.hidden,true);
 const check=apply(p,{...job,settingsChecking:true,settingsStep:'verify-open'});assert.equal(check.result.applied,true);
 p.efforts[2].setAttribute('aria-checked','false');p.efforts[0].setAttribute('aria-checked','true');
 const drift=apply(p,{...job,settingsChecking:true,settingsStep:'verify-open'});assert.match(drift.result.error,/推理程度与任务不一致/);
});
test('Gemini matches full model names and mode labels without selecting another model for reasoning-only requests',()=>{
 for(const webModel of ['4 Hydrogen','日常帮助','hydrogen'])assert.equal(apply(gemini(),{webModel}).result.selection.model.id,'hydrogen');
 const p=gemini(),r=apply(p,{reasoningEffort:'medium'}).result;assert.equal(r.selection.model.id,'fast');assert.equal(r.selection.reasoning,'medium');
});
test('Gemini fails closed for missing, locked, disabled or ambiguous models and unsupported thinking menus',()=>{
 assert.match(apply(gemini(),{webModel:'missing'}).result.error,/可选：.*Flash-Lite/);
 assert.match(apply(gemini(),{webModel:'Carbon'}).result.error,/账号无法使用/);
 const p=gemini();p.rows[1].setAttribute('aria-disabled','true');assert.match(apply(p,{webModel:'Hydrogen'}).result.error,/账号无法使用/);
 const q=gemini();q.rows[1].querySelector('[class="sublabel"]').childNodes[0].nodeValue='3.5 Flash-Lite';assert.match(apply(q,{webModel:'Flash-Lite'}).result.error,/名称不唯一/);
 const r=gemini();r.entry.hidden=true;assert.match(apply(r,{reasoningEffort:'high'}).result.error,/不支持/);
});
test('Gemini refuses model drift during final verification and never silently reapplies it',()=>{
 const p=gemini(),{job}=apply(p,{webModel:'Hydrogen'});
 p.rows[1].setAttribute('aria-checked','false');p.rows[0].setAttribute('aria-checked','true');
 assert.match(apply(p,{...job,settingsChecking:true,settingsStep:'verify-open'}).result.error,/网页模型与任务不一致/);
 assert.equal(p.rows[0].getAttribute('aria-checked'),'true');
});
function deepseek(){
 const document=createDocument();document.visibilityState='visible';
 const control=el('div',{'aria-pressed':'true'},[el('span',{},['深度思考'])]),search=el('div',{'aria-pressed':'true'},['智能搜索']);let clicks=0;
 control.click=()=>{clicks++;control.setAttribute('aria-pressed',String(control.getAttribute('aria-pressed')!=='true'));};
 document.body.appendChild(el('div',{class:'_77cefa5'},[el('textarea'),control,search]));
 return {...runtime(document,'deepseek'),control,search,document,clicks:()=>clicks};
}
test('DeepSeek turns thinking off/on with readback, and leaves search untouched',()=>{
 const p=deepseek();assert.equal(apply(p,{reasoningEffort:'off'}).result.applied,true);assert.equal(p.clicks(),1);
 assert.equal(apply(p,{reasoningEffort:'off'}).result.applied,true);assert.equal(p.clicks(),1);
 assert.equal(apply(p,{reasoningEffort:'on'}).result.applied,true);assert.equal(p.clicks(),2);assert.equal(p.search.getAttribute('aria-pressed'),'true');
 p.control.setAttribute('aria-pressed','false');assert.match(apply(p,{reasoningEffort:'on',settingsChecking:true,settingsStep:'verify'}).result.error,/与任务不一致/);assert.equal(p.clicks(),2);
});
test('DeepSeek rejects unobservable/disabled switches, arbitrary models and ChatGPT levels',()=>{
 for(const attrs of [{'aria-disabled':'true'},{'aria-pressed':'unknown'}]){
  const p=deepseek();Object.entries(attrs).forEach(([k,v])=>p.control.setAttribute(k,v));assert.ok(apply(p,{reasoningEffort:'on'}).result.error);
 }
 assert.ok(apply(deepseek(),{webModel:'api-model',reasoningEffort:'on'}).result.error);
 assert.ok(apply(deepseek(),{reasoningEffort:'high'}).result.error);
});
test('settings reject hidden pages, foreign origins and changed thread bindings',()=>{
 const p=gemini();p.document.visibilityState='hidden';assert.match(p.run({webModel:'Hydrogen'}).error,/不可见/);
 p.document.visibilityState='visible';p.sandbox.location.origin='https://example.com';assert.match(p.run({webModel:'Hydrogen'}).error,/供应商不匹配/);
 p.sandbox.location.origin='https://gemini.google.com';assert.match(p.run({threadId:'0123456789abcdef',webModel:'Hydrogen'}).error,/会话与任务不一致/);
});
