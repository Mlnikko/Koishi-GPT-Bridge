// Self-contained DOM adapter. Only the task's new user/model pair may supply a
// reply. No private Gemini API, cookie access, or account-wide image scan.
async function geminiPageStep(op, job) {
 const all=(selector,root=document)=>Array.from(root.querySelectorAll(selector));
 const visible=el=>!!el&&el.getBoundingClientRect().width>0&&!el.closest('[aria-hidden="true"]');
 const normal=value=>String(value||'').replace(/\s+/g,' ').trim();
 const text=el=>el?.innerText||el?.textContent||'';
 const threadId=/^\/app\/([a-f0-9]{16})(?:\/|$)/.exec(location.pathname)?.[1]||'';
 const turns=all('[class~="conversation-container"][id]');
 const last=turns.at(-1), turnId=last?.getAttribute('id')||'';
 const user=last?.querySelector('user-query');
 const userText=user?all('[class~="query-text-line"]',user).map(text).join('\n'):'';
 const response=last?.querySelector('model-response');
 const root=response?.querySelector('message-content');
 const editors=all('rich-textarea [contenteditable="true"][role="textbox"]').filter(visible);
 const editor=editors.length===1?editors[0]:null;
 const buttons=all('button').filter(visible);
 const named=pattern=>buttons.find(el=>pattern.test(el.getAttribute('aria-label')||''));
 const stop=named(/^(停止回答|停止生成|Stop response|Stop generating)$/i);
 const send=named(/^(发送|Send|Send message)$/i);
 // Attachment alt text varies across Gemini UI experiments, and the sidebar
 // can load independently. Scope upload evidence to this exact composer.
 const composer=editor?.closest('[class~="text-input-field"]');
 const attachments=composer?all('uploader-file-preview',composer):[];
 const uploading=attachments.some(card=>{
  const image=card.querySelector('img[class~="gem-attachment-style-img"]');
  return !image||!image.complete||!image.naturalWidth;
 })||!!composer&&all('[role="progressbar"],mat-progress-spinner',composer).some(visible);
 const owns=!!turnId&&!(job.baseline||[]).includes(turnId)&&normal(userText)===normal(job.text)
  &&(!job.turnId||job.turnId===turnId);
 const generated=owns&&root?all('generated-image single-image img',root):[];
 const loading=generated.some(el=>!el.complete||!el.naturalWidth)
  ||!!root&&all('generated-image',root).some(el=>!el.querySelector('img'));
 const busy=!!stop||!!response&&all('[aria-busy="true"]',response).length>0;
 const completed=!!response&&all('button',response).some(el=>/^(答得好|Good response)$/i.test(el.getAttribute('aria-label')||''));
 const info={visibility:document.visibilityState,threadId,turnId,userText,turns:turns.map(el=>el.getAttribute('id')),owns,
  editor:!!editor,ambiguous:editors.length>1,draft:text(editor),attachments:attachments.length,uploading,
  busy,completed,loading,images:generated.length,replyLength:owns?text(root).length:0,
  login:!!named(/^(登录|Sign in|Log in)$/i),
  signature:owns?text(root)+'|'+generated.map(el=>el.currentSrc||el.src).join('|'):''};
 const probe=()=>({...info,workerRevision:job.workerRevision,draft:undefined,userText:undefined,signature:undefined,url:location.origin+location.pathname});
 const assertThread=()=>{if(job.threadId&&job.threadId!==threadId)throw Error('Gemini 会话与任务不一致，未执行操作');};
 const assertBaseline=()=>{assertThread();if(JSON.stringify(info.turns)!==JSON.stringify(job.baseline||[]))throw Error('Gemini 会话在准备时发生变化；本次未提交');};
 const assertReply=()=>{assertThread();if(!owns)throw Error('无法确认 Gemini 本轮回复；未读取历史内容');};
 try {
  if(op==='inspect')return info;
  if(op==='stop'){assertThread();if(owns&&stop)stop.click();return {stopped:!stop};}
  if(op==='attach-menu'){
   assertBaseline();if(!editor||normal(text(editor))||attachments.length)throw Error('输入框已有草稿或附件；本次未上传');
   if(!document.querySelector('input[type="file"][accept="image/*,video/*"]')) {
    const button=named(/^(上传和工具|Upload and tools|Add files|Add files and tools)$/i);
    if(!button)throw Error('无法定位 Gemini 图片上传入口');button.click();
   }
   return {opened:true};
  }
  if(op==='attach'){
   assertBaseline();if(attachments.length)throw Error('已有参考图片，未重复上传');
   const input=document.querySelector('input[type="file"][accept="image/*,video/*"]');
   if(!input)throw Error('无法定位 Gemini 图片上传控件；本次未提交');
   const transfer=new DataTransfer();
   for(const image of job.images){
    const bytes=Uint8Array.from(atob(image.base64),c=>c.charCodeAt(0));
    transfer.items.add(new File([bytes],image.name,{type:image.mime}));
   }
   input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));
   return {attached:true};
  }
  if(op==='fill'){
   assertBaseline();if(!editor)throw Error('Gemini 输入框未就绪');
   if(normal(text(editor))&&normal(text(editor))!==normal(job.text))throw Error('Gemini 输入框已有其他草稿；本次未填写');
   if(info.attachments!==(job.images||[]).length||uploading)throw Error('Gemini 参考图片尚未就绪；本次未提交');
   editor.focus();
   const range=document.createRange();range.selectNodeContents(editor);
   const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);
   if(!document.execCommand('insertText',false,job.text||' '))throw Error('无法填写 Gemini 输入框');
   editor.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText',data:job.text||' '}));
   return {filled:normal(text(editor))===normal(job.text)};
  }
  if(op==='send'){
   assertBaseline();
   if(!editor||normal(text(editor))!==normal(job.text))throw Error('Gemini 输入框内容发生变化；本次未提交');
   if(info.attachments!==(job.images||[]).length||uploading)throw Error('Gemini 参考图片尚未就绪；本次未提交');
   if(!send||send.disabled||send.getAttribute('aria-disabled')==='true')throw Error('Gemini 发送按钮未就绪；本次未提交');
   if(Number.isFinite(job.deadlineAt)&&Date.now()>=job.deadlineAt)throw Error('Gemini 任务已过期；本次未提交');
   send.click();return {clicked:true};
  }
  if(op==='read'){
   assertReply();if(busy||loading||!completed)throw Error('Gemini 回复尚未生成完成');
   const segments=[],images=[],seen=new Set();let buffer='';
   const flush=()=>{if(buffer.trim())segments.push({type:'text',text:buffer.trim().replace(/\n{3,}/g,'\n\n')});buffer='';};
   const inline=node=>{
    if(node.nodeType===3)return node.nodeValue||'';
    if(node.nodeType!==1||node.matches('button,mat-icon,[aria-hidden="true"],[class~="cdk-visually-hidden"],[class~="hide-from-message-actions"]'))return '';
    const children=()=>Array.from(node.childNodes).map(inline).join('');
    const tag=node.tagName.toLowerCase();
    if(tag==='br')return '\n';
    if(tag==='strong'||tag==='b')return '**'+children()+'**';
    if(tag==='em'||tag==='i')return '*'+children()+'*';
    if(tag==='code')return '`'+children()+'`';
    if(tag==='a'){
     const href=node.getAttribute('href')||'';
     return /^https?:\/\//i.test(href)?'['+children()+']('+href+')':children();
    }
    return children();
   };
   const visit=node=>{
    if(node.nodeType===3){buffer+=node.nodeValue||'';return;}
    if(node.nodeType!==1||node.matches('button,mat-icon,[aria-hidden="true"],[class~="cdk-visually-hidden"],[class~="hide-from-message-actions"]'))return;
    const tag=node.tagName.toLowerCase();
    if(tag==='generated-image'){
     for(const img of all('single-image img',node)){
      const source=img.currentSrc||img.src;if(seen.has(source))continue;seen.add(source);
      if(!img.complete||!img.naturalWidth)throw Error('Gemini 回复图片未加载完成');
      flush();segments.push({type:'image',asset:images.length});images.push({source});
     }
     return;
    }
    if(tag==='code-block'||tag==='pre'){
     flush();const code=node.querySelector('code');
     segments.push({type:'code',language:tag==='code-block'?text(node.querySelector('[class~="code-block-decoration"] span')).trim():'',text:code?.textContent||node.textContent||''});return;
    }
    if(tag==='table'){
     const rows=all('tr',node).map(row=>Array.from(row.children).filter(cell=>['TH','TD'].includes(cell.tagName)).map(cell=>inline(cell).trim().replace(/\|/g,'\\|').replace(/\n/g,'<br>')));
     if(rows.length)buffer+='\n\n'+[rows[0],rows[0].map(()=>'---'),...rows.slice(1)].map(row=>'| '+row.join(' | ')+' |').join('\n')+'\n\n';return;
    }
    if(/^h[1-6]$/.test(tag)){buffer+='\n\n'+'#'.repeat(Number(tag[1]))+' '+inline(node)+'\n\n';return;}
    if(tag==='li'){buffer+='\n'+(node.parentElement.tagName==='OL'?(Array.from(node.parentElement.children).indexOf(node)+1)+'. ':'- ');}
    // Gemini wraps list text in <p>; its first paragraph must follow the
    // marker directly instead of turning the marker into an empty list item.
    const firstListParagraph=tag==='p'&&node.parentElement?.tagName==='LI'&&node.parentElement.children[0]===node;
    if((tag==='p'&&!firstListParagraph)||tag==='blockquote')buffer+='\n\n'+(tag==='blockquote'?'> ':'');
    if(['strong','b','em','i','a','code','br'].includes(tag))buffer+=inline(node);
    else for(const child of node.childNodes)visit(child);
    if(['p','blockquote','ul','ol'].includes(tag))buffer+='\n\n';
   };
   if(root)visit(root);flush();
   if(!segments.length)throw Error('Gemini 网页未读取到本轮内容');
   if(images.length>10)throw Error('Gemini 回复图片超过 10 张，未截断回传');
   return {threadId,turnId,segments,images,probe:probe()};
  }
  throw Error('未知 Gemini 页面操作');
 }catch(error){return {error:error.message,probe:probe()};}
}

