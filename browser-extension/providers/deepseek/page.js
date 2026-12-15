// DOM-only DeepSeek adapter. Final answers are separate from ds-think-content.
// Negative optimistic user keys may change after reload; the accepted assistant
// key and exact prompt bind the result without replaying an uncertain send.
async function deepseekPageStep(op, job) {
 const all=(s,root=document)=>Array.from(root.querySelectorAll(s));
 const text=el=>el?.innerText||el?.textContent||'';
 const normal=s=>String(s||'').replace(/\s+/g,' ').trim();
 const visible=el=>!!el&&el.getBoundingClientRect().width>0&&!el.closest('[aria-hidden="true"]');
 const key=el=>el?.getAttribute('data-virtual-list-item-key')||'';
 const threadId=/^\/a\/chat\/s\/([a-f0-9-]{36})(?:\/|$)/.exec(location.pathname)?.[1]||'';
 const items=all('[data-virtual-list-item-key]').filter(el=>el.querySelector('[class~="ds-message"]'));
 const isUser=el=>!!el.querySelector('[class~="ds-message"][class~="d29f3d7d"]')
  ||(!!el.querySelector('[class~="ds-message"]')&&!el.querySelector('[class~="ds-assistant-message-main-content"],[class~="ds-markdown"],[class~="ds-think-content"]'));
 const user=items.filter(isUser).at(-1);
 const userIndex=items.indexOf(user), after=items.slice(userIndex+1);
 const response=after.length===1&&!isUser(after[0])?after[0]:null;
 const root=response?.querySelector('[class~="ds-assistant-message-main-content"]');
 const userText=text(user?.querySelector('[class~="ds-collapsible-text"]'));
 const responseId=/^[1-9]\d*$/.test(key(response))?key(response):'';
 const promptOwned=!!user&&!(job.baseline||[]).includes(key(user))&&normal(userText)===normal(job.text);
 const pinned=!!job.responseId&&job.responseId===responseId&&job.threadId===threadId;
 // Long replies virtualize the user row out of the DOM. A response key can
 // only be pinned after observing the new prompt, and is scoped to its thread.
 const owns=(promptOwned||pinned)&&(!job.responseId||job.responseId===responseId);
 const editors=all('textarea').filter(visible), editor=editors.length===1?editors[0]:null;
 const composer=editor?.closest('[class~="_77cefa5"],form,[role="region"]')||editor?.parentElement?.parentElement?.parentElement;
 const primary=composer?.querySelector('[role="button"][class~="ds-button--primary"],button[class~="ds-button--primary"]');
 const path=primary?.querySelector('svg path')?.getAttribute('d')||'';
 const primaryLabel=(primary?.getAttribute('aria-label')||text(primary)).trim();
 const stop=path.startsWith('M2 4.88')||/^(?:停止|中止|Stop)$/i.test(primaryLabel)?primary:null;
 const send=path.startsWith('M8.3125 0.980206')||/^(?:发送|Send)$/i.test(primaryLabel)?primary:null;
 const disabled=el=>!el||el.disabled||el.getAttribute('aria-disabled')==='true'||el.matches('[class~="ds-button--disabled"]');
 const attachments=composer?all('[class~="d5fa3d1b"][role="button"],[data-testid*="attachment" i][role="button"]',composer):[];
 const uploadError=attachments.some(el=>/上传失败|解析失败|不支持|upload failed/i.test(text(el)));
 // DeepSeek keeps spinner nodes after upload, hidden by an ancestor's opacity.
 // Require the overlay to disappear, not just a local thumbnail or send button.
 const uploading=attachments.length>0&&(disabled(primary)||attachments.some(el=>{
  const image=el.querySelector('img'),overlay=el.querySelector('[class~="fb3b3771"],[role="progressbar"],[aria-busy="true"]');
  return !image||!image.complete||!image.naturalWidth||!!overlay&&getComputedStyle(overlay).opacity!=='0';
 }));
 const failure=promptOwned?[text(user?.querySelector('[class~="_1ce76f5"],[role="alert"]')),text(user?.querySelector('[class~="_04f3d3b"]'))].filter(Boolean).join('；').trim():'';
 const completed=!!root&&!!response?.querySelector('[role="button"][aria-label="朗读"],[role="button"][aria-label="Read aloud"]');
 const info={visibility:document.visibilityState,threadId,turnId:promptOwned?key(user):job.turnId||'',responseId,userText,turns:items.map(key),owns,
  editor:!!editor,draft:editor?.value||'',attachments:attachments.length,uploading,uploadError,
  busy:!!stop,completed,loading:false,images:0,replyLength:owns?text(root).length:0,
  signature:owns?text(root):'',failure,
  login:!editor&&all('button,[role="button"]').some(el=>/^(登录|Log in|Sign in)$/i.test(text(el).trim()))};
 const probe=()=>({...info,draft:undefined,userText:undefined,signature:undefined,workerRevision:job.workerRevision,url:location.origin+location.pathname});
 const assertThread=()=>{if(location.origin!=='https://chat.deepseek.com'||job.threadId&&job.threadId!==threadId)throw Error('DeepSeek 会话与任务不一致；未执行操作');};
 const assertBaseline=()=>{assertThread();if(JSON.stringify(info.turns)!==JSON.stringify(job.baseline||[]))throw Error('DeepSeek 会话在准备时发生变化；本次未提交');};
 try {
  if(op==='inspect')return info;
  if(op==='stop'){assertThread();if(owns&&stop)stop.click();return {stopped:!stop};}
  if(op==='attach'){
   assertBaseline();if(!editor||normal(editor.value)||attachments.length)throw Error('DeepSeek 输入框已有草稿或附件；未重复上传');
   const input=composer?.querySelector('input[type="file"]');
   if(!input)throw Error('DeepSeek 图片上传控件未就绪');
   const transfer=new DataTransfer();
   for(const image of job.images){const bytes=Uint8Array.from(atob(image.base64),c=>c.charCodeAt(0));transfer.items.add(new File([bytes],image.name,{type:image.mime}));}
   input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));return {attached:true};
  }
  if(op==='fill'||op==='send'){
   assertBaseline();if(!editor||stop)throw Error('DeepSeek 输入框未就绪；本次未提交');
   if(normal(editor.value)&&normal(editor.value)!==normal(job.text))throw Error('DeepSeek 输入框已有其他草稿；本次未提交');
   if(attachments.length!==(job.images||[]).length||uploading||uploadError)throw Error('DeepSeek 参考图片尚未就绪；本次未提交');
   if(op==='fill'){
    editor.focus();Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(editor,job.text||' ');
    editor.dispatchEvent(new Event('input',{bubbles:true}));return {filled:normal(editor.value)===normal(job.text)};
   }
   if(normal(editor.value)!==normal(job.text)||!send||disabled(send))throw Error('DeepSeek 发送按钮或输入框内容未就绪；本次未提交');
   if(document.visibilityState==='hidden')throw Error('DeepSeek 任务页不可见；本次未提交');
   if(Number.isFinite(job.deadlineAt)&&Date.now()>=job.deadlineAt)throw Error('DeepSeek 任务已过期；本次未提交');
   send.click();return {clicked:true};
  }
  if(op==='read'){
   assertThread();if(!owns||!responseId)throw Error('无法确认 DeepSeek 本轮回复；未读取历史内容');
   if(stop||!completed||failure)throw Error('DeepSeek 回复尚未生成完成');
   const segments=[];let buffer='';
   const flush=()=>{if(buffer.trim())segments.push({type:'text',text:buffer.trim().replace(/\n{3,}/g,'\n\n')});buffer='';};
   const ignored=node=>node.matches('button,[role="button"],svg,[aria-hidden="true"],[class~="ds-think-content"]');
   const inline=node=>{
    if(node.nodeType===3)return node.nodeValue||'';
    if(node.nodeType!==1||ignored(node))return '';
    const children=()=>Array.from(node.childNodes).map(inline).join(''),tag=node.tagName.toLowerCase();
    if(tag==='br')return '\n';
    if(tag==='strong'||tag==='b')return '**'+children()+'**';
    if(tag==='em'||tag==='i')return '*'+children()+'*';
    if(tag==='code')return '`'+children()+'`';
    if(tag==='a'){const href=node.getAttribute('href')||'';return /^https?:\/\//i.test(href)?'['+children()+']('+href+')':children();}
    return children();
   };
   const visit=node=>{
    if(node.nodeType===3){buffer+=node.nodeValue||'';return;}
    if(node.nodeType!==1||ignored(node))return;
    const tag=node.tagName.toLowerCase();
    if(node.matches('[class~="md-code-block"]')||tag==='pre'){
     flush();const pre=tag==='pre'?node:node.querySelector('pre');
     const langLabel=text(node.querySelector('[class~="d813de27"],[class~="md-code-block-infostring"]')).trim()
      ||(/^language-([a-z0-9_+-]+)/i.exec(pre?.querySelector('code')?.className||'')?.[1]||'');
     segments.push({type:'code',language:langLabel,text:pre?.textContent||''});return;
    }
    if(tag==='table'){
     const rows=all('tr',node).map(row=>Array.from(row.children).filter(c=>['TH','TD'].includes(c.tagName)).map(c=>inline(c).trim().replace(/\|/g,'\\|').replace(/\n/g,'<br>')));
     if(rows.length)buffer+='\n\n'+[rows[0],rows[0].map(()=>'---'),...rows.slice(1)].map(r=>'| '+r.join(' | ')+' |').join('\n')+'\n\n';return;
    }
    if(/^h[1-6]$/.test(tag)){buffer+='\n\n'+'#'.repeat(Number(tag[1]))+' '+inline(node)+'\n\n';return;}
    if(tag==='li')buffer+='\n'+(node.parentElement.tagName==='OL'?(Array.from(node.parentElement.children).indexOf(node)+1)+'. ':'- ');
    const firstListParagraph=tag==='p'&&node.parentElement?.tagName==='LI'&&node.parentElement.children[0]===node;
    if(tag==='p'&&!firstListParagraph||tag==='blockquote')buffer+='\n\n'+(tag==='blockquote'?'> ':'');
    if(['strong','b','em','i','a','code','br'].includes(tag))buffer+=inline(node);
    else for(const child of node.childNodes)visit(child);
    if(['p','blockquote','ul','ol'].includes(tag))buffer+='\n\n';
   };
   visit(root);flush();if(!segments.length)throw Error('DeepSeek 网页未读取到本轮内容');
   return {threadId,turnId:info.turnId,segments,images:[],probe:probe()};
  }
  throw Error('未知 DeepSeek 页面操作');
 }catch(error){return {error:error.message,probe:probe()};}
}
