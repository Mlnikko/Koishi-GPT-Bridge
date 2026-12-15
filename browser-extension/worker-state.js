// Shared durable state and temporary focus. Site workflows own DOM operations.
function workerStateKeys(provider){
 return provider==='chatgpt'?['current','status']:[`current:${provider}`,`status:${provider}`];
}
function createWorkerState(provider){
 const [currentKey,statusKey]=workerStateKeys(provider);
 return {
  async read(){
   const saved=await chrome.storage.local.get([currentKey,statusKey]);
   return {current:saved[currentKey],status:saved[statusKey]};
  },
  async store(current,status){
   if(!current)clearInputs(provider);
   await chrome.storage.local.set({[currentKey]:current,[statusKey]:status});
  },
 };
}

// Recheck the specific provider and attempt after all page preparation. A
// stale poll, a cancelled request or an unavailable bridge cannot grant a send.
async function beginSubmission(current,task,provider,label,store){
 const deadlineAt=current.deadlineAt??task.deadlineAt;
 const expired=()=>Number.isFinite(deadlineAt)&&Date.now()>=deadlineAt;
 if(task.cancelled||expired()||task.deadlineAt!==undefined&&task.deadlineAt!==deadlineAt)return false;
 let check;
 try{check=await api('/progress',{id:task.id,provider,phase:'before-send'});}
 catch(err){if(err.status===409)return false;throw err;}
 // Older bridges return only ok + cancelled. Defer cleanup of stale tasks
 // to the next poll, which can distinguish cancellation from replacement.
 if(check?.ok!==true||check.cancelled!==false||expired()
  ||check.deadlineAt!==undefined&&check.deadlineAt!==deadlineAt)return false;
 // Persist before the only send click. Even if local storage has fallen
 // behind the bridge, recover a submitted job through inspection only.
 current.phase='sending';current.sentAt=Date.now();current.deadlineAt=deadlineAt;
 await store(current,check.submitted?'正在确认已提交的 '+label+' 任务':'正在提交 '+label);
 return !check.submitted&&!expired();
}

// Gemini and DeepSeek allow four minutes for an incomplete answer. A reload
// during generation also has its own, shorter, continuous navigation timeout.
function checkReplyWait(current,now,label){
 if(now-current.sentAt>240000)throw Error('等待 '+label+' 网页回复超时，未读取到完整内容');
}

async function waitingForPage(current,loading,now,label,store){
 if(!loading){
  if(current.navigationAt!==undefined){
   delete current.navigationAt;
   await store(current,label+' 页面已就绪');
  }
  return false;
 }
 if(current.sentAt)checkReplyWait(current,now,label);
 const start=current.phase==='opening'?current.openedAt:current.navigationAt;
 if(start!==undefined&&now-start>=60000)throw Error(label+' 页面加载超时');
 if(start===undefined){
  current.navigationAt=now;
  delete current.signature;delete current.stableAt;
  await store(current,'正在等待 '+label+' 页面加载');
 }
 return true;
}

function createTaskFocus(label, store, {
 tabKey='previousResourceTab',
 windowKey='resourceWindowFocus',
 startedKey,
 status='正在激活 '+label+' 窗口以完成渲染',
 tabOnly=false,
}={}){
 async function activateTask(current,force=false,customStatus=status,taskTabs){
  const tab=await chrome.tabs.get(current.tabId);
  if(!Number.isInteger(tab.windowId))return false;
  const window=!tabOnly&&chrome.windows?.get?await chrome.windows.get(tab.windowId):null;
  const minimized=window?.state==='minimized';
  if(!force&&!minimized&&tab.active!==false&&window?.focused!==false)return false;
  const [previous]=tab.active===false?await chrome.tabs.query({active:true,windowId:tab.windowId}):[];
  if(taskTabs&&!taskTabs.has(previous?.id))return false;
  if(startedKey)current[startedKey]=true;
  if(tab.active===false)current[tabKey]??=previous?.id;
  if(!tabOnly&&(minimized||window?.focused===false)&&!current[windowKey]){
   const last=await chrome.windows.getLastFocused();
   current[windowKey]={id:tab.windowId,previousFocusedWindow:last.focused&&last.id!==tab.windowId?last.id:null,minimized};
  }
  await store(current,customStatus);
  if(!tabOnly&&chrome.windows?.update&&(!startedKey||current[windowKey]))
   await chrome.windows.update(tab.windowId,minimized?{state:'normal',focused:true}:{focused:true});
  if(tab.active===false)await chrome.tabs.update(current.tabId,{active:true});
  return true;
 }
 async function restoreFocus(current){
  if(!current?.[tabKey]&&!current?.[windowKey]&&!(startedKey&&current?.[startedKey]))return;
  const tab=await chrome.tabs.get(current.tabId).catch(()=>null);
  if(tab?.active&&current[tabKey]&&current[tabKey]!==current.tabId)
   await chrome.tabs.update(current[tabKey],{active:true}).catch(()=>{});
  if(tab?.active&&current[windowKey]){
   const window=await chrome.windows.get(current[windowKey].id).catch(()=>null);
   // On macOS a restored background window can render without taking OS focus.
   // Restore its geometry independently, leaving the foreground window alone.
   const minimize=current[windowKey].minimized&&window?.state==='normal';
   if(minimize)await chrome.windows.update(window.id,{state:'minimized'}).catch(()=>{});
   if(window?.focused){
    const previous=current[windowKey].previousFocusedWindow;
    if(previous||!minimize)await chrome.windows.update(previous||window.id,{focused:!!previous}).catch(()=>{});
   }
  }
  delete current[tabKey];delete current[windowKey];
  if(startedKey)delete current[startedKey];
 }
 return {activateTask,restoreFocus};
}

