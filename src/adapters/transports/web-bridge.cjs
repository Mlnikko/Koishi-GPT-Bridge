'use strict';
const { webProvider, WEB_PROVIDERS } = require('../../core/web-providers.cjs');
const { modeOf } = require('../../core/modes.cjs');
const { normalizeReasoning } = require('../../core/reasoning.cjs');
const { normalizeWebModel } = require('../../core/web-model.cjs');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { timingSafeEqual } = require('node:crypto');
const { bridgeToken } = require('../../lib/bridge-token.cjs');
const { failureInfo, safeReason } = require('../../lib/feedback.cjs');
const { saveAsset, replyAssetPath, ASSET_LIMIT, MAX_ASSETS } = require('../../lib/reply-assets.cjs');
const { fetchRemoteImage } = require('../../lib/image.cjs');
const { validateSegments, replyText } = require('../../lib/reply.cjs');
const { imagesOf, submissionText } = require('../../core/message.cjs');
const { writeJson } = require('../../lib/state.cjs');

const PROTOCOL_VERSION = 2;
const JSON_BODY_LIMIT = 2 * 1024 * 1024;
// One budget covers page preparation, generation and collecting every asset.
const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

const PHASES = {
  opening: '正在打开 ChatGPT 网页',
  submitted: 'ChatGPT 已接收，正在生成回复',
  reading: '正在读取回复内容',
};

const siteOf = job => webProvider(job?.provider || 'chatgpt');
// Every worker callback and asset upload must declare the job's exact provider,
// so one backend cannot supply another's progress, results, or binary assets.
function matchesProvider(job, declared) {
  return declared === siteOf(job).id;
}

function error(code, message) { return Object.assign(new Error(message), { code }); }

function bindThread(p, id) {
  const site = siteOf(p.job);
  if(!site.validThread(id) || (p.threadId && id!==p.threadId)) throw error('thread_mismatch',site.label+' 会话不匹配，已停止');
  if(p.threadId)return;
  try { p.onThread(id); }
  catch { throw error('state_write_failed','网页会话绑定保存失败，请检查本机状态目录后重试'); }
  p.threadId=id;
}

// 网页侧报上来的原因。只做技术归类：模型的内容拒绝是正常回复，不是失败，
// 它走 /result 回传给用户，绝不会走到这里。
function webFailure(reply, provider = 'chatgpt') {
  const label = webProvider(provider).label;
  const text = String(reply || '');
  if (/登录|log in|sign in/i.test(text)) return error('authentication', label+' 网页需要登录，请在安装扩展的浏览器中登录后重试');
  if (/上限|限额|额度|rate.limit|usage.limit|too many requests/i.test(text)) return error('rate_limit', label+' 网页额度或速率受限：' + safeReason(text));
  if (/服务器繁忙|server.*busy|服务暂不可用|service unavailable/i.test(text)) return error('unavailable', label+' 网页暂时不可用：'+safeReason(text));
  // 调用方据此解绑失效编号；确认尚未提交的任务可以在新会话上恢复一次。
  if (/会话已不存在|会话无法打开|会话已被删除|conversation not found|thread not found/i.test(text))
    return error('thread_gone', '原 '+label+' 网页会话已不存在或无法打开。');
  if (/会话不匹配|会话与任务不一致/.test(text))
    return error('thread_mismatch', label+' 网页没有停在任务指定的会话上，本次未提交：' + safeReason(text));
  if (/推理程度|强度档位|模型|深度思考|技能|模式/.test(text))return error('browser_interaction',label+' 网页操作未完成：'+safeReason(text));
  if (/页面加载|标签页|任务页|浏览器窗口|输入框|发送按钮|无法填写|提交状态|页面脚本|人工验证|参考图片|图片上传|解析失败|无法附加|回复文件|文件预览/.test(text))
    return error('browser_interaction', label+' 网页操作未完成：' + safeReason(text));
  const info = failureInfo({ technical: text });
  return error(info.code, info.message.replace('ChatGPT', label));
}

