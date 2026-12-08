// Self-contained DOM operation, injected just like ChatGPT's reasoning step.
function webSettingsPageStep(op, job) {
 const all=(s,root=document)=>Array.from(root.querySelectorAll(s));
 const normal=s=>String(s||'').replace(/\s+/g,' ').trim();
 const text=e=>normal(e?.innerText||e?.textContent);
 const visible=e=>!!e&&e.getBoundingClientRect().width>0&&!e.closest('[aria-hidden="true"]');
 const disabled=e=>!e||e.disabled||e.getAttribute('aria-disabled')==='true';
 const step=job.settingsStep||'start', choice=job.settingsChoice||{};
 const next=(stage,selected=choice)=>({next:stage,choice:selected});
 try {
  const site=job.provider, gemini=site==='gemini';
  if(!['gemini','deepseek'].includes(site)||location.origin!==(gemini?'https://gemini.google.com':'https://chat.deepseek.com'))throw Error('网页设置供应商不匹配；本次未提交');
  const thread=(gemini?/^\/app\/([a-f0-9]{16})(?:\/|$)/:/^\/a\/chat\/s\/([a-f0-9-]{36})(?:\/|$)/).exec(location.pathname)?.[1]||'';
  if(job.threadId&&job.threadId!==thread)throw Error('网页设置会话与任务不一致；本次未提交');
  if(document.visibilityState==='hidden')throw Error('网页设置任务页不可见；本次未提交');
  if(op!=='settings')throw Error('未知网页设置操作');
  if(!gemini){
   if(job.webModel)throw Error('DeepSeek 网页没有独立模型选择器；请使用深度思考开关');
   if(!['on','off'].includes(job.reasoningEffort))throw Error('DeepSeek 推理程度参数无效；本次未提交');
   const editors=all('textarea').filter(visible);
   if(editors.length!==1)throw Error('DeepSeek 输入框未就绪，无法切换推理程度');
   const composer=editors[0].closest('[class~="_77cefa5"],form,[role="region"]')||editors[0].parentElement?.parentElement?.parentElement;
   if(!composer)throw Error('DeepSeek 输入区域未就绪');
   const controls=all('[aria-pressed]',composer).filter(e=>visible(e)&&/^(深度思考(?:\s*\([^)]*\))?|DeepThink(?:\s*\([^)]*\))?)$/i.test(text(e)));
   if(controls.length!==1||disabled(controls[0]))throw Error('无法定位可用的 DeepSeek 深度思考开关；本次未提交');
   const control=controls[0], pressed=control.getAttribute('aria-pressed');
   if(!['true','false'].includes(pressed))throw Error('无法确认 DeepSeek 推理程度；本次未提交');
   if((pressed==='true')!==(job.reasoningEffort==='on')){
    if(job.settingsChecking||step==='verify')throw Error('DeepSeek 推理程度与任务不一致；本次未提交');
    control.click();return next('verify');
   }
   if(step!=='verify')return next('verify');
   return {applied:true,selection:{reasoning:job.reasoningEffort}};
  }
  if(job.reasoningEffort&&!['low','medium','high'].includes(job.reasoningEffort))throw Error('Gemini 推理程度参数无效；本次未提交');
  const triggers=all('[data-test-id="bard-mode-menu-button"]').filter(visible);
  if(triggers.length!==1||disabled(triggers[0]))throw Error('无法定位可用的 Gemini 模型选择器；本次未提交');
  const trigger=triggers[0];
  const menu=all('[role="menu"]').find(e=>visible(e)&&(e.getAttribute('id')===trigger.getAttribute('aria-controls')||e.getAttribute('data-test-id')==='gem-mode-menu'));
  const open=stage=>{if(!menu){trigger.click();return next(stage);}return null;};
  const modelRows=()=>all('[role="menuitemradio"]',menu).filter(e=>visible(e)&&(e.getAttribute('data-mode-id')||e.getAttribute('data-test-id')?.startsWith('bard-mode-option-')));
  const modelInfo=e=>({id:e.getAttribute('data-mode-id')||e.getAttribute('data-test-id'),label:text(e.querySelector('[class~="sublabel"]'))||text(e.querySelector('[class~="label"]'))||text(e)});
  const matches=e=>{
   const info=modelInfo(e), target=normal(job.webModel).toLowerCase();
   return [info.id,info.label,info.label.replace(/^\d+(?:\.\d+)*\s+/,''),text(e.querySelector('[class~="label"]'))].some(s=>s&&s.toLowerCase()===target);
  };
  const selectedModel=()=>{
   const selected=modelRows().filter(e=>e.getAttribute('aria-checked')==='true');
   if(selected.length!==1)throw Error('无法确认 Gemini 当前模型；本次未提交');
   const model=modelInfo(selected[0]);
   if(job.webModel&&(!matches(selected[0])||choice.model&&model.id!==choice.model.id))throw Error('Gemini 网页模型与任务不一致；本次未提交');
   return model;
  };
  const thinkingEntry=()=>all('[role="menuitem"]',menu).find(e=>visible(e)&&(e.getAttribute('value')==='thinking_level'||/^(思考等级|Thinking level)$/i.test(text(e))));
  const thinkingMenu=()=>{const entry=thinkingEntry();return entry&&all('[role="menu"]').find(e=>visible(e)&&e.getAttribute('id')===entry.getAttribute('aria-controls'));};
  const openThinking=stage=>{
   const entry=thinkingEntry();if(!entry||disabled(entry))throw Error('当前 Gemini 模型不支持可识别的思考等级；本次未提交');
   if(!thinkingMenu()){entry.click();return next(stage);}return null;
  };
  const effort=e=>({ '低':'low', low:'low', '中':'medium', medium:'medium', '高':'high', high:'high' })[(text(e.querySelector('[class~="label"]'))||text(e)).toLowerCase()];
  const finish=selected=>{trigger.click();return {applied:true,selection:selected};};
  if(step==='start'||step==='model'){
   const pending=open('model');if(pending)return pending;
   if(job.settingsChecking)return next('verify-open');
   if(job.webModel){
    const rows=modelRows(), found=rows.filter(matches);
    if(found.length!==1)throw Error('Gemini 网页模型不存在或名称不唯一；可选：'+rows.map(e=>modelInfo(e).label).join('、')+'；本次未提交');
    const row=found[0], model=modelInfo(row);
    if(disabled(row)||/^upsell[_-]/i.test(model.id)||row.querySelector('[fonticon="lock"],[data-mat-icon-name="lock"]'))throw Error('当前账号无法使用 Gemini 模型 '+model.label+'；本次未提交');
    if(row.getAttribute('aria-checked')!=='true')row.click();
    return next('thinking-open',{model});
   }
   return next('thinking-open');
  }
  if(step==='thinking-open'||step==='thinking'){
   if(!job.reasoningEffort)return next('verify-open');
   const pending=open('thinking-open');if(pending)return pending;
   const opening=openThinking('thinking');if(opening)return opening;
   const rows=all('[role="menuitemradio"]',thinkingMenu()).filter(visible), found=rows.filter(e=>effort(e)===job.reasoningEffort);
   if(found.length!==1||disabled(found[0]))throw Error('当前 Gemini 模型不支持推理程度 '+job.reasoningEffort+'；本次未提交');
   if(found[0].getAttribute('aria-checked')!=='true')found[0].click();
   return next('verify-open');
  }
  if(step==='verify-open'||step==='verify-thinking'){
   const pending=open('verify-open');if(pending)return pending;
   const model=selectedModel();
   if(!job.reasoningEffort)return finish({model});
   const opening=openThinking('verify-thinking');if(opening)return opening;
   const rows=all('[role="menuitemradio"]',thinkingMenu()).filter(visible), checked=rows.filter(e=>e.getAttribute('aria-checked')==='true');
   if(checked.length!==1||effort(checked[0])!==job.reasoningEffort)throw Error('Gemini 推理程度与任务不一致；本次未提交');
   return finish({model,reasoning:job.reasoningEffort});
  }
  throw Error('无法识别网页设置恢复状态；本次未提交');
 }catch(error){return {error:error.message,probe:{provider:job.provider,stage:step,webModel:job.webModel,reasoningEffort:job.reasoningEffort}};}
}

