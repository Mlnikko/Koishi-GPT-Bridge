// Self-contained DeepSeek DOM settings operation injected into the DeepSeek tab.
function deepseekSettingsPageStep(op, job) {
 const all=(s,root=document)=>Array.from(root.querySelectorAll(s));
 const normal=s=>String(s||'').replace(/\s+/g,' ').trim();
 const text=e=>normal(e?.innerText||e?.textContent);
 const visible=e=>!!e&&e.getBoundingClientRect().width>0&&!e.closest('[aria-hidden="true"]');
 const disabled=e=>!e||e.disabled||e.getAttribute('aria-disabled')==='true';
 const step=job.settingsStep||'start', choice=job.settingsChoice||{};
 const next=(stage,selected=choice)=>({next:stage,choice:selected});
 try {
  if(job.provider!=='deepseek'||location.origin!=='https://chat.deepseek.com')throw Error('网页设置供应商不匹配；本次未提交');
  const thread=/^\/a\/chat\/s\/([a-f0-9-]{36})(?:\/|$)/.exec(location.pathname)?.[1]||'';
  if(job.threadId&&job.threadId!==thread)throw Error('网页设置会话与任务不一致；本次未提交');
  if(document.visibilityState==='hidden')throw Error('网页设置任务页不可见；本次未提交');
  if(op!=='settings')throw Error('未知网页设置操作');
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
 }catch(error){return {error:error.message,probe:{provider:job.provider,stage:step,webModel:job.webModel,reasoningEffort:job.reasoningEffort}};}
}
