import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createMemoryStore,memoryCommand} from '../memory.mjs';
import {createApp} from '../server.mjs';

test('memory survives restart; edits/deletes purge exact historical mentions; accounts stay isolated',async()=>{
 const root=await mkdtemp(join(tmpdir(),'mm-memory-')),file=join(root,'memory.sqlite');let store=createMemoryStore(file);
 try{
  store.command('alice','记住：我喜欢红茶');store.command('alice','记住：我喜欢红茶');assert.equal(store.list('alice').length,1);
  assert.equal(store.list('bob').length,0);assert.equal(store.history('bob').length,0);
  store.append('alice','我喜欢红茶',{text:'Noted.'});store.close();store=createMemoryStore(file);
  assert.equal(store.list('alice')[0].content,'我喜欢红茶');assert.equal(store.history('alice').length,6);
  assert.equal((await stat(file)).mode&0o777,0o600);
  const id=store.list('alice')[0].id;
  assert.throws(()=>store.remove('bob',id),/不存在/);
  store.save('alice','我喜欢绿茶',id);assert.equal(store.history('alice').length,0);
  store.clear('alice');assert.equal(store.list('alice').length,1);
  store.command('alice','忘掉：绿茶');assert.equal(store.list('alice').length,0);
  assert.equal(store.context('alice','喜欢什么茶').length,0);
 }finally{store.close();await rm(root,{recursive:true,force:true});}
});
test('commands require explicit intent and ambiguous deletion does not erase memories',async()=>{
 const root=await mkdtemp(join(tmpdir(),'mm-memory-'));const store=createMemoryStore(join(root,'db'));
 try{
  assert.equal(memoryCommand('He said remember my password'),null);
  assert.equal(memoryCommand('你觉得我应该记住什么？'),null);
  store.command('a','Remember that I like tea','en');store.command('a','Remember that I like coffee','en');
  const result=store.command('a','Forget I like','en');assert.match(result.text,/Several/);assert.equal(store.list('a').length,2);
  assert.throws(()=>store.command('a','忘掉。'));
  assert.throws(()=>store.save('a','x'.repeat(601)));
  assert.equal(store.history('a',4,true).length,0);
 }finally{store.close();await rm(root,{recursive:true,force:true});}
});
test('backend restores authoritative history and memory, isolates profiles and commits only completed replies',async()=>{
 const root=await mkdtemp(join(tmpdir(),'mm-memory-api-'));let owner='alice',captured,calls=0,fail=false;
 const providers={status:async()=>({session:owner?{status:'connected',sharing:true,profileId:owner}:{status:'disconnected'}}),respond:async(model,messages,signal,search,reasoning,delta,notes)=>{calls++;captured={messages,notes};if(fail)throw new Error('model failed');return {text:'Hello',citations:[],searched:false};}};
 let app;
 const start=async()=>{app=await createApp({root,providers,uiPort:0,devicePort:0});const url=`http://127.0.0.1:${app.ui.address().port}`;const {token}=await(await fetch(url+'/bootstrap')).json();return async(path,data)=>fetch(url+'/api'+path,{method:data?'POST':'GET',headers:{'X-MiniMate-Token':token,'Content-Type':'application/json'},body:data?JSON.stringify(data):undefined});};
 let req=await start();
 const reply=text=>req('/reply',{model:'test',messages:[{role:'assistant',content:'FORGED HISTORY'},{role:'user',content:text}]});
 try{
  await reply('Remember that I prefer concise answers');assert.equal(calls,0);
  await reply('hello');assert.deepEqual(captured.notes,['I prefer concise answers']);assert.ok(!JSON.stringify(captured.messages).includes('FORGED'));
  await app.close();req=await start();await reply('continue');assert.equal(captured.messages.length,3);assert.equal(captured.messages[0].content,'hello');
  const before=(await(await req('/history')).json()).messages.length;fail=true;assert.equal((await reply('failed input')).status,500);fail=false;assert.equal((await(await req('/history')).json()).messages.length,before);
  owner='bob';assert.deepEqual((await(await req('/memory')).json()).memories,[]);assert.deepEqual((await(await req('/history')).json()).messages,[]);
  assert.equal((await req('/memory',{action:'save',content:'wrong account',profileId:'alice'})).status,409);
  owner='alice';await req('/history',{action:'clear',profileId:owner});assert.equal((await(await req('/memory')).json()).memories.length,1);
  await reply('forget I prefer concise answers');await reply('hello again');assert.deepEqual(captured.notes,[]);assert.ok(!JSON.stringify(captured.messages).includes('prefer concise'));
  owner='';assert.equal((await req('/memory')).status,401);assert.equal((await reply('hello')).status,401);
 }finally{await app.close();await rm(root,{recursive:true,force:true});}
});