async function readBody(req, limit) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw error('too_large', '请求体过大');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

// 诊断快照仅用于排查网页结构，保存失败不能影响任务结果。
function saveProbe(dir, filename, probe) {
  try {
    if (probe && JSON.stringify(probe).length < 20000)
      fs.writeFileSync(path.join(dir, filename), JSON.stringify({ at: Date.now(), ...probe }), { mode: 0o600 });
  } catch {}
}

class WebBridge {
  constructor({ root, port = 5141, timeoutMs = DEFAULT_TIMEOUT_MS, pluginVersion = 'development' }) {
    this.pluginVersion=pluginVersion; this.startedAt=Date.now();
    this.root=root; this.timeoutMs=timeoutMs; this.pending=null; this.lastSeen=0; this.lastResult=null; this.tail=Promise.resolve(); this.closed=false;
    fs.mkdirSync(root,{recursive:true,mode:0o700});
    this.token=bridgeToken(root);
    this.server=http.createServer((req,res)=>this.handle(req,res));
    this.ready=new Promise((resolve,reject)=>{this.server.once('error',reject);this.server.listen(port,'127.0.0.1',()=>{
      this.port=this.server.address().port;
      // The listening port is recorded next to the token: with `port: 0` the OS
      // picks it, and even a fixed port is worth confirming from the outside.
      try{fs.writeFileSync(path.join(root,'web-bridge-port'),String(this.port),{mode:0o600});}catch{}
      resolve();
    });});
    this.ready.catch(()=>{});
  }
  health() {
    return { version:PROTOCOL_VERSION,pluginVersion:this.pluginVersion,
      online:!this.closed&&this.lastSeen>0&&Date.now()-this.lastSeen<=90000,
      lastSeen:this.lastSeen,busy:!!this.pending,uptimeMs:Date.now()-this.startedAt };
  }
  selectBrowser(type) {
    if (!['chrome', 'edge'].includes(type)) throw error('browser_launch', '无效的启动浏览器');
    if (this.pending) throw error('bridge_busy', '网页任务执行中，不能切换连接浏览器');
    if (this.browserTarget !== type) { this.browserTarget = type; this.lastSeen = 0; }
  }
  supportsProvider(id) {
    const site = webProvider(id);
    return !site.capability || this[site.id + 'Supported'] === true;
  }
  supportsSettings(job) {
    const site = siteOf(job);
    return !(job.reasoningEffort || job.webModel) || (site.settingsCapability
      ? this[site.id + 'SettingsSupported'] === true : this.reasoningSupported === true);
  }
  requestInfo() {
    const p=this.pending;
    if(!p)return null;
    return {id:p.requestId,provider:siteOf(p.job).id,text:submissionText(p.job.input),mode:modeOf(p.job),threadId:p.threadId||'',cancelled:!!p.cancelled,
      deadlineAt:p.deadlineAt,
      // A native @ mention loads the skill already installed in ChatGPT. Never
      // put the local instruction snapshot into the webpage's user message.
      ...(p.job.skill ? {skill:{name:p.job.skill.name}} : {}),
      ...(p.job.reasoningEffort ? {reasoningEffort:p.job.reasoningEffort} : {}),
      ...(p.job.webModel ? {webModel:p.job.webModel} : {}),
      // Only metadata crosses to the extension here; the bytes are served on demand
      // by GET /input so a poll never carries megabytes of image data.
      images:imagesOf(p.job.input)
        .map((image,index)=>({index,mime:image.mime||'image/png',name:image.file,size:image.size||0}))};
  }
  async collectWebImages(p, raw, segments) {
    // Generated files already own their asset indices. Reference images append
    // to that store, but replace their fallback text in document order.
    const slots = MAX_ASSETS - Math.max(p.assets.size, segments.filter(s => s.type === 'image').length);
    const candidates = raw.map((part, index) => ({ url: part.webImageUrl, index }))
      .filter(({ url, index }) => segments[index].type === 'text' && typeof url === 'string' && url.length <= 8192)
      .slice(0, MAX_ASSETS);
    const deadline = Math.min(Date.now() + 20000, p.deadlineAt - 1000);
    let saved = 0;
    for (let start = 0; start < candidates.length && saved < slots;) {
      const batch = candidates.slice(start, start + Math.min(3, slots - saved));
      const timeoutMs = Math.min(8000, deadline - Date.now());
      if (timeoutMs <= 0) break;
      const downloads = await Promise.allSettled(batch.map(({ url }) =>
        fetchRemoteImage(url, { maxBytes: ASSET_LIMIT, timeoutMs, anonymous: true })));
      if (this.pending !== p || p.cancelled) return;
      for (const [i, download] of downloads.entries()) {
        if (download.status !== 'fulfilled') continue;
        const asset = p.assets.size;
        try {
          const type = saveAsset(download.value, p.job.dir, asset);
          p.assets.set(asset, type);
          segments[batch[i].index] = { type: 'image', asset, mime: type.mime, webReference: true };
          saved++;
        } catch (err) {
          if (err.code !== 'image_invalid') throw err;
          // Bad or unavailable previews keep their original-viewer notice.
        }
      }
      start += batch.length;
    }
  }
  async handle(req,res) {
    const send=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(data));};
    const token=String(req.headers['x-bridge-token']||'');
    if(Buffer.byteLength(token)!==Buffer.byteLength(this.token) || !timingSafeEqual(Buffer.from(token),Buffer.from(this.token))) return send(401,{error:'unauthorized'});
    let requestPending;
    try {
      if(req.method==='GET' && req.url==='/health') return send(200,this.health());
      // Automatic fallback can leave both browser processes alive. Only the
      // selected browser receives tasks or writes progress/assets/results.
      if(this.browserTarget && req.headers['x-bridge-browser']!==this.browserTarget) {
        if(req.method==='GET' && req.url==='/state') return send(200,{version:PROTOCOL_VERSION,job:null,paused:true,
          status:req.headers['x-bridge-browser']?'当前由另一个浏览器连接，后备扩展待命'
            :'浏览器自动切换需要新版扩展，请重新导出并加载当前扩展'});
        return send(409,{error:'browser is not selected'});
      }
      if(req.method==='GET' && req.url==='/state') {
        this.lastSeen=Date.now();
        const capabilities=String(req.headers['x-bridge-capabilities']||'').split(',');
        this.reasoningSupported=capabilities.includes('reasoning');
        this.nativeSkillsSupported=capabilities.includes('native-skills');
        this.webModesSupported=capabilities.includes('web-modes');
        for(const site of Object.values(WEB_PROVIDERS)) {
          if(site.capability)this[site.id+'Supported']=capabilities.includes(site.capability);
          if(site.settingsCapability)this[site.id+'SettingsSupported']=capabilities.includes(site.settingsCapability);
        }
        const site=this.pending&&siteOf(this.pending.job);
        if(site&&!this.supportsProvider(site.id))
          this.pending.finish(error('browser_upgrade',site.label+' 需要更新并重载浏览器扩展；本次未提交网页'));
        // Older extensions ignore unknown task fields. Never let one submit a
        // request with an explicitly selected effort that it cannot apply.
        if(this.pending&&!this.supportsSettings(this.pending.job))
          this.pending.finish(error('browser_upgrade','切换网页模型或推理程度需要重新加载新版浏览器扩展；本次未提交网页'));
        if(this.pending?.job.skill&&!this.nativeSkillsSupported)
          this.pending.finish(error('browser_upgrade','原生 @技能需要重新加载新版浏览器扩展；本次未提交网页'));
        if(this.pending&&modeOf(this.pending.job)==='work'&&!this.webModesSupported)
          this.pending.finish(error('browser_upgrade','工作模式需要重新加载新版浏览器扩展；本次未提交网页'));
        return send(200,{job:this.requestInfo(),version:PROTOCOL_VERSION});
      }
      if(req.method==='GET' && new URL(req.url,'http://127.0.0.1').pathname==='/input') {
        const url=new URL(req.url,'http://127.0.0.1'),p=this.pending;
        if(!p || url.searchParams.get('id')!==p.requestId) return send(409,{error:'job is no longer active'});
        const images=imagesOf(p.job.input);
        const image=images[Number(url.searchParams.get('i')||0)];
        if(!image) return send(404,{error:'no such input image'});
        let bytes;
        try { bytes=fs.readFileSync(path.join(p.job.dir,path.basename(image.file))); }
        catch { return send(404,{error:'input image missing'}); }
        res.writeHead(200,{'Content-Type':image.mime||'application/octet-stream','Content-Length':bytes.length,'Cache-Control':'no-store'});
        return res.end(bytes);
      }
      if(req.method!=='POST') return send(404,{error:'not found'});
      const url=new URL(req.url,'http://127.0.0.1');
      // Reply images arrive as raw bytes on their own endpoint: base64 inside the
      // JSON result would inflate every picture by a third and blow the body limit
      // as soon as a reply carries more than one image.
      if(url.pathname==='/result-asset') {
        const p=this.pending, id=url.searchParams.get('id');
        if(!p || id!==p.requestId) return send(409,{error:'job is no longer active'});
        if(!matchesProvider(p.job,req.headers['x-bridge-provider']))return send(409,{error:'provider mismatch'});
        requestPending=p;
        const index=Number(url.searchParams.get('i'));
        // Assets are uploaded in order, so the running count is also the next index.
        if(!Number.isInteger(index) || index<0 || index>p.assets.size || index>=MAX_ASSETS)
          throw error('image_invalid',`回复图片序号无效（${String(url.searchParams.get('i')).slice(0,12)}）`);
        const bytes=await readBody(req,ASSET_LIMIT);
        if(this.pending!==p || p.cancelled || p.collectingWebImages) return send(409,{error:'asset uploads closed'});
        // A lost HTTP acknowledgement must not turn a retry into task failure.
        if(p.assets.has(index)) {
          const type=p.assets.get(index);
          if(!fs.readFileSync(replyAssetPath(p.job.dir,index,type.mime)).equals(bytes))
            throw error('image_invalid','同一回复图片的重试内容发生变化');
          return send(200,{ok:true,index});
        }
        const type=saveAsset(bytes,p.job.dir,index);
        p.assets.set(index,{mime:type.mime,ext:type.ext});
        return send(200,{ok:true,index});
      }
      const raw=await readBody(req,JSON_BODY_LIMIT);
      const body=JSON.parse(raw.toString('utf8')||'{}'),p=this.pending;
      if(!p || body.id!==p.requestId){
        if(url.pathname==='/result' && body.id===this.lastResult) return send(200,{ok:true});
        return send(409,{error:'job is no longer active'});
      }
      if(!matchesProvider(p.job,body.provider))return send(409,{error:'provider mismatch'});
      requestPending=p;
      if(url.pathname==='/progress') {
        if(body.phase==='submitted'||body.phase==='reading')p.submitted=true;
        if(body.threadId){
          bindThread(p,body.threadId);
        }
        if(body.phase==='submitted'&&body.evidence&&!p.submissionSaved){
          saveProbe(p.job.dir,'submission.json',body.evidence);p.submissionSaved=true;
        }
        // Overwrite a bounded timing snapshot, rather than appending one log
        // line per poll. It remains useful if the browser disappears or times out.
        saveProbe(p.job.dir,'timing.json',body.timing);
        const phase=PHASES[body.phase]?.replaceAll('ChatGPT',siteOf(p.job).label);
        if(phase)p.onProgress(phase);
        return send(200,{ok:true,cancelled:!!p.cancelled});
      }
      if(url.pathname==='/failure') {
        // The extension attaches a page-structure snapshot when it could not read
        // the reply. Keep it beside the job so the selectors can be corrected from
        // real markup instead of guesswork; never let it break the failure report.
        saveProbe(p.job.dir, 'dom-probe.json', body.probe);
        const failure=p.cancelled || webFailure(String(body.message||'网页未返回明确原因'),siteOf(p.job).id);
        if(failure.code==='thread_gone')
          failure.beforeSubmission=body.beforeSubmission===true&&!p.submitted&&!p.assets.size;
        p.finish(failure);return send(200,{ok:true});
      }
      if(url.pathname==='/result') {
        if(p.cancelled){p.finish(p.cancelled);return send(409,{error:'cancelled'});}
        // A second /result may arrive before optional downloads finish.
        if(p.collectingWebImages){
          await p.collectingWebImages;
          return this.lastResult===p.requestId ? send(200,{ok:true}) : send(409,{error:'result not committed'});
        }
        bindThread(p,body.threadId);
        // The extension also snapshots the page when the reply came from a scan
        // rather than the assistant turn, which is how a wrong picture (e.g. the
        // signed-in account avatar) can be handed back. Keep that snapshot beside
        // the job so a bad result stays auditable; never let it break the result.
        saveProbe(p.job.dir, 'result-probe.json', body.probe);
        const segments=validateSegments(body.segments,{uploaded:p.assets.size,assets:p.assets});
        if(siteOf(p.job).id==='chatgpt' && body.segments.some(part=>part.webImageUrl)){
          p.collectingWebImages=this.collectWebImages(p,body.segments,segments);
          await p.collectingWebImages;
          if(this.pending!==p || p.cancelled){
            if(p.cancelled)p.finish(p.cancelled);
            return send(409,{error:'job is no longer active'});
          }
        }
        // Commit the structured reply before acknowledging receipt. Queue startup
        // can recover this if the process dies before job.json reaches ready.
        const receipt=path.join(p.job.dir,'result.json');
        writeJson(receipt,{id:p.job.id,provider:siteOf(p.job).id,threadId:body.threadId,segments});
        // Keep a plain-text copy so a truncated QQ delivery can be replayed and so
        // a bad reply can be inspected without re-reading the web page.
        try { fs.writeFileSync(path.join(p.job.dir,'reply.md'),replyText(segments),{mode:0o600}); } catch {}
        this.lastResult=p.requestId;p.finish(null,segments);return send(200,{ok:true});
      }
      return send(404,{error:'not found'});
    }catch(err){
      // 带错误码的请求都是本连接器自己的协议错误（线程不匹配、回复不合法、图片超限），
      // 让任务立刻失败，用户才能马上看到原因，而不是空等到超时。
      // JSON 解析失败这类没有错误码的畸形请求不会波及正在跑的任务。
      if(requestPending && this.pending===requestPending && err.code)requestPending.finish(err);
      send(err.code==='too_large'?413:400,{error:safeReason(err.message)});
    }
  }
  run(job, options = {}) {
    const { signal } = options;
    return new Promise((resolve, reject) => {
      const cancelWaiting = () => reject(error('cancelled', '任务已取消，未提交网页'));
      if (signal?.aborted) return cancelWaiting();
      signal?.addEventListener('abort', cancelWaiting, { once: true });
      // A cancelled waiter can finish immediately. Its place in the chain
      // stays behind the active request so the next waiter cannot overtake it.
      this.tail = this.tail.then(async () => {
        signal?.removeEventListener('abort', cancelWaiting);
        if (signal?.aborted) return;
        try {
          if (this.closed) throw error('interrupted', '网页连接器已关闭');
          resolve(await this.runActive(job, options));
        } catch (err) { reject(err); }
      });
    });
  }
  async runActive(job,{threadId,requestId=job.id,onThread=()=>{},onProgress=()=>{},signal,timeoutMs=this.timeoutMs,remaining}={}) {
    const site=siteOf(job);
    try {await this.ready;}catch {throw error('bridge_unavailable',site.label+' 网页连接器无法监听本机端口，请检查 5141 端口');}
    if(this.closed)throw error('interrupted','网页连接器已关闭，任务未提交');
    if(this.pending)throw error('bridge_busy',site.label+' 网页连接器正在处理其他任务');
    if(threadId && !site.validThread(threadId))throw error('thread_invalid',site.label+' 会话编号无效');
    if(signal?.aborted)throw error('cancelled','任务已取消');
    // Platform jobs share the runner's original budget across browser startup,
    // the FIFO and thread recovery. Direct web.run() callers supply their own timeout.
    const deadlineAt=Date.now()+(remaining ? remaining() : timeoutMs);
    if(job?.mode==='local'||job?.backend==='lmstudio')throw error('mode_mismatch','本地模型任务不能提交到网页');
    if(!site.modes.includes(modeOf(job)))throw error('mode_mismatch',site.label+' 不支持当前模式');
    if(modeOf(job)==='chat'&&job.skill)throw error('mode_mismatch','聊天模式不调用技能');
    if(!this.health().online)throw error('browser_offline',site.label+' 网页连接器未在线。请打开安装扩展的 Chrome 或 Edge 并启用扩展，等待连接后重试');
    if(!this.supportsProvider(site.id))throw error('browser_upgrade',site.label+' 需要更新并重载浏览器扩展；本次未提交网页');
    if(job.reasoningEffort)normalizeReasoning(job.reasoningEffort,modeOf(job),site.id);
    if(job.webModel){
      if(site.capabilities.webModel!==true)throw error('mode_mismatch',site.label+' 不支持网页模型选择');
      normalizeWebModel(job.webModel,site.id);
    }
    if(!this.supportsSettings(job))throw error('browser_upgrade','切换网页模型或推理程度需要重新加载新版浏览器扩展；本次未提交网页');
    if(job.skill&&!this.nativeSkillsSupported)throw error('browser_upgrade','原生 @技能需要重新加载新版浏览器扩展；本次未提交网页');
    if(modeOf(job)==='work'&&!this.webModesSupported)throw error('browser_upgrade','工作模式需要重新加载新版浏览器扩展；本次未提交网页');
    if(threadId)bindThread({onThread,job},threadId);
    if(this.closed)throw error('interrupted','网页连接器已关闭，任务未提交');
    if(signal?.aborted)throw error('cancelled','任务已取消');
    // Binding can synchronously persist state before we publish the request.
    if(threadId&&remaining)remaining();
    const report=onProgress;
    onProgress=phase=>{try{report(phase);}catch{}};
    return new Promise((resolve,reject)=>{
      let done=false,timer,grace;
      const cancel=reason=>{if(done||p.cancelled)return;p.cancelled=reason;grace=setTimeout(()=>p.finish(reason),15000);onProgress('正在请求网页停止生成');};
      const abort=()=>cancel(error('cancelled','任务已取消；网页生成是否停止取决于浏览器连接状态'));
      const p={job,requestId,threadId,onThread,onProgress,deadlineAt,assets:new Map(),finish:(err,segments)=>{
        if(done)return;done=true;clearTimeout(timer);clearTimeout(grace);signal?.removeEventListener('abort',abort);
        if(this.pending===p)this.pending=null;
        if(err){
          try{fs.writeFileSync(path.join(job.dir,'failure.json'),JSON.stringify({code:err.code||'web_failed',message:err.message,at:Date.now()}),{mode:0o600});}catch{}
          reject(err);
        }else {
          try{fs.rmSync(path.join(job.dir,'failure.json'),{force:true});}catch{}
          resolve(segments);
        }
      }};
      this.pending=p;
      signal?.addEventListener('abort',abort,{once:true});
      timer=setTimeout(()=>cancel(error('execution_stopped',site.label+' 网页处理超时，请稍后重试')),Math.max(0,deadlineAt-Date.now()));
      if(signal?.aborted)abort();
      else onProgress('等待 '+site.label+' 网页接收任务');
    });
  }
  close(){this.closed=true;this.pending?.finish(error('interrupted','网页连接器已关闭，任务未自动重试'));this.server.closeIdleConnections?.();this.server.closeAllConnections?.();this.server.close();}
}
module.exports={WebBridge,webFailure,PROTOCOL_VERSION};
