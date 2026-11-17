'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),net=require('node:net');
const {validate}=require('../scripts/validate-gemini-live.cjs');
test('a second live validator cannot overwrite a running acceptance report or reuse its heartbeat',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'gemini-validator-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const report=path.join(root,'validation.json');fs.writeFileSync(report,'existing evidence');
 const server=net.createServer();await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>server.close());
 await assert.rejects(validate({root,port:server.address().port}),err=>err.code==='EADDRINUSE');
 assert.equal(fs.readFileSync(report,'utf8'),'existing evidence');assert.deepEqual(fs.readdirSync(root),['validation.json']);
});
test('invalid live acceptance ports fail before creating state',async()=>{
 await assert.rejects(validate({root:'/not-created-by-test',port:NaN}),/端口/);
});
test('model switching acceptance requires an explicit website model before creating state',async()=>{
 await assert.rejects(validate({root:'/not-created-by-test',settingsOnly:true}),/GEMINI_MODEL/);
});