// Gemini previews are smaller than the original. Capture the blob produced by
// this image's visible full-size download control, inside its MAIN-world call.
// The narrow, temporary hook neither intercepts network requests nor reads any
// account state; unrelated links and sandbox messages keep their behavior.
async function geminiOriginalImage(job) {
 try {
  if(location.origin!=='https://gemini.google.com'||location.pathname!=='/app/'+job.threadId)throw Error('Gemini 图片会话不匹配');
  const turns=Array.from(document.querySelectorAll('[class~="conversation-container"][id]'));
  const turn=turns.at(-1);if(turn?.getAttribute('id')!==job.turnId)throw Error('Gemini 回复轮次已变化');
  const img=Array.from(turn.querySelectorAll('model-response message-content generated-image single-image img')).find(el=>(el.currentSrc||el.src)===job.source);
  const button=img?.closest('single-image')?.querySelector('download-generated-image-button button');
  if(!button||button.disabled)throw Error('无法读取 Gemini 回复图片的完整尺寸下载按钮');
  const prototype=HTMLAnchorElement.prototype;
  const clickDescriptor=Object.getOwnPropertyDescriptor(prototype,'click');
  const dispatchDescriptor=Object.getOwnPropertyDescriptor(prototype,'dispatchEvent');
  const originalClick=prototype.click,originalDispatch=prototype.dispatchEvent;
  const portPrototype=typeof MessagePort==='function'?MessagePort.prototype:null;
  const portDescriptor=portPrototype&&Object.getOwnPropertyDescriptor(portPrototype,'postMessage');
  const originalPost=portPrototype?.postMessage;
  const events=[];let timer,clickHook,dispatchHook,portHook,listener,messageListener,capturing=false;
  const portRestores=[];
  const blob=await new Promise((resolve,reject)=>{
   const restore=(name,hook,descriptor)=>{
    if(prototype[name]!==hook)return;
    if(descriptor)Object.defineProperty(prototype,name,descriptor);else delete prototype[name];
   };
   const done=(err,value)=>{
    clearTimeout(timer);restore('click',clickHook,clickDescriptor);restore('dispatchEvent',dispatchHook,dispatchDescriptor);
    document.removeEventListener('click',listener,true);
    if(messageListener&&typeof window!=='undefined')window.removeEventListener('message',messageListener,true);
    for(const restorePort of portRestores.splice(0))restorePort();
    if(portPrototype?.postMessage===portHook){if(portDescriptor)Object.defineProperty(portPrototype,'postMessage',portDescriptor);else delete portPrototype.postMessage;}
    err?reject(Object.assign(err,{downloadEvents:events})):resolve(value);
   };
   const capture=anchor=>{
    if(!(anchor instanceof HTMLAnchorElement))return false;
    const href=anchor.href||'',name=anchor.download||'';
    if(events.length<12)events.push({scheme:href.split(':')[0],name:name.slice(0,120)});
    if(!href.startsWith('blob:https://gemini.google.com/')||!/^Gemini_Generated_Image_/i.test(name))return false;
    if(capturing)return true;capturing=true;
    // Gemini can dispatch a click event on a detached anchor instead of using
    // click(). Start the blob read before it revokes that short-lived URL.
    fetch(href).then(r=>r.blob()).then(value=>done(null,value),done);return true;
   };
   clickHook=function(...args){if(!capture(this))return originalClick.apply(this,args);};
   dispatchHook=function(event,...args){
    if(event.type==='click'&&capture(this))return false;
    return originalDispatch.call(this,event,...args);
   };
   listener=event=>{const anchor=event.target?.closest?.('a');if(anchor&&capture(anchor)){event.preventDefault();event.stopImmediatePropagation();}};
   // Current Gemini downloads run inside an opaque-origin sandbox iframe.
   // Its public MessagePort boundary carries the file bytes and filename. Only
   // this user-triggered generated-image download is copied; never read code,
   // prompt fields, other port messages, or application objects.
   const inspectDownload=message=>{
    try{
     if(events.length<12)events.push({channel:'port',keys:message&&typeof message==='object'?Object.keys(message).slice(0,8):[],valuesType:Array.isArray(message?.values)?'array':typeof message?.values});
     if(!capturing&&Array.isArray(message?.values)){
      const strings=[],binary=[],types=[];
      const visit=(value,depth=0)=>{
       if(typeof value==='string'){strings.push(value);types.push(/^blob:/.test(value)?'blob-url':/^Gemini_Generated_Image_/.test(value)?'generated-filename':/^image\//.test(value)?value:'string:'+value.length);return;}
       if(value instanceof Blob){binary.push(value);types.push('Blob:'+value.type);return;}
       if(value instanceof ArrayBuffer||ArrayBuffer.isView(value)){binary.push(value);types.push('bytes:'+value.byteLength);return;}
       if(depth>2||!value||typeof value!=='object')return;
       const children=Array.isArray(value)?value.slice(0,20):(Object.getPrototypeOf(value)===Object.prototype||Object.getPrototypeOf(value)===null)?Object.values(value).slice(0,20):[];
       for(const child of children)visit(child,depth+1);
      };
      visit(message.values);
      if(events.length<12)events.push({channel:'download-values',types});
      const name=strings.find(value=>/^Gemini_Generated_Image_[a-z0-9_-]{1,160}(?:\.(?:png|jpe?g|webp))?$/i.test(value));
      if(name){
       if(events.length<12)events.push({channel:'download-sandbox',types});
       const urls=strings.filter(value=>value.startsWith('blob:https://gemini.google.com/'));
       if(!binary.length&&urls.length===1){capturing=true;fetch(urls[0]).then(r=>r.blob()).then(value=>done(null,value),done);}
       if(binary.length===1){
        const data=binary[0],mime=data instanceof Blob?data.type:strings.find(value=>/^image\/(?:png|jpeg|webp)$/.test(value));
        if(mime){const value=data instanceof Blob?data:new Blob([data],{type:mime});
         if(value.size>0&&value.size<=32*1024*1024){capturing=true;done(null,value);}}
       }
      }
     }
    }catch{} // An unrelated or unsupported message must retain native behavior.
   };
   portHook=function(message,...args){inspectDownload(message);return originalPost.call(this,message,...args);};
   // Transferred ports can have a different realm's prototype. Bind only the
   // port explicitly handed to this page by its visible download sandbox.
   messageListener=event=>{
    if(event.origin!=='null'||!Array.from(document.querySelectorAll('iframe[sandbox~="allow-downloads"]')).some(frame=>frame.contentWindow===event.source))return;
    if(events.length<12)events.push({channel:'sandbox-handshake',ports:event.ports.length});
    for(const port of event.ports){
     const descriptor=Object.getOwnPropertyDescriptor(port,'postMessage'),native=port.postMessage===portHook?originalPost:port.postMessage;
     const hook=function(message,...args){inspectDownload(message);return native.call(this,message,...args);};
     port.postMessage=hook;
     portRestores.push(()=>{if(port.postMessage!==hook)return;if(descriptor)Object.defineProperty(port,'postMessage',descriptor);else delete port.postMessage;});
    }
   };
   if(typeof window!=='undefined')window.addEventListener('message',messageListener,true);
   if(portPrototype)portPrototype.postMessage=portHook;
   prototype.click=clickHook;prototype.dispatchEvent=dispatchHook;document.addEventListener('click',listener,true);
   timer=setTimeout(()=>done(Error('Gemini 完整尺寸图片下载超时；未使用缩略图替代')),45000);
   try{button.click();}catch(err){done(err);}
  });
  if(!/^image\/(png|jpeg|webp)$/.test(blob.type)||!blob.size||blob.size>32*1024*1024)throw Error('Gemini 原图格式或大小不支持');
  const bytes=new Uint8Array(await blob.arrayBuffer());let binary='';
  for(let i=0;i<bytes.length;i+=0x8000)binary+=String.fromCharCode.apply(null,bytes.subarray(i,i+0x8000));
  return {base64:btoa(binary),mime:blob.type};
 }catch(error){return {error:error.message,probe:error.downloadEvents?{downloadEvents:error.downloadEvents}:undefined};}
}
