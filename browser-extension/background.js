// Task orchestration; DOM operations and HTTP transport are loaded separately.
importScripts('worker-state.js', 'provider-settings.js', 'providers/chatgpt/page.js', 'providers/chatgpt/worker.js', 'providers/gemini/page.js', 'providers/gemini/settings.js', 'providers/gemini/worker.js', 'providers/deepseek/page.js', 'providers/deepseek/settings.js', 'providers/deepseek/worker.js', 'providers.js', 'bridge-client.js');
// config.js contains a machine-local token and is absent from fresh checkouts.
// Keep the worker and popup usable so setup errors do not prevent registration.
let bridgeConfig,configurationError;
try{
 importScripts('config.js');
 bridgeConfig=BRIDGE;
}catch{
 configurationError='无法加载 config.js。请在 Koishi 控制台启用插件，打开“浏览器扩展安装与连接”，重新下载配对扩展 ZIP，解压后加载或重新加载扩展。';
}
if(!configurationError){
 const match=/^http:\/\/127\.0\.0\.1:(\d{1,5})$/.exec(bridgeConfig?.url||'');
 if(!match || Number(match[1])<1 || Number(match[1])>65535 || typeof bridgeConfig?.token!=='string' || !bridgeConfig.token.trim())
  configurationError='config.js 的本机地址或令牌无效。请在 Koishi 控制台打开“浏览器扩展安装与连接”，重新下载配对扩展 ZIP，解压后重新加载扩展。';
}
let ticking=false,lastStatus;
async function setStatus(status){
 if(status===lastStatus)return;
 lastStatus=status;
 await chrome.storage.local.set({status});
}
// Polling and dispatch do not assume any site's DOM or workflow phases.
async function tick(){
 if(ticking)return;ticking=true;
 let remote;
 try{
  if(configurationError){await setStatus(configurationError);return;}
  remote=await api('/state');
  if(remote.paused){await setStatus(remote.status||'后备浏览器待命');return;}
  lastStatus=undefined;
  const {current}=await chrome.storage.local.get('current');
  const provider=webProvider(remote.job||current);
  if(remote.job&&current&&webProvider(current).id!==provider.id){
   if(remote.job.id===current.id)
    throw Object.assign(Error('网页供应商已变化，请先完成或清理原任务；本次未提交'),{code:'provider_changed'});
   // The bridge can advance directly to another site's task after cancellation
   // or an acknowledged result. Retire the stale task through its own adapter;
   // never inject the new provider's DOM script into the previous site's tab.
   await webProvider(current).step({job:null});
  }
  await provider.step(remote);
 }catch(err){
  if(remote?.job&&(err.code==='provider_unavailable'||err.code==='provider_changed')){
   try{await api('/failure',{id:remote.job.id,provider:remote.job.provider,message:String(err.message)});}catch{}
  }
  await setStatus((err.retryable?'本机连接暂时中断，保留任务等待恢复：':'等待本机 Koishi 连接：')+String(err.message||err).slice(0,1800));
 }finally{ticking=false;}
}
chrome.alarms.create('poll',{periodInMinutes:0.5});
chrome.alarms.onAlarm.addListener(()=>void tick());
chrome.runtime.onStartup.addListener(()=>void tick());
chrome.runtime.onInstalled.addListener(()=>void tick());
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
 if(message.type==='status'){tick().then(()=>chrome.storage.local.get(['status','lastFailure']))
  .then(data=>reply({status:data.status||'等待连接',lastFailure:data.lastFailure||null,
   bridgeUrl:configurationError?'':bridgeConfig.url,version:chrome.runtime.getManifest?.().version||'development'}))
  .catch(()=>reply({status:'无法读取连接状态，请检查扩展错误'}));return true;}
});
setInterval(()=>void tick(),2000);void tick();
