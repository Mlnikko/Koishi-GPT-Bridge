'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm'), path = require('node:path');
const { el, createDocument } = require('./helpers/dom.cjs');
const sources = name => fs.readFileSync(path.join(__dirname, '../browser-extension/library', name), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const file = id => ({ id: 'libfile_' + id, name: '同名.png' });
const namedFile = id => ({id:'libfile_'+id, name:id+'.png'});
const folder = id => ({ id: 'libdir_' + id, name: '文件夹', path: '/library/d/libdir_' + id });

// Only the current viewport is mounted. A new page appears at the old bottom.
function libraryFixture({ pages, stalled = false, uncheck = false, switchAway = false, owner = 'u', pagePath = '/library',
 view, listLabel = '列表视图', listDisabled = false, listDelay = 0, appendPages = false, singleDownloads = false,
 asyncCheck = false, toolbarDelay = 0, clearDelay = 0, settleTrash = false, pageHeight = 100,
 recordLink, onTrashPrompt, sendMessage, dialogText = '所选文件将移至回收站' }) {
 const document = createDocument(), main = el('main'), all = el('button', {role:'tab','aria-selected':'true'}, ['全部']);
 document.cookie = '';
 document.body.appendChild(el('script', {id:'client-bootstrap'}, [JSON.stringify({session:{user:{id:owner},account:{id:'account'}}})]));
 const events = new EventTarget();
 document.hidden = false;
 document.addEventListener = events.addEventListener.bind(events);
 document.removeEventListener = events.removeEventListener.bind(events);
 document.body.appendChild(main); main.isConnected = true;
 main.addEventListener = main.removeEventListener = () => {};
 main.clientHeight = 100;
 document.scrollingElement = main;
 const chosen = new Set(), calls = [], scrolls = [];
 const started = Date.now();
 let position = 0, available = 1, now = started, atEnd = 0;
 let switching = 0, busyButton, busyTicks = 0;
 const redraw = () => {
  main.childNodes = []; main.appendChild(all);
  if (view) {
   const list = el('button', {'aria-label':listLabel, 'aria-pressed':String(view === 'list')});
   list.disabled = listDisabled;
   list.click = () => {
    calls.push(['list']);
    switching = listDelay;
    if (!switching) view = 'list';
    redraw();
   };
   main.appendChild(list);
  }
  const visible = appendPages ? pages.slice(0, available).flat() : pages[Math.min(Math.floor(position / 100), pages.length - 1)];
  for (const [index,entry] of visible.entries()) {
   if (entry.site) {
    main.appendChild(el('div', {'data-library-item':'true'}, [el('a',{href:'https://example.com/'})]));
    continue;
   }
   const row = el('div', {'data-library-item':'','data-library-selection-id':entry.id});
   if (pageHeight !== 100) row.getBoundingClientRect = () => {
    const top = (entry.top ?? index * 50) - position;
    return {top, bottom:top + 50};
   };
   const content = view === 'list' ? el('div',{role:'row','aria-label':entry.name}) : row;
   if (content !== row) row.appendChild(content);
   if (entry.path) {
    const a = el('a', {href:'https://chatgpt.com' + entry.path,'aria-label':entry.name}); content.appendChild(a);
   } else if (view === 'list') {
    const link = el('a', {href:'https://chatgpt.com/space/file/'+entry.id,'aria-label':entry.name},[el('span',{},[entry.name.replace(/\.[^.]+$/,'')])]);
    content.appendChild(el('div',{role:'gridcell'},[el('span',{},[link]),el('span',{},[el('span',{},[entry.type || '图像']),el('span',{},['昨天'])])]));
   }
   const box = el('button', {role:'checkbox', 'aria-label':entry.boxLabel || '选择' + entry.name,'aria-checked':String(chosen.has(entry.id))});
   const commit = () => { if (!uncheck) chosen.add(entry.id); box.setAttribute('aria-checked', String(!uncheck)); redraw(); };
   box.click = () => asyncCheck ? queueMicrotask(commit) : commit();
   content.appendChild(box); main.appendChild(row);
  }
  if (available < pages.length || stalled) main.appendChild(view === 'list'
   ? el('div',{role:'status','aria-busy':'true'}) : el('div',{'data-masonry-item':'loading-0'}));
  if (!pages.some(p => p.length)) main.appendChild(el('p',{},['\n此文件夹为空\n']));
  if (chosen.size) {
   const bar = el('div',{role:'toolbar','aria-label':'所选项目的操作'},[el('span',{},['已选择 ' + chosen.size + ' 个'])]);
   const button = el('button',{},['下载']);
   if (toolbarDelay) { busyButton=button; busyTicks=toolbarDelay; button.disabled=true; }
   button.click = () => {
    assert.ok(!button.disabled);
    calls.push(['download',[...chosen]]);
    if (clearDelay) { busyButton=clear; busyTicks=clearDelay; clear.disabled=true; }
    if (!recordLink) return;
    for (const id of chosen) {
     const entry = pages.flat().find(item => item.id === id);
     const link = el('a',{download:entry.name});
     link.download = entry.name;
     Object.defineProperty(link,'href',{value:'https://chatgpt.com/file/'+id,writable:true});
     const event = new Event('click');
     Object.defineProperty(event,'target',{value:link});
     events.dispatchEvent(event);
     recordLink(link.href);
    }
   };
   if (!singleDownloads || chosen.size === 1) bar.appendChild(button);
   const clear = el('button',{},['清除选择']);
   clear.click = () => { assert.ok(!clear.disabled); chosen.clear(); redraw(); };
   const trash = el('button',{},['删除']);
   trash.click = () => {
    calls.push(['delete',[...chosen]]);
    const confirm = el('button',{},['删除']);
    confirm.click = () => {
     calls.push(['confirmTrash',[...chosen]]);
     if (!settleTrash) return;
     document.body.childNodes.pop();
     for (let i=0;i<pages.length;i++) pages[i]=pages[i].filter(item=>!chosen.has(item.id));
     chosen.clear(); redraw();
    };
    const dialog = document.body.appendChild(el('div',{role:'alertdialog'},[el('h2',{},['删除 '+chosen.size+' 个文件？']),el('p',{},[dialogText]),confirm]));
    onTrashPrompt?.(dialog);
   };
   bar.appendChild(clear); bar.appendChild(trash);
   main.appendChild(bar);
  }
 };
 Object.defineProperties(main, {
  scrollTop: {get:()=>position, set:value=>{scrolls.push(value);position=Math.max(0,Math.min(value,main.scrollHeight-main.clientHeight));redraw();}},
  scrollHeight: {get:()=>pageHeight * available},
 });
 redraw();
 const sandbox = vm.createContext({document, URL, chrome:{runtime:{sendMessage}}, location:{origin:'https://chatgpt.com',pathname:pagePath},
  getComputedStyle:()=>({overflowY:'auto'}),Date:{now:()=>now},setTimeout(callback, ms){
   now += ms;
   if (busyTicks && --busyTicks===0) busyButton.disabled=false;
   if (switching && --switching === 0) { view='list'; redraw(); }
   if (switchAway && atEnd === 2) {
    switchAway = false;
    document.hidden = true;
    events.dispatchEvent(new Event('visibilitychange'));
    queueMicrotask(callback);
    setImmediate(() => {
     now += 90000;
     document.hidden = false;
     events.dispatchEvent(new Event('visibilitychange'));
    });
    return;
   }
   assert.equal(document.hidden, false, 'pagination timers must pause in a hidden tab');
   if (position >= main.scrollHeight - main.clientHeight && available < pages.length && !stalled) {
    if (++atEnd >= (view === 'list' ? 9 : 4)) { available++; atEnd=0; redraw(); }
   }
   queueMicrotask(callback);
  }});
 vm.runInContext(sources('page.js'),sandbox);
 return { calls, scrolls, main, document, elapsed:()=>now-started, now:()=>now,
  run:async(action,ids=[],args={})=>plain(await sandbox.libraryPageAction({path:pagePath, owner:JSON.stringify([owner,'account']),action,ids,...args})) };
}

test('a ready batch of 20 React-style checkbox updates requires no timer or scroll',async()=>{
 const entries=Array.from({length:20},(_,i)=>file(String(i)));
 const f=libraryFixture({pages:[entries],view:'grid',asyncCheck:true});
 const scan=await f.run('scan',[],{imagesOnly:true,limit:20});
 const ids=entries.map(e=>e.id);
 assert.deepEqual(scan.files,entries);
 assert.deepEqual(await f.run('download',ids),{requested:20});
 assert.equal(f.elapsed(),0);
 assert.deepEqual(f.calls,[['list'],['download',ids]]);
 assert.deepEqual(f.scrolls,[]);
});

test('a reused tab only waits for the remaining download interval before clicking',async()=>{
 for(const remaining of [480,-200]){
  const f=libraryFixture({pages:[[file('a')]],view:'list',toolbarDelay:2});
  const result=await f.run('download',['libfile_a'],{downloadAfter:f.now()+remaining});
  assert.deepEqual(result,{requested:1});
  assert.equal(f.elapsed(),Math.max(100,remaining));
  assert.deepEqual(f.calls,[['download',['libfile_a']]]);
 }
});

test('briefly disabled download and clear controls keep the original tab and batch intact',async()=>{
 const f=libraryFixture({view:'list',pages:[[file('a'),file('b'),file('c')]],toolbarDelay:2,clearDelay:3});
 const ids=['libfile_a','libfile_b'];
 assert.deepEqual(await f.run('download',ids),{requested:2});
 const next=await f.run('scan',ids,{clearSelection:true,limit:1});
 assert.deepEqual(next.files,[file('c')]);
 assert.deepEqual(f.calls,[['download',ids]]);
 const busy=libraryFixture({view:'list',pages:[[file('a')]],clearDelay:500});
 await busy.run('download',[ids[0]]);
 assert.deepEqual(await busy.run('scan',ids,{clearSelection:true}),{reopen:true});
});

test('only contiguous mounted list rows are traversed in one jump, with a stable tail check',async()=>{
 const entries=Array.from({length:12},(_,i)=>file(String(i)));
 const compact=libraryFixture({view:'list',appendPages:true,pages:[entries],pageHeight:600});
 assert.deepEqual((await compact.run('scan',[],{limit:20})).files,entries);
 assert.equal(compact.scrolls.length,1);
 assert.ok(compact.elapsed()>=750);
 const gap=libraryFixture({view:'list',appendPages:true,pages:[[file('a'),file('b'),{...file('z'),top:550}]],pageHeight:600});
 assert.equal((await gap.run('scan')).done,true);
 assert.equal(gap.scrolls[0],75,'do not jump over a spacer');
});

test('library inventories late pages, nested folder paths and duplicate names by stable identity', async () => {
 const first = file('first'), next = file('next'), nested = folder('folder');
 const { run } = libraryFixture({ pages:[[first, nested], [first, next]] });
 const result = await run('scan');
 assert.deepEqual(result.files,[first,next]);
 assert.deepEqual(result.folders,[{name:nested.name,path:nested.path}]);
 assert.equal(result.done,true);
});

test('native bulk download uses exactly the selected IDs across recycled rows', async () => {
 const first = file('first'), next = file('next');
 const { run, calls } = libraryFixture({pages:[[first,folder('a')],[file('skip'),next]]});
 assert.deepEqual(await run('download',[first.id,next.id]),{requested:2});
 assert.deepEqual(calls,[['download',[first.id,next.id]]]);
});

test('a 90-second background pause mid-pagination resumes with a complete inventory', async () => {
 const pages = [[file('first')], [file('last')]];
 const {run} = libraryFixture({pages, switchAway:true});
 assert.deepEqual((await run('scan')).files, pages.flat());
});

test('a missing ID, an unconfirmed checkbox or unfinished pagination prevents bulk actions', async () => {
 const a=file('a');
 for (const options of [{ids:[a.id,'libfile_missing']},{ids:[a.id],uncheck:true},{ids:[a.id,'libfile_pending'],stalled:true}]) {
  const {run,calls}=libraryFixture({pages:[[a]],...options});
  assert.ok((await run('download',options.ids)).error);
  if (options.stalled) {
   const partial = await run('scan', [], {clearSelection:true});
   assert.deepEqual(partial.files,[a]);
   assert.match(partial.warning,/分页/);
   assert.match((await run('scan',[a.id])).error,/分页/);
  }
  assert.deepEqual(calls,[]);
 }
});

test('a full first batch returns before the next pagination request can finish',async()=>{
 const {run}=libraryFixture({pages:[[file('a'),file('b')],[file('later')]],stalled:true});
 const result=await run('scan',[],{limit:2});
 assert.deepEqual(result.files,[file('a'),file('b')]);
 assert.equal(result.done,false);
});

test('Space switches once, waits for list rows, skips sites and uses the file type outside the filename link', async () => {
 const image = {id:'libfile_a', name:'PDF.png', boxLabel:'选择', type:'图像'};
 const pdf = {id:'libfile_b', name:'Image.pdf', type:'PDF'};
 const noSuffix = {id:'libfile_c', name:'drawing',type:'Image'};
 const {run,calls,scrolls}=libraryFixture({pagePath:'/space',view:'grid',listDelay:3,appendPages:true,
  pages:[[{site:true},image,pdf],[noSuffix]]});
 await run('identity');
 assert.deepEqual(calls,[]);
 const scan=await run('scan',[],{offset:900,previousView:'grid',imagesOnly:true});
 assert.deepEqual(scan.files,[{id:image.id,name:image.name},{id:noSuffix.id,name:noSuffix.name}]);
 assert.equal(scan.view,'list');
 assert.equal(scan.start,0);
 assert.equal(scan.done,true);
 assert.ok(scan.offset > 0);
 scrolls.length=0;
 const ids=scan.files.map(f=>f.id);
 assert.deepEqual(await run('download',ids,{imagesOnly:true}),{requested:2});
 assert.deepEqual(calls,[['list'],['download',ids]]);
 assert.deepEqual(scrolls,[],'mounted list items need no second scroll');
});

test('list mode respects existing views, loading rows, foreground guards and exact folder links',async()=>{
 const sub={...folder('child'),path:'/space/d/libdir_child'};
 const {run,calls}=libraryFixture({pagePath:'/space',view:'list',pages:[[sub]],stalled:true});
 const scan=await run('scan');
 assert.deepEqual(scan.folders,[{name:sub.name,path:sub.path}]);
 assert.match(scan.warning,/分页/);
 assert.match((await run('check',['libfile_missing'])).error,/分页/);
 assert.deepEqual(calls,[]);
 const bad=libraryFixture({pagePath:'/space',view:'list',pages:[[{...sub,path:'/space/d/libdir_other'}]]});
 assert.match((await bad.run('scan')).error,/子目录/);
 const blocked=libraryFixture({pagePath:'/space',view:'grid',pages:[[file('a')]]});
 const input=el('input',{placeholder:'搜索'});input.value='narrowed';blocked.main.appendChild(input);
 assert.match((await blocked.run('scan')).error,/搜索/);
 assert.deepEqual(blocked.calls,[]);
});

test('list selection works across recycled rows and disabled controls fall back to filename filtering',async()=>{
 const picture={id:'libfile_pic',name:'photo.WEBP'};
 const pdf={id:'libfile_doc',name:'photo.png.pdf',type:'PDF'};
 const {run,calls}=libraryFixture({view:'grid',listLabel:'List view',pages:[[picture],[file('b')]]});
 const ids=[picture.id,'libfile_b'];
 assert.deepEqual(await run('download',ids,{imagesOnly:true}),{requested:2});
 assert.deepEqual(calls,[['list'],['download',ids]]);
 const fallback=libraryFixture({view:'grid',listDisabled:true,pages:[[picture,pdf]]});
 assert.deepEqual((await fallback.run('scan',[],{imagesOnly:true})).files,[picture]);
 assert.deepEqual(fallback.calls,[]);
 const changed=libraryFixture({view:'list',pages:[[pdf]]});
 assert.match((await changed.run('download',[pdf.id],{imagesOnly:true})).error,/文件类型/);
 assert.deepEqual(changed.calls,[]);
});

function exportFixture({hash='', store={}, contents, owner='u', failFolder, lostReply, singleDownloads=false, locked=false, switchAfterDownload=false, downloadState='complete', permission=true, dialogText,space=false,settleTrash=false, onUpdated, session={}, cleanup=false,
 downloads=[], beforeAction, onTrashPrompt, beforeVerify, searchFailure=false, downloadLimit=Infinity}={}) {
 if (cleanup) {
  const nonce=require('node:crypto').randomUUID();
  session.libraryTrashStart={nonce,at:Date.now()};
  hash='#images-trash='+nonce;
 }
 const nodes=new Map(), tabs=new Map(), calls=[], actions=[], searches=[];
 const node=()=>({children:[],renders:0,replaceChildren(){this.renders++;this.children=[];},prepend(child){this.children.unshift(child);},append(child){this.children.push(child);}});
 const html=sources('index.html');
 for (const [,id] of html.matchAll(/ id="([^"]+)"/g)) nodes.set(id,node());
 const nested=folder('nested');
 contents??=new Map([['/library',[[file('a'),nested]]],[nested.path,[[file('a'),file('b'),nested]]]]);
 const progress={id:77,windowId:9};
 const listeners = new Set();
 let next=100, active=progress, lastTask, currentOwner=owner;
 const location={hash,pathname:'/library/index.html'};
 let now=Date.now();
 const env=vm.createContext({crypto:require('node:crypto').webcrypto,URL,location,Date:{now:()=>now},
  setTimeout(callback,ms){return setImmediate(()=>{now+=ms;callback();});},clearTimeout:clearImmediate,
  document:{getElementById:id=>nodes.get(id),createElement:node},window:{addEventListener(){},confirm(){return true;}},
  libraryPageAction(){}, history:{replaceState(_state,_title,url){assert.equal(url,location.pathname);location.hash='';}},
  navigator:{locks:{request(name,opts,run){assert.equal(opts.ifAvailable,true);lastTask=run(locked?null:{});return lastTask;}}},
  chrome:{permissions:{request:async()=>permission,contains:async()=>typeof permission==='function'?permission():permission},
   runtime:{onMessage:{addListener:fn=>listeners.add(fn),removeListener:fn=>listeners.delete(fn)}},
   downloads:{async search({urlRegex,id}){
    searches.push({urlRegex,id});
    if(searchFailure)throw Error('query failed');
    return downloads.filter(item=>id!=null?item.id===id:new RegExp(urlRegex).test(item.url));
   }},storage:{session:{
    async get(key){return plain({[key]:session[key]});},async remove(key){delete session[key];}
   },local:{
   async get(key){return plain({[key]:store[key]});},async set(value){Object.assign(store,plain(value));}
  }},tabs:{
   onUpdated, async getCurrent(){return progress;},
   async create({url,openerTabId,windowId,active:foreground}){
    assert.equal(openerTabId,progress.id);assert.equal(windowId,progress.windowId);
    if(space)url=url.replace('/library','/space');
    const pagePath=new URL(url).pathname;
    const sendMessage=message=>new Promise((resolve,reject)=>{
     const sender={tab:{id:created.id},documentId:created.documentId,frameId:0};
     beforeVerify?.(message,sender);
     if(listeners.size!==1 || [...listeners][0](message,sender,resolve)!==true)reject(Error('no receiver'));
    });
    const fixture=libraryFixture({pages:contents.get(pagePath)??[[]],pagePath,view:space?'grid':undefined,owner:currentOwner,singleDownloads,dialogText,settleTrash,onTrashPrompt,sendMessage,recordLink:url=>{
     if(downloads.length<downloadLimit) downloads.push({id:downloads.length+1,url,state:downloadState,exists:true});
    }});
    const created={id:++next,documentId:'doc-'+next,url,fixture,pagePath,status:onUpdated?'loading':'complete',openerTabId,foreground};
    tabs.set(next,created);
    if(foreground)active=created;
    return created;
   },
   async get(id){return tabs.get(id);},async remove(id){tabs.delete(id);if(active.id===id)active=progress;},
   async query(){return [active];},async update(id){active=id===progress.id?progress:tabs.get(id);},
  },scripting:{async executeScript({target,args:[args]}){
   const tab=tabs.get(target.tabId);
   if(target.documentIds)assert.deepEqual(plain(target.documentIds),[tab.documentId]);
   calls.push(plain({tab:tab.id,foreground:tab.foreground,...args}));
   if(args.action==='scan' && tab.pagePath===failFolder)return [{result:{error:'分页失败',beforeClick:true},documentId:tab.documentId}];
   beforeAction?.(args,tab,owner=>{currentOwner=owner;});
   const before=tab.fixture.calls.length;
   const result=await tab.fixture.run(args.action,args.ids,args);
   actions.push(...tab.fixture.calls.slice(before));
   if (args.action==='download' && switchAfterDownload) active={id:1234};
   if(args.action==='download' && lostReply){lostReply=false;throw Error('标签页连接中断');}
   return [{result,documentId:tab.documentId}];
  }}}});
 vm.runInContext(sources('downloads.js'),env);
 vm.runInContext(sources('batches.js'),env);
 vm.runInContext(sources('export.js'),env);
 const state=()=>store['libraryBatches.v1.'+JSON.stringify([owner,'account'])];
 return {nodes,tabs,calls,actions,searches,downloads,location,state,active:()=>active.id,
  settle:async()=>{await vm.runInContext('task.catch(()=>{})',env);await new Promise(setImmediate);assert.equal(listeners.size,0);},
  click:id=>nodes.get(id).onclick(),
  setOwner:value=>{currentOwner=value;},status:()=>nodes.get('status').textContent};
}

test('tab completion wakes only the requested folder and removes the navigation listener',async()=>{
 const events=[];
 const onUpdated={
  addListener(fn) {
   const tab=[...run.tabs.values()].find(tab=>tab.status==='loading');
   fn(tab.id+1,{status:'complete'});
   fn(tab.id,{status:'loading'});
   events.push('ready');
   tab.status='complete';
   fn(tab.id,{status:'complete'});
  },
  removeListener(){events.push('removed');},
 };
 const run=exportFixture({hash:'#images',contents:new Map([['/library',[[file('a')]]]]),onUpdated});
 await run.settle();
 assert.deepEqual(events,['ready','removed']);
 assert.deepEqual(run.actions,[['download',['libfile_a']]]);
});

test('download verification requires exactly one completed and existing download per marker',async()=>{
 const items=[0,1].map(i=>({id:i,url:'https://chatgpt.com/d#batch-'+i,exists:true,state:'complete'}));
 for(const [responses,expected] of [
  [[items.map(d=>({...d,state:'in_progress'})),items],[0,1]],
  [[[items[0]], [items[0]]],null],
  [[[items[0],items[0]]],null],
  [[[items[0],{...items[1],exists:false}]],null],
  [[[items[0],{...items[1],state:'interrupted'}]],null],
 ]){
  let now=0,index=0;
  const env=vm.createContext({URL,Date:{now:()=>now},setTimeout(fn){now+=60000;queueMicrotask(fn);},
   chrome:{downloads:{search:async()=>responses[Math.min(index++,responses.length-1)]}}});
  vm.runInContext(sources('downloads.js'),env);
  assert.deepEqual(plain(await env.completedLibraryDownloads('batch',2)),expected);
 }
});

const contentsOf=(...files)=>new Map([['/library',[files]]]);
const actionNames=run=>run.actions.map(([a])=>a).filter(a=>a!=='list');
const previousBatches=(...batches)=>{
 const owner=JSON.stringify(['u','account']);
 return {['libraryBatches.v1.'+owner]:{owner,batches,imageFolders:[{path:'/library',done:true}],size:1}};
};
const oldBatch=(status,files,extra={})=>({id:'old',path:'/library',status,files,imagesOnly:true,...extra});

test('progress is read only on reload and lazy lists describe this run without secondary actions',async()=>{
 const html=sources('index.html');
 assert.doesNotMatch(html,/<select|<input|只导一批|连续导出|设置与记录/);
 const store={},contents=contentsOf(...Array.from({length:41},(_,i)=>namedFile(String(i))));
 const started=Date.now();
 const run=exportFixture({hash:'#images',store,contents});
 await run.settle();
 const list=run.nodes.get('batches');
 assert.equal(list.renders,1);
 assert.deepEqual(list.children.map(row=>row.children.length),[1,1,1,1,1]);
 const row=list.children[0];row.open=true;row.ontoggle();
 assert.equal(row.children[1].children[0].textContent,'40.png');
 assert.equal(row.ontoggle,null);
 assert.deepEqual(run.calls.filter(c=>c.action==='scan').map(c=>c.ids.length),[0,10,20,30,40]);
 const downloads=run.calls.filter(c=>c.action==='download');
 assert.deepEqual(downloads.map(c=>c.ids.length),[10,10,10,10,1]);
 assert.equal(downloads[0].downloadAfter,0);
 assert.ok(downloads.slice(1).every(c=>c.downloadAfter>=started+1100));
 assert.equal(new Set(run.calls.filter(c=>c.action==='scan').map(c=>c.tab)).size,1);
 assert.equal(run.searches.length,5);
 assert.match(run.status(),/41 张图片/);
 assert.match(run.status(),/原图已保留/);
 assert.equal(run.location.hash,'');
 const restored=exportFixture({store,contents});await restored.settle();
 assert.deepEqual(restored.actions,[]);
 assert.ok(restored.calls.every(c=>c.action==='identity'&&!c.foreground));
 assert.equal(restored.status(),run.status());
});

test('image export follows Space redirects and deduplicates nested folders and images across runs',async()=>{
 const sub={...folder('child'),path:'/space/d/libdir_child'};
 const pdf={id:'libfile_doc',name:'notes.pdf',type:'PDF'};
 const store={}, contents=new Map([['/space',[[sub,{site:true},pdf,file('one')]]],[sub.path,[[file('one'),file('two'),sub]]]]);
 const photos=exportFixture({hash:'#images',store,contents,space:true});await photos.settle();
 assert.deepEqual(photos.actions,[['list'],['download',['libfile_one']],['list'],['download',['libfile_two']]]);
 assert.equal(photos.state().batches[1].path,'/library/d/libdir_child');
 assert.match(photos.status(),/2 张图片/);
 const again=exportFixture({hash:'#images',store,contents,downloads:photos.downloads,space:true});await again.settle();
 assert.deepEqual(actionNames(again),[]);
 assert.match(again.status(),/已核实并跳过 2 张/);
});

test('one click recovers a legacy mixed batch by current IDs only and never executes the old pending selection',async()=>{
 const gone=namedFile('gone'), existing=namedFile('existing'), newer=namedFile('new'), pdf={id:'libfile_pdf',name:'image.png',type:'PDF'};
 const store=previousBatches(oldBatch('requested',[existing,pdf,gone],{imagesOnly:false}),oldBatch('ready',[pdf],{imagesOnly:false}));
 const sub={...folder('child'),path:'/space/d/libdir_child'};
 const contents=new Map([['/space',[[pdf,sub]]],[sub.path,[[existing,newer]]]]);
 const run=exportFixture({space:true,cleanup:true,store,contents,settleTrash:true});await run.settle();
 const ids=[existing.id,newer.id];
 assert.deepEqual(run.actions.filter(([a])=>a!=='list'),[['download',ids],['delete',ids],['confirmTrash',ids]]);
 assert.ok(run.calls.filter(c=>c.action==='delete').every(c=>c.imagesOnly && c.path===sub.path));
 assert.deepEqual(run.state().batches.at(-1).downloadIds,[1,2]);
 assert.equal(run.state().batches.at(-1).status,'absent');
 assert.equal(run.tabs.size,0);
 assert.match(run.status(),/已移至回收站 2 张/);
});

test('ordinary traced downloads can be verified later, including partial leftovers, without another download',async()=>{
 const store={}, downloads=[],a=namedFile('a'),b=namedFile('b'),c=namedFile('c');
 const initial=exportFixture({hash:'#images',store,downloads,contents:contentsOf(a,b)});await initial.settle();
 assert.equal(initial.state().batches[0].traced,true);
 assert.deepEqual(initial.state().batches[0].downloadIds,[1,2]);
 const again=exportFixture({cleanup:true,store,downloads,settleTrash:true,contents:contentsOf(b,c)});await again.settle();
 assert.deepEqual(again.actions,[['delete',[b.id]],['confirmTrash',[b.id]],['download',[c.id]],['delete',[c.id]],['confirmTrash',[c.id]]]);
 assert.match(again.status(),/已核实 1 张旧图/);
 assert.match(again.status(),/已移至回收站 2 张/);
});

test('a verified 20-image receipt still covers two smaller cleanup batches without downloading again',async()=>{
 const files=Array.from({length:20},(_,i)=>namedFile(String(i)));
 const downloads=files.map((_,i)=>({id:i+1,url:'https://chatgpt.com/file#previous-'+i,state:'complete',exists:true}));
 const store=previousBatches(oldBatch('saved',files,{marker:'previous',traced:true,downloadIds:downloads.map(d=>d.id)}));
 const run=exportFixture({cleanup:true,store,downloads,contents:contentsOf(...files),settleTrash:true});
 await run.settle();
 assert.deepEqual(actionNames(run),['delete','confirmTrash','delete','confirmTrash']);
 assert.deepEqual(run.actions.filter(([a])=>a==='delete').flatMap(([,ids])=>ids),files.map(file=>file.id));
 assert.match(run.status(),/已核实 20 张旧图/);
});

test('legacy verified download IDs authorize only current image rows, never stale IDs, names or manual saved flags',async()=>{
 for(const mode of ['ok','missing','stale','manual','ambiguous','unknown','active']){
  const file=namedFile('a');
  const previous=oldBatch('saved',[file],mode==='manual'?{}:{downloadIds:[8]});
  if(mode==='ambiguous')previous.traced=false;
  const store=previousBatches(previous);
  const downloads=[{id:8,state:mode==='active'?'in_progress':'complete',exists:mode!=='missing'}];
  const contents=contentsOf(mode==='stale'?{...file,name:'changed.png'}:file);
  const run=exportFixture({cleanup:true,store,downloads,contents,searchFailure:mode==='unknown',settleTrash:true});await run.settle();
  if(mode==='active'||mode==='unknown'){
   assert.deepEqual(run.actions,[]);
   assert.match(run.status(),/1 张未确认完成/);
  } else if(mode==='ok')assert.deepEqual(actionNames(run),['delete','confirmTrash']);
  else assert.deepEqual(actionNames(run),['download','delete','confirmTrash'],mode);
 }
});

test('without downloads permission old requests stay deduplicated and only new or failed images are requested',async()=>{
 const a=namedFile('a'),b=namedFile('b'),c=namedFile('c'),d=namedFile('d');
 const store=previousBatches(oldBatch('requested',[a]),oldBatch('uncertain',[b]),oldBatch('failed',[c]));
 const run=exportFixture({hash:'#images',store,contents:contentsOf(a,b,c,d),permission:false});await run.settle();
 assert.deepEqual(run.actions,[['download',[c.id,d.id]]]);
 assert.deepEqual(run.searches,[]);
 assert.match(run.status(),/跳过历史记录中的 2 张/);
});

test('declining history access still paces new downloads and cannot enable cleanup',async()=>{
 const files=Array.from({length:21},(_,i)=>namedFile(String(i)));
 const run=exportFixture({hash:'#images',contents:contentsOf(...files),permission:false});
 await run.settle();
 const requests=run.calls.filter(call=>call.action==='download');
 assert.deepEqual(requests.map(call=>call.ids.length),[10,10,1]);
 assert.ok(requests.slice(1).every(call=>call.downloadAfter>0 && !call.trace));
 assert.deepEqual(actionNames(run),['download','download','download']);
 assert.deepEqual(run.searches,[]);
 assert.match(run.status(),/已请求下载 21 张图片.*原图已保留/);
});

test('same names get distinct traces and approved cleanup, with a fresh document before each trash action',async()=>{
 const run=exportFixture({cleanup:true,contents:contentsOf(file('a'),file('b')),settleTrash:true});await run.settle();
 assert.deepEqual(actionNames(run),['download','delete','confirmTrash','download','delete','confirmTrash']);
 const callsFor=action=>run.calls.filter(c=>c.action===action);
 const dl=callsFor('download'),trash=callsFor('delete');
 assert.notEqual(dl[0].trace.marker,dl[1].trace.marker);
 assert.ok(dl.every((c,i)=>c.tab!==trash[i].tab && c.ids.length===1));
 assert.equal(run.tabs.size,0);
});

test('only a settled trash operation can reuse a tab for the next full batch',async()=>{
 const entries=Array.from({length:11},(_,i)=>namedFile(String(i)));
 const run=exportFixture({contents:new Map([['/space',[entries]]]),space:true,settleTrash:true,cleanup:true});await run.settle();
 const tabsFor=action=>run.calls.filter(c=>c.action===action).map(c=>c.tab);
 assert.deepEqual(tabsFor('download'),[101,102]);
 assert.ok(run.calls.filter(c=>c.action==='download').every(c=>c.downloadAfter===0));
 assert.deepEqual(tabsFor('delete'),[102,103]);
 assert.deepEqual(tabsFor('scan'),[101,102]);
 assert.equal(run.tabs.size,0);
});

test('unsettled trash is rechecked on another tab and never replayed in one run or counted as complete',async()=>{
 const downloads=[],store={},contents=contentsOf(namedFile('a'));
 const run=exportFixture({cleanup:true,contents,downloads,store});await run.settle();
 assert.deepEqual(actionNames(run),['download','delete','confirmTrash']);
 assert.equal(run.calls.at(-1).action,'check');
 assert.deepEqual(run.state().batches[0].remaining,['libfile_a']);
 assert.equal(run.tabs.size,1);
 assert.match(run.status(),/1 张未确认完成/);
 assert.doesNotMatch(run.status(),/已移至回收站/);
 const again=exportFixture({cleanup:true,store,contents,downloads,settleTrash:true});await again.settle();
 assert.deepEqual(actionNames(again),['delete','confirmTrash']);
});

test('unconfirmed, interrupted, and lost replies keep the originals and do not loop',async()=>{
 for(const options of [{downloadState:'interrupted'},{lostReply:true},{searchFailure:true}]){
  const store={},contents=contentsOf(namedFile('a'));
  const run=exportFixture({store,contents,cleanup:true,...options});await run.settle();
  assert.deepEqual(actionNames(run),['download']);
  assert.ok(run.state().batches[0].error);
  assert.ok(run.state().batches[0].marker);
  const restored=exportFixture({store,contents});await restored.settle();
  assert.deepEqual(restored.actions,[]);
 }
});

test('blocked downloads stop further batches, preserve originals and allow later verification',async()=>{
 const store={}, downloads=[], entries=Array.from({length:12},(_,i)=>namedFile(String(i)));
 const run=exportFixture({cleanup:true,store,downloads,contents:contentsOf(...entries),downloadLimit:1});
 await run.settle();
 assert.deepEqual(actionNames(run),['download']);
 assert.match(run.status(),/缺少 9 条下载记录.*保留.*多个文件/);
 const batch=run.state().batches[0];
 assert.equal(batch.status,'requested');
 assert.ok(!batch.downloadIds);
 // A late grant allows the original browser transfers to finish.
 for(let i=1;i<10;i++) downloads.push({id:i+1,url:'https://chatgpt.com/file#'+batch.marker+'-'+i,state:'complete',exists:true});
 const again=exportFixture({cleanup:true,store,downloads,contents:contentsOf(...entries),settleTrash:true});
 await again.settle();
 assert.deepEqual(actionNames(again),['delete','confirmTrash','download','delete','confirmTrash']);
 assert.deepEqual(again.actions[2][1],entries.slice(10).map(e=>e.id));
 assert.match(again.status(),/已移至回收站 12 张/);
});

test('a consumed, missing, expired, or unpermitted cleanup link cannot act on the library',async()=>{
 const hash='#images-trash=nonce',session={libraryTrashStart:{nonce:'nonce',at:Date.now()}};
 const run=exportFixture({hash,session,contents:contentsOf(namedFile('a')),settleTrash:true});await run.settle();
 assert.deepEqual(actionNames(run),['download','delete','confirmTrash']);
 assert.equal(session.libraryTrashStart,undefined);
 for (const options of [{session},{session:{libraryTrashStart:{nonce:'nonce',at:Date.now()-70000}}},{cleanup:true,permission:false},
  {session:{libraryTrashStart:{nonce:'another',at:Date.now()}}},{hash:'#images-trash'},{hash:'#export'}]){
  const blocked=exportFixture({hash,...options});await blocked.settle();
  assert.deepEqual(blocked.actions,[]);
  assert.deepEqual(blocked.calls,[]);
 }
});

test('a different owner or changed file identity blocks cleanup',async()=>{
 const run=exportFixture({cleanup:true,contents:contentsOf(namedFile('a')),beforeAction(args,tab,switchOwner){
  if(args.action==='download')switchOwner('other');
 }});
 await run.settle();
 assert.deepEqual(actionNames(run),['download']);
 assert.match(run.status(),/账号或工作区/);
 const f=libraryFixture({pages:[[namedFile('a')]],view:'list'});
 assert.match((await f.run('delete',['libfile_a'],{expectedNames:['old.png'],imagesOnly:true,trashNonce:'request'})).error,/文件名/);
 assert.deepEqual(f.calls,[]);
});

test('empty, locked or simply restored pages submit no downloads',async()=>{
 for(const opts of [{hash:'#images',contents:contentsOf()},{hash:'#images',locked:true},{}]){
  const run=exportFixture(opts);await run.settle();assert.deepEqual(run.actions,[]);
 }
});

test('unsupported bulk selection splits before dispatch and leaves no ambiguous parent batch',async()=>{
 const f=libraryFixture({view:'list',pages:[[file('a'),file('b')]],singleDownloads:true});
 assert.deepEqual(await f.run('download',['libfile_a','libfile_b']),{split:true});
 assert.equal(f.elapsed(),0);
 const run=exportFixture({contents:contentsOf(namedFile('a'),namedFile('b')),singleDownloads:true,hash:'#images'});
 await run.settle();assert.deepEqual(run.actions,[['download',['libfile_a']],['download',['libfile_b']]]);
 assert.deepEqual(run.state().batches.map(b=>b.status),['saved','saved']);
});

test('a failed subfolder allows siblings, preserves the error and resumes without reissuing known requests',async()=>{
 const bad=folder('bad'), good=folder('good'),store={};
 const contents=new Map([['/library',[[bad,good]]],[good.path,[[file('ok')]]],[bad.path,[[file('retry')]]]]);
 const run=exportFixture({contents,store,failFolder:bad.path,hash:'#images'});await run.settle();
 assert.deepEqual(run.actions,[['download',['libfile_ok']]]);
 assert.match(run.status(),/分页失败/);
 const restored=exportFixture({contents,store});await restored.settle();
 assert.match(restored.status(),/分页失败/);
 const again=exportFixture({contents,store,downloads:run.downloads,hash:'#images'});await again.settle();
 assert.deepEqual(again.actions,[['download',['libfile_retry']]]);
});

test('the progress page does not take focus away from an unrelated tab after download',async()=>{
 const run=exportFixture({contents:contentsOf(file('one')),switchAfterDownload:true,hash:'#images'});
 await run.settle();
 assert.equal(run.active(),1234);
 assert.equal(run.state().batches[0].status,'saved');
});

test('a permanent deletion dialog never receives automatic confirmation',async()=>{
 const run=exportFixture({cleanup:true,contents:contentsOf(namedFile('a')),dialogText:'所选文件将立即永久删除'});
 await run.settle();
 assert.deepEqual(actionNames(run),['download','delete']);
 assert.equal(run.state().batches[0].status,'deletePending');
 assert.match(run.status(),/检查 ChatGPT 页面/);
});

test('one click without trash also recovers old unverified images and never removes them',async()=>{
 const a=namedFile('a'), b=namedFile('b');
 const store=previousBatches(oldBatch('requested',[a]),oldBatch('uncertain',[b]));
 const contents=contentsOf(a,b);
 const run=exportFixture({hash:'#images',contents,store});await run.settle();
 assert.deepEqual(run.actions,[['download',[a.id,b.id]]]);
 assert.equal(run.state().batches.at(-1).status,'saved');
 const repeat=exportFixture({hash:'#images',contents,store,downloads:run.downloads});await repeat.settle();
 assert.deepEqual(repeat.actions,[]);
 assert.match(repeat.status(),/已核实并跳过 2 张/);
});

test('an externally removed download between scan and deletion invalidates cleanup',async()=>{
 const a=namedFile('a');
 const store=previousBatches(oldBatch('saved',[a],{downloadIds:[3]}));
 const downloads=[{id:3,state:'complete',exists:true}];
 const run=exportFixture({cleanup:true,contents:contentsOf(a),store,downloads,beforeAction(args,tab){
  if(tab.id===102 && args.action==='identity') downloads[0].exists=false;
 }});
 await run.settle();
 assert.deepEqual(run.actions,[]);
 assert.match(run.status(),/1 张未确认完成/);
 assert.equal(run.state().batches.at(-1).status,'unverified');
});

test('losing a local file during selection prevents even opening the trash dialog',async()=>{
 const downloads=[];
 const run=exportFixture({cleanup:true,contents:contentsOf(namedFile('a')),downloads,settleTrash:true,
  beforeAction(args,tab){
   if(args.action!=='delete')return;
   const box=tab.fixture.main.querySelector('[role="checkbox"]'),click=box.click;
   box.click=()=>{click();downloads[0].exists=false;};
  }});
 await run.settle();
 assert.deepEqual(actionNames(run),['download']);
 assert.equal(run.state().batches.at(-1).status,'unverified');
 assert.doesNotMatch(run.status(),/已确认保存|已移至回收站/);
});

test('the open trash dialog cannot use a missing or replaced record or revoked permission',async()=>{
 for(const loss of ['missing','changed','permission']){
  const a=namedFile('a'),downloads=[{id:3,state:'complete',exists:true,url:'https://chatgpt.com/file#previous-0'}];
  const store=previousBatches(oldBatch('saved',[a],{marker:'previous',downloadIds:[3]}));
  let permitted=true;
  const run=exportFixture({cleanup:true,store,downloads,contents:contentsOf(a),settleTrash:true,
   permission:()=>permitted,onTrashPrompt(){
    if(loss==='missing')downloads.pop();
    if(loss==='changed')downloads[0].id=4;
    if(loss==='permission')permitted=false;
   }});
  await run.settle();
  assert.deepEqual(actionNames(run),['delete'],loss);
  assert.equal(run.state().batches.at(-1).status,'unverified');
  assert.doesNotMatch(run.status(),/已核实|已移至回收站/);
 }
});

test('final trash verification requires a reply for this action and the original top-level document',async()=>{
 for(const change of ['closed','nonce','tab','document','frame']){
  let prompted=false;
  const run=exportFixture({cleanup:true,contents:contentsOf(namedFile('a')),settleTrash:true,
   onTrashPrompt(){prompted=true;},
   beforeVerify(message,sender){
    if(!prompted)return;
    if(change==='closed')throw Error('no receiver');
    if(change==='nonce')message.nonce='previous';
    if(change==='tab')sender.tab.id++;
    if(change==='document')sender.documentId='reloaded';
    if(change==='frame')sender.frameId=1;
   }});
  await run.settle();
  assert.deepEqual(actionNames(run),['download','delete'],change);
  assert.equal(run.state().batches[0].status,'unverified');
 }
});

test('the native dialog is checked again after the final download lookup',async()=>{
 let prompt;
 const run=exportFixture({cleanup:true,contents:contentsOf(namedFile('a')),settleTrash:true,
  onTrashPrompt(dialog){prompt=dialog;},
  beforeVerify(){
   if(prompt)prompt.querySelector('p').childNodes[0].nodeValue='所选文件将立即永久删除';
  }});
 await run.settle();
 assert.deepEqual(actionNames(run),['download','delete']);
 assert.equal(run.state().batches[0].status,'deletePending');
 assert.match(run.status(),/检查 ChatGPT 页面/);
});

test('switching workspaces during the final lookup stops the current and subsequent batches',async()=>{
 for(const missing of [false,true]){
  let prompted=false;
  const run=exportFixture({cleanup:true,contents:contentsOf(file('a'),file('b')),settleTrash:true,
   onTrashPrompt(){prompted=true;},
   beforeVerify(_message,sender){
    if(!prompted)return;
    run.tabs.get(sender.tab.id).fixture.document.cookie='_account=other';
    if(missing)run.downloads.pop();
   }});
  await run.settle();
  assert.deepEqual(actionNames(run),['download','delete']);
  assert.match(run.status(),/账号或工作区已切换/);
 }
});

test('pausing in the confirmation dialog completes only this verified batch',async()=>{
 const run=exportFixture({cleanup:true,contents:contentsOf(file('a'),file('b')),settleTrash:true,
  onTrashPrompt(){void run.click('pause');}});
 await run.settle();
 assert.deepEqual(actionNames(run),['download','delete','confirmTrash']);
 assert.equal(run.state().batches[0].status,'absent');
 assert.match(run.status(),/已暂停/);
});

test('an interrupted download cannot provide a stale link to another batch in the same tab',async()=>{
 const files=Array.from({length:11},(_,i)=>namedFile(String(i)));
 const run=exportFixture({hash:'#images',downloadState:'interrupted',contents:contentsOf(...files)});
 await run.settle();
 const tabs=run.calls.filter(c=>c.action==='download').map(c=>c.tab);
 assert.equal(new Set(tabs).size,2);
 assert.match(run.status(),/11 张未确认完成/);
 assert.deepEqual(actionNames(run),['download','download']);
});
