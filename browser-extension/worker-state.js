// Shared durable state and temporary focus. Site workflows own DOM operations.
async function storeCurrent(current,status){
 if(!current)inputs.clear();
 await chrome.storage.local.set({current,status});
}

// Gemini and DeepSeek allow four minutes for an incomplete answer. A reload
// during generation also has its own, shorter, continuous navigation timeout.
function checkReplyWait(current,now,label){
 if(now-current.sentAt>240000)throw Error('等待 '+label+' 网页回复超时，未读取到完整内容');
}

async function waitingForPage(current,loading,now,label){
 if(!loading){
  if(current.navigationAt!==undefined){
   delete current.navigationAt;
   await storeCurrent(current,label+' 页面已就绪');
  }
  return false;
 }
 if(current.sentAt)checkReplyWait(current,now,label);
 const start=current.phase==='opening'?current.openedAt:current.navigationAt;
 if(start!==undefined&&now-start>=60000)throw Error(label+' 页面加载超时');
 if(start===undefined){
  current.navigationAt=now;
  delete current.signature;delete current.stableAt;
  await storeCurrent(current,'正在等待 '+label+' 页面加载');
 }
 return true;
}

function createTaskFocus(label){
 async function activateTask(current,force=false){
  const tab=await chrome.tabs.get(current.tabId);
  if(!Number.isInteger(tab.windowId))return;
  const window=chrome.windows?.get?await chrome.windows.get(tab.windowId):null;
  const minimized=window?.state==='minimized';
  if(!force&&!minimized&&tab.active!==false&&window?.focused!==false)return;
  if(tab.active===false){
   const [previous]=await chrome.tabs.query({active:true,windowId:tab.windowId});
   current.previousResourceTab=previous?.id;
  }
  if((minimized||window?.focused===false)&&!current.resourceWindowFocus){
   const last=await chrome.windows.getLastFocused();
   current.resourceWindowFocus={id:tab.windowId,previousFocusedWindow:last.focused&&last.id!==tab.windowId?last.id:null,minimized};
  }
  await storeCurrent(current,'正在激活 '+label+' 窗口以完成渲染');
  if(chrome.windows?.update)await chrome.windows.update(tab.windowId,minimized?{state:'normal',focused:true}:{focused:true});
  if(tab.active===false)await chrome.tabs.update(current.tabId,{active:true});
 }
 async function restoreFocus(current){
  if(!current?.previousResourceTab&&!current?.resourceWindowFocus)return;
  const tab=await chrome.tabs.get(current.tabId).catch(()=>null);
  if(tab?.active&&current.previousResourceTab&&current.previousResourceTab!==current.tabId)
   await chrome.tabs.update(current.previousResourceTab,{active:true}).catch(()=>{});
  if(tab?.active&&current.resourceWindowFocus){
   const window=await chrome.windows.get(current.resourceWindowFocus.id).catch(()=>null);
   // On macOS a restored background window can render without taking OS focus.
   // Restore its geometry independently, leaving the foreground window alone.
   const minimize=current.resourceWindowFocus.minimized&&window?.state==='normal';
   if(minimize)await chrome.windows.update(window.id,{state:'minimized'}).catch(()=>{});
   if(window?.focused){
    const previous=current.resourceWindowFocus.previousFocusedWindow;
    if(previous||!minimize)await chrome.windows.update(previous||window.id,{focused:!!previous}).catch(()=>{});
   }
  }
  delete current.previousResourceTab;delete current.resourceWindowFocus;
 }
 return {activateTask,restoreFocus};
}