// Both sites share ChatGPT's durable prepare / verify / submit policy.
function createTaskSettings(label,page,store){
 const requested=current=>!!(current.webModel||current.reasoningEffort);
 async function apply(current,verifyOnly=false){
  if(!requested(current))return true;
  if(verifyOnly&&!current.settingsChecking){
   current.settingsChecking=true;current.settingsStep=current.provider==='gemini'?'verify-open':'verify';current.settingsAttempts=0;
  }
  current.settingsAttempts=(current.settingsAttempts||0)+1;
  if(current.settingsAttempts>20)throw Error(label+' 网页模型或推理程度切换超时；本次未提交');
  await store(current,verifyOnly?'正在确认 '+label+' 网页模型与推理程度':'正在切换 '+label+' 网页模型与推理程度');
  const result=await page(current,'settings');
  if(result.pageLoading)return false;
  if(result.next){current.settingsStep=result.next;current.settingsChoice=result.choice;await store(current,'正在读回 '+label+' 网页选项');return false;}
  if(!result.applied||!result.selection||current.reasoningEffort&&result.selection.reasoning!==current.reasoningEffort
   ||current.webModel&&(!result.selection.model?.id||current.settingsChoice?.model?.id!==result.selection.model.id))
   throw Error(label+' 网页模型或推理程度未经确认；本次未提交');
  current.settingsSelection=result.selection;delete current.settingsStep;
  await store(current,label+' 网页选项已确认');return true;
 }
 return {requested,apply};
}
