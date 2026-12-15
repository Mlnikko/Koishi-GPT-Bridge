'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {Conversations}=require('../../src/core/conversations.cjs');
const {providerOf,providerContextOf}=require('../../src/core/providers.cjs');
const {createWebProvider}=require('../../src/adapters/providers/web.cjs');
function setup(t,options){const root=fs.mkdtempSync(path.join(os.tmpdir(),'gemini-context-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));return new Conversations(path.join(root,'chats.json'),options);}
test('provider model and reasoning settings persist independently, inherit without history, and default clears only the selected setting',t=>{
 const chats=setup(t),chat=chats.create('u','r');chats.setReasoning(chat.id,'u','r','pro');
 chats.setProvider(chat,'gemini');chats.setWebModel(chat.id,'u','r','4 Hydrogen');chats.setReasoning(chat.id,'u','r','low');
 chats.setProvider(chat,'deepseek');chats.setWebModel(chat.id,'u','r','deepseek-reasoner');assert.equal(providerContextOf(chat).reasoningEffort,'on');
 assert.throws(()=>chats.setWebModel(chat.id,'u','r','arbitrary-api-model'),/没有独立模型/);
 chats.setWebModel(chat.id,'u','r','chat');assert.equal(providerContextOf(chat).reasoningEffort,'off');
 chats.setProvider(chat,'gemini');assert.equal(providerContextOf(chat).webModel,'4 Hydrogen');assert.equal(providerContextOf(chat).reasoningEffort,'low');
 chats.bindProvider(chat,'gemini','0123456789abcdef');
 const reloaded=new Conversations(chats.file),saved=reloaded.current('u','r'),fresh=reloaded.create('u','r','new',{from:saved});
 assert.equal(providerContextOf(fresh).webModel,'4 Hydrogen');assert.equal(providerContextOf(fresh).reasoningEffort,'low');assert.equal(providerContextOf(fresh).threadId,undefined);
 reloaded.setReasoning(fresh.id,'u','r','default');assert.equal(providerContextOf(fresh).reasoningEffort,undefined);assert.equal(providerContextOf(fresh).webModel,'4 Hydrogen');
 reloaded.setWebModel(fresh.id,'u','r','default');assert.equal(providerContextOf(fresh).webModel,undefined);
 reloaded.setProvider(fresh,'chatgpt');assert.equal(providerContextOf(fresh).reasoningEffort,'pro');
 reloaded.setProvider(fresh,'deepseek');assert.equal(providerContextOf(fresh).reasoningEffort,'off');
});
test('switching web providers preserves independent history and new topics inherit settings only',t=>{
 const chats=setup(t),chat=chats.create('u','r');chats.bindProvider(chat,'chatgpt','11111111-2222-3333-4444-555555555555');chats.setReasoning(chat.id,'u','r','high');
 chats.setProvider(chat,'gemini');assert.equal(providerOf(chat),'gemini');assert.equal(providerContextOf(chat).reasoningEffort,undefined);
 chats.bindProvider(chat,'gemini','0123456789abcdef');chats.setProvider(chat,'chatgpt');assert.equal(providerContextOf(chat).reasoningEffort,'high');
 chats.setProvider(chat,'gemini');assert.equal(providerContextOf(chat).threadId,'0123456789abcdef');
 const fresh=chats.create('u','r','new',{from:chat});assert.equal(providerOf(fresh),'gemini');assert.equal(providerContextOf(fresh).threadId,undefined);assert.equal(fresh.contexts.chat.webThreadId,undefined);
 assert.throws(()=>chats.setSkill(chat.id,'u','r','summarize-text'), /ChatGPT/);
 assert.equal(providerOf(chat),'gemini');assert.equal(providerContextOf(chat).threadId,'0123456789abcdef');
});
test('default Gemini applies only to newly created conversations',t=>{
 const chats=setup(t,{defaultWebProvider:'gemini'}),chat=chats.create('u','r');assert.equal(providerOf(chat),'gemini');
 chats.setProvider(chat,'chatgpt');const reloaded=new Conversations(chats.file,{defaultWebProvider:'gemini'});assert.equal(providerOf(reloaded.current('u','r')),'chatgpt');
 assert.equal(providerOf(reloaded.create('other','r')),'gemini');
 assert.throws(()=>chats.bindProvider(chat,'gemini','11111111-2222-3333-4444-555555555555'),/无效/);
});
test('Gemini recovers a missing thread once only when the failed attempt was confirmed unsubmitted',async t=>{
 const chats=setup(t),chat=chats.create('u','r');chats.setProvider(chat,'gemini');chats.bindProvider(chat,'gemini','0123456789abcdef');let calls=[];
 const provider=createWebProvider('gemini',{chats,web:{run:async(job,options)=>{calls.push(options);if(calls.length===1)throw Object.assign(Error('missing'),{code:'thread_gone',beforeSubmission:true});options.onThread('fedcba9876543210');return [{type:'text',text:'ok'}];}}});
 await provider.run({id:'j'},{chat,remaining:()=>10000,onThread(){},onProgress(){}});assert.equal(calls.length,2);assert.equal(calls[0].threadId,'0123456789abcdef');assert.equal(calls[1].threadId,undefined);assert.equal(calls[1].requestId,'j-recovery');assert.equal(providerContextOf(chat).threadId,'fedcba9876543210');
});
