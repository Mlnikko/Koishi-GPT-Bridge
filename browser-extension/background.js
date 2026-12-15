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
let ticking=false,lastStatus,rotation=0;
const workerKeys=[...WEB_PROVIDERS.keys()].flatMap(workerStateKeys);
async function setStatus(status){
 if(status===lastStatus)return;
 lastStatus=status;
 await chrome.storage.local.set({status});
}

async function dispatch(remote){
 const parallel=Array.isArray(remote.jobs);
 const jobs=new Map((parallel?remote.jobs:remote.job?[remote.job]:[]).map(task=>[webProvider(task).id,task]));
 const stored=await chrome.storage.local.get(workerKeys);
 const legacy=stored.current;
 const legacyProvider=legacy?webProvider(legacy):null;
 // Before the slot split, Gemini and DeepSeek also persisted in "current".
 // Move that record atomically so an upgrade can resume without another send.
 if(legacyProvider&&legacyProvider.id!=='chatgpt'){
  const [currentKey,statusKey]=workerStateKeys(legacyProvider.id);
  if(stored[currentKey]&&stored[currentKey].id!==legacy.id)throw Error('网页任务状态冲突，请等待当前任务结束后重新加载扩展');
  const migrated={current:null,[currentKey]:stored[currentKey]||legacy,[statusKey]:stored[statusKey]||stored.status};
  await chrome.storage.local.set(migrated);
  Object.assign(stored,migrated);
 }
 if(!parallel&&remote.job){
  const [provider]=jobs.keys();
  for(const id of WEB_PROVIDERS.keys()){
   if(id!==provider&&stored[workerStateKeys(id)[0]]?.id===remote.job.id)
    throw Object.assign(Error('网页供应商已变化，请先完成或清理原任务；本次未提交'),{code:'provider_changed'});
  }
 }
 // In serial mode, retire any previous vendor's tab before starting the next.
 let order=[...WEB_PROVIDERS.values()];
 const concurrent=parallel&&jobs.size>1;
 const taskTabs=new Set();
 if(concurrent){
  for(const id of jobs.keys()){
   const tab=stored[workerStateKeys(id)[0]]?.tabId;
   if(Number.isInteger(tab))taskTabs.add(tab);
  }
  const pivot=rotation++%order.length;
  order=order.slice(pivot).concat(order.slice(0,pivot));
  const holdsFocus=provider=>!!(jobs.get(provider.id)&&provider.holdsForeground?.(stored[workerStateKeys(provider.id)[0]]));
  order.sort((a,b)=>Number(holdsFocus(b))-Number(holdsFocus(a)));
 }else if(!parallel)order.sort((a,b)=>Number(jobs.has(a.id))-Number(jobs.has(b.id)));
 let firstError;
 for(const provider of order){
  const job=jobs.get(provider.id)||null;
  const [currentKey]=workerStateKeys(provider.id);
  if(!job&&!stored[currentKey]&&provider.id!=='chatgpt')continue;
  try{await provider.step({job,parallel:concurrent,taskTabs});}
  catch(err){firstError??=err;}
  // Some browser controls require uninterrupted OS focus across polls.
  if(parallel&&provider.holdsForeground&&job&&!job.cancelled){
   const state=await chrome.storage.local.get(currentKey);
   if(provider.holdsForeground(state[currentKey]))break;
  }
 }
 if(firstError)throw firstError;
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
  await dispatch(remote);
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
 if(message.type==='status'){tick().then(()=>chrome.storage.local.get([...workerKeys,'lastFailure']))
  .then(data=>{
   const statuses=[...WEB_PROVIDERS.keys()].flatMap(id=>{
    const [currentKey,statusKey]=workerStateKeys(id);
    return data[currentKey]&&data[statusKey]?[data[statusKey]]:[];
   });
   const status=lastStatus||statuses.join(' · ')||data.status||'等待连接';
   reply({status,lastFailure:data.lastFailure||null,bridgeUrl:configurationError?'':bridgeConfig.url,
    version:chrome.runtime.getManifest?.().version||'development'});
  })
  .catch(()=>reply({status:'无法读取连接状态，请检查扩展错误'}));return true;}
});
setInterval(()=>void tick(),2000);void tick();