function createWebWorker(adapter){
 const {
  provider,label,origin,revision,verifyStep,attachTimeoutMs,preAttachPhase='attaching',
  validateTask,tabUrl,scriptFor,hasAttachMenu=false,checkUploadError=false,
  keepVisibleBeforeSend=false,checkFailure=false,restoreHiddenOwnership=false,
  progressFields=()=>({}),
 }=adapter;
 const post=(route,body)=>api(route,{...body,provider});
 const {read,store}=createWorkerState(provider);
 const {activateTask,restoreFocus}=createTaskFocus(label,store);
 const settings=createTaskSettings(label,page,store,{verifyStep});
 async function page(current,op,extra={}){
  const tab=await chrome.tabs.get(current.tabId);
  if(!tab.url||tab.url==='about:blank'||/^(?:chrome|edge):\/\/newtab/.test(tab.url)){
   if(op==='inspect'||current.phase==='opening'&&Date.now()-current.openedAt<60000)return {pageLoading:true};
   throw Error(label+' 标签页加载超时');
  }
  if(!tab.url.startsWith(origin))throw Error('专用标签页已离开 '+label+'，请检查登录状态');
  if(tab.status==='loading')return {pageLoading:true};
  const results=await chrome.scripting.executeScript({target:{tabId:current.tabId},...scriptFor(op,{...current,...extra,workerRevision:revision})});
  const result=results[0]?.result;
  if(!result)throw Error(label+' 页面脚本未返回结果');
  if(op==='inspect'){result.tabActive=tab.active;result.windowId=tab.windowId;}
  if(result.error)throw Object.assign(Error(result.error),{probe:result.probe});
  return result;
 }
 async function fail(current){
  await restoreFocus(current);
  await post('/failure',{id:current.id,...current.failure});
  await store(null,'任务失败：'+current.failure.message);
 }
 async function returnReply(current){
  const reply=current.reply;
  if(reply.images?.length)await activateTask(current);
  try{
   for(let index=current.uploaded||0;index<(reply.images?.length||0);index++){
    const image=await page(current,'image',{source:reply.images[index].source});
    if(image.pageLoading)return;
    await uploadAsset(current.id,index,image.base64,image.mime,provider);
    current.uploaded=index+1;await store(current,'正在回传 '+label+' 完整尺寸图片');
   }
   await post('/result',{id:current.id,threadId:reply.threadId,segments:reply.segments,probe:reply.probe});
   await store(null,label+' 回复已交给 Koishi');
  }finally{
   await restoreFocus(current);
   const saved=await read();
   if(saved.current?.id===current.id)await store(current,saved.status);
  }
  await chrome.tabs.remove(current.tabId).catch(()=>{});
 }
 async function step(remote){
  let current;
  try{
   const stored=await read();current=stored.current;
   if(!remote.job){
    await restoreFocus(current);
    if(current?.sentAt)await page(current,'stop').catch(()=>{});
    if(current?.tabId)await chrome.tabs.remove(current.tabId).catch(()=>{});
    if(current||stored.status!=='已连接本机 Koishi，等待任务')await store(null,'已连接本机 Koishi，等待任务');return;
   }
   const task=remote.job;
   validateTask(task);
   if(task.cancelled&&(!current||current.id!==task.id)){await post('/failure',{id:task.id,message:'任务已取消，未提交网页'});return;}
   if(!current||current.id!==task.id){
    await restoreFocus(current);
    if(current?.sentAt)await page(current,'stop').catch(()=>{});
    if(current?.tabId)await chrome.tabs.remove(current.tabId).catch(()=>{});
    const tab=await chrome.tabs.create({url:tabUrl(task),active:false});
    current={...task,provider,tabId:tab.id,phase:'opening',openedAt:Date.now()};
    await store(current,'正在打开 '+label+' 网页');await activateTask(current);
    await post('/progress',{id:task.id,phase:'opening',timing:{workerRevision:revision,stage:'opening'}});return;
   }
   if(current.phase==='failing'){await fail(current);return;}
   if(task.cancelled){
    await restoreFocus(current);
    if(current.sentAt)await page(current,'stop');
    await post('/failure',{id:current.id,message:'任务已取消'});await store(null,'任务已取消');
    if(current.tabId)await chrome.tabs.remove(current.tabId).catch(()=>{});
    return;
   }
   if(current.phase==='returning'){await returnReply(current);return;}
   // Another provider can own the visible tab between polling turns.
   if(remote.parallel&&(!current.sentAt||current.phase==='settings'))await activateTask(current);
   if(current.phase==='settings'){
    if(!await settings.apply(current))return;
    current.phase=current.images?.length?preAttachPhase:'filling';await store(current,label+' 网页模型与推理程度已就绪');return;
   }
   let info=await page(current,'inspect');
   if(remote.parallel&&current.sentAt&&info.visibility==='hidden'
    &&await activateTask(current,false,undefined,remote.taskTabs))info=await page(current,'inspect');
   const now=Date.now();
   if(await waitingForPage(current,info.pageLoading,now,label,store))return;
   if(checkUploadError&&info.uploadError)throw Error(label+' 参考图片上传失败；本次未提交');
   if(info.login)throw Error(label+' 网页需要登录，请在专用标签页登录后重试');
   if(current.threadId&&info.threadId&&current.threadId!==info.threadId)throw Error(label+' 会话与任务不一致；已停止');
   if(keepVisibleBeforeSend&&['attaching','filling','filled'].includes(current.phase)&&info.visibility==='hidden'){
    if(now-current.openedAt>120000)throw Error(label+' 任务页持续不可见；本次未提交');
    await activateTask(current,true);await store(current,'等待 '+label+' 任务页可见后再提交');return;
   }
   if(current.phase==='opening'){
    if(now-current.openedAt>60000)throw Error(label+' 页面加载超时，输入框未就绪；本次未提交');
    if(current.threadId&&current.threadId!==info.threadId){
     if(now-current.openedAt>15000)throw Error(label+' 会话已不存在或无法打开');return;
    }
    if(!info.editor||info.busy)return;
    if(info.visibility==='hidden'){
     if(current.visibilityFocusRetried)throw Error(label+' 任务页仍不可见，请保持浏览器窗口在前台；本次未提交');
     current.visibilityFocusRetried=true;await activateTask(current,true);await store(current,'正在确认 '+label+' 任务页可见');return;
    }
    if(info.draft.trim()||info.attachments)throw Error(label+' 标签页已有草稿或附件；本次未提交');
    const history=JSON.stringify(info.turns);
    if(current.history!==history){current.history=history;current.historyAt=now;await store(current,'正在确认 '+label+' 会话历史');return;}
    if(now-current.historyAt<2000||current.threadId&&now-current.openedAt<8000)return;
    current.baseline=info.turns;current.phase=settings.requested(current)?'settings':current.images?.length?preAttachPhase:'filling';
    await store(current,label+' 页面已就绪');return;
   }
   if(hasAttachMenu&&current.phase==='attach-menu'){
    await activateTask(current);
    await page(current,'attach-menu');current.phase='attaching';await store(current,'正在准备 '+label+' 图片上传');return;
   }
   if(current.phase==='attaching'){
    await post('/progress',{id:current.id,phase:'opening',timing:{workerRevision:revision,stage:'attaching',visibility:info.visibility,attachments:info.attachments,uploading:info.uploading,editor:info.editor,uploadElapsedMs:current.attachAt?now-current.attachAt:0}});
    if(!current.attachSent){
     const images=await loadInputs(task);current.attachSent=true;current.attachAt=now;
     await store(current,'正在上传参考图片到 '+label);await page(current,'attach',{images});return;
    }
    if(info.attachments===current.images.length&&!info.uploading){current.phase='filling';await store(current,'参考图片已上传');return;}
    if(now-current.attachAt>attachTimeoutMs)throw Object.assign(Error(label+' 参考图片上传超时；本次未提交'),{probe:{workerRevision:revision,stage:'attaching',visibility:info.visibility,attachments:info.attachments,uploading:info.uploading,editor:info.editor}});return;
   }
   if(current.phase==='filling'){
    const result=await page(current,'fill');if(!result.filled)throw Error('无法填写 '+label+' 输入框');
    current.phase='filled';await store(current,'消息已填写，等待 '+label+' 输入状态更新');return;
   }
   if(current.phase==='filled'){
    if(!await settings.apply(current,true))return;
    if(await beginSubmission(current,task,provider,label,store))await page(current,'send');
    return;
   }
   if(current.phase==='sending'||current.phase==='waiting'){
    if(checkFailure&&info.failure)throw Object.assign(Error(label+'：'+info.failure),{probe:{workerRevision:revision,stage:current.phase,threadId:info.threadId,turnId:info.turnId,responseId:info.responseId,failure:info.failure}});
    if(!info.owns){
     if(restoreHiddenOwnership&&info.visibility==='hidden'&&!current.ownershipFocusAt){current.ownershipFocusAt=now;await activateTask(current,true);await store(current,'正在恢复 '+label+' 回复渲染；未重复发送');return;}
     if(restoreHiddenOwnership&&current.ownershipFocusAt&&now-current.ownershipFocusAt<20000)return;
     if(current.turnId||now-current.sentAt>20000)throw Error('无法确认 '+label+' 提交状态；未重复发送，请检查专用标签页');return;
    }
    current.turnId=info.turnId;
    const {evidence:extraEvidence,timing:extraTiming,keyParts=[]}=progressFields(current,info);
    if(!current.threadId){if(!info.threadId)return;current.threadId=info.threadId;}
    current.phase='waiting';
    const progressKey=[current.threadId,current.turnId,...keyParts,!!info.busy,info.replyLength||0].join('|');
    if(!current.progressSentAt||current.lastProgressKey!==progressKey||now-current.progressSentAt>=10000){
     current.lastProgressKey=progressKey;current.progressSentAt=now;
     await post('/progress',{id:current.id,phase:'submitted',threadId:current.threadId,
      evidence:{provider,workerRevision:revision,turnId:current.turnId,baseline:current.baseline,...extraEvidence,...(current.settingsSelection?{settings:current.settingsSelection}:{})},
      timing:{workerRevision:revision,sentAt:current.sentAt,observedAt:now,visibility:info.visibility,tabActive:info.tabActive,windowId:info.windowId,busy:info.busy,...extraTiming,replyLength:info.replyLength}});
    }
    if(info.busy||!info.completed||info.loading||!info.replyLength&&!info.images){
     current.stableAt=now;current.signature='';
     checkReplyWait(current,now,label);
     await store(current,label+' 正在生成回复');return;
    }
    if(current.signature!==info.signature){current.signature=info.signature;current.stableAt=now;await store(current,'正在确认 '+label+' 回复已完整生成');return;}
    if(now-current.stableAt<4000)return;
    current.reply=await page(current,'read');current.phase='returning';
    await store(current,'正在读取 '+label+' 回复');await post('/progress',{id:current.id,phase:'reading',threadId:current.threadId});
    await returnReply(current);return;
   }
   throw Error('无法识别 '+label+' 任务恢复状态；未重复提交');
  }catch(err){
   if(err.retryable)throw err;
   const id=current?.id||remote.job?.id;if(!id)throw err;
   current=current||{id,provider};
   current.phase='failing';current.failure={message:String(err.message||err),beforeSubmission:!current.sentAt,probe:err.probe};
   await chrome.storage.local.set({lastFailure:{id,tabId:current.tabId,provider,at:Date.now(),message:current.failure.message}});
   await store(current,label+' 任务失败，正在回传原因');await fail(current);
  }
 }
 return {step};
}
