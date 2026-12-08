import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp } from '../server.mjs';
test('device ownership, command acknowledgement, timeout recovery, and private dashboard',async()=>{
 const root=await mkdtemp(join(tmpdir(),'mm-test-'));let clock=100000;
 const p={status:async()=>({session:{status:'connected',sharing:true,profileId:'test'},sttReady:true}),models:async()=>[],transcribe:async()=> '测试语音',respond:async()=> '测试回复'};
 const app=await createApp({root,providers:p,uiPort:0,devicePort:0,now:()=>clock});
 const ui=`http://127.0.0.1:${app.ui.address().port}`,dev=`http://127.0.0.1:${app.device.address().port}`;
 try{
  assert.equal((await fetch(ui+'/api/status')).status,403);
  const {token}=await (await fetch(ui+'/bootstrap')).json();
  const req=(path,data,headers={})=>fetch(ui+'/api'+path,{method:data===undefined?'GET':'POST',headers:{'X-MiniMate-Token':token,'Content-Type':'application/json',...headers},body:data===undefined?undefined:JSON.stringify(data)});
  assert.equal((await req('/state',{state:'HAPPY'},{Origin:'https://evil.example'})).status,403);
  assert.equal((await fetch(dev+'/api/status')).status,404);
  assert.equal((await req('/devices',{id:'bogus'})).status,400);
  const pair=await (await req('/devices',{id:'MM-123456ABCDEF',name:'test'})).json();
  assert.equal((await (await req('/status')).json()).devices[0].wakeGreeting,'How can I help you, sir?');
  assert.equal((await req('/wake-name',{id:pair.id,name:'Peter',greeting:'a'.repeat(121)})).status,400);
  assert.equal((await req('/wake-name',{id:pair.id,name:'Peter',greeting:''})).status,200);
  assert.equal((await (await req('/status')).json()).devices[0].wakeGreeting,'');
  assert.equal(JSON.parse(await readFile(join(root,'.data/devices.json'),'utf8'))[pair.id].greeting.text,'');
  const poll=(secret=pair.token,applied='IDLE')=>fetch(dev+'/device/poll',{method:'POST',headers:{Authorization:'Bearer '+secret,'Content-Type':'application/json'},body:JSON.stringify({id:pair.id,applied})});
  assert.equal((await poll('wrong')).status,401);
  let st=await (await req('/status')).json();assert.equal(st.devices[0].online,false);
  await req('/state',{id:pair.id,state:'LISTENING'});
  assert.equal(await (await poll()).text(),'LISTENING');
  await poll(pair.token,'LISTENING');st=await (await req('/status')).json();assert.equal(st.devices[0].applied,'LISTENING');assert.equal(st.devices[0].online,true);
  let released=false;
  const playback=req('/state',{id:pair.id,state:'SPEAKING',waitForDisplay:true})
    .then(async response=>{released=true;return response.json();});
  while((await (await req('/status')).json()).devices[0].desired!=='SPEAKING')await new Promise(r=>setTimeout(r,5));
  clock++;
  assert.equal(await (await poll(pair.token,'THINKING')).text(),'SPEAKING');
  assert.equal(released,false);
  clock++;
  await poll(pair.token,'SPEAKING');
  assert.equal((await playback).displayConfirmed,true);
  assert.equal((await req('/state',{id:pair.id,state:'INVALID'})).status,400);
  clock+=13000;assert.equal(await (await poll()).text(),'IDLE');
  clock+=6000;st=await (await req('/status')).json();assert.equal(st.devices[0].online,false);
  assert.ok(!JSON.stringify(st).includes(pair.token));
  const saved=await readFile(join(root,'.data/devices.json'),'utf8');assert.ok(!saved.includes(pair.token));
  const pair2=await (await req('/devices',{id:pair.id,name:'again'})).json();assert.notEqual(pair.token,pair2.token);assert.equal((await poll()).status,401);
  assert.equal((await req('/reply',{model:'m',messages:[{role:'developer',content:'bad'}]})).status,400);
  const reply=await (await req('/reply',{model:'m',messages:[{role:'user',content:'hello'}]})).json();assert.equal(reply.text,'测试回复');
  const audio=await fetch(ui+'/api/transcribe',{method:'POST',headers:{'X-MiniMate-Token':token,'Content-Type':'audio/webm'},body:Buffer.alloc(200)});assert.equal((await audio.json()).text,'测试语音');
 }finally{await app.close();await rm(root,{recursive:true,force:true});}
});
test('concurrent requests rejected and Stop aborts a pending model call',async()=>{
 const root=await mkdtemp(join(tmpdir(),'mm-cancel-'));let started;
 const began=new Promise(r=>started=r);
 const app=await createApp({root,uiPort:0,devicePort:0,providers:{status:async()=>({session:{status:'connected',sharing:true,profileId:'test'}}),respond:async(_m,_v,signal)=>{started();await new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('Aborted','AbortError')),{once:true}));}}});
 try{
 const url=`http://127.0.0.1:${app.ui.address().port}`;
 const {token}=await(await fetch(url+'/bootstrap')).json();
 const post=(path,b)=>fetch(url+'/api'+path,{method:'POST',headers:{'X-MiniMate-Token':token,'Content-Type':'application/json'},body:JSON.stringify(b)});
 const input={model:'m',messages:[{role:'user',content:'test'}]};
 const pending=post('/reply',input);await began;
 assert.equal((await post('/reply',input)).status,409);
 assert.equal((await post('/stop',{})).status,200);
 assert.match((await(await pending).json()).error,/停止/);
 }finally{await app.close();await rm(root,{recursive:true,force:true});}
});
test('search preference and citation metadata survive the API boundary',async()=>{
 const root=await mkdtemp(join(tmpdir(),'mm-search-'));let enabled,effort;
 const result={text:'官方来源',searched:true,citations:[{url:'https://example.com',title:'Source',start_index:0,end_index:4}]};
 const app=await createApp({root,uiPort:0,devicePort:0,providers:{status:async()=>({session:{status:'connected',sharing:true,profileId:'test'}}),respond:async(_m,_v,_s,search,reasoning)=>{enabled=search;effort=reasoning;return result;}}});
 try{
 const url=`http://127.0.0.1:${app.ui.address().port}`;
 const {token}=await(await fetch(url+'/bootstrap')).json();
 const post=b=>fetch(url+'/api/reply',{method:'POST',headers:{'X-MiniMate-Token':token,'Content-Type':'application/json'},body:JSON.stringify({model:'m',messages:[{role:'user',content:'test'}],...b})});
 assert.deepEqual(await(await post({})).json(),result);assert.equal(enabled,true);assert.equal(effort,'low');
 await post({webSearch:false,reasoning:'medium'});assert.equal(enabled,false);assert.equal(effort,'medium');
 assert.equal((await post({reasoning:'high'})).status,400);
 assert.equal((await post({webSearch:'true'})).status,400);
 }finally{await app.close();await rm(root,{recursive:true,force:true});}
});
test('speech requires valid local requests and returns uncacheable WAV',async()=>{
 const root=await mkdtemp(join(tmpdir(),'mm-speech-'));let calls=0;
 const app=await createApp({root,uiPort:0,devicePort:0,providers:{speak:async(text,voice,speed,signal)=>{calls++;assert.equal(text,'Hello');assert.equal(voice,'bm_fable');assert.equal(speed,1);assert.ok(signal instanceof AbortSignal);return Buffer.from('RIFFtest');}}});
 try{
 const url=`http://127.0.0.1:${app.ui.address().port}`;
 const {token}=await(await fetch(url+'/bootstrap')).json();
 const post=(data,auth=token)=>fetch(url+'/api/speech',{method:'POST',headers:{'X-MiniMate-Token':auth,'Content-Type':'application/json'},body:JSON.stringify(data)});
 const data={text:'Hello',voice:'bm_fable',speed:1};
 assert.equal((await post(data,'wrong')).status,403);
 for(const bad of [{voice:'file:///tmp/test'},{speed:10},{text:''},{text:'x'.repeat(4001)}])assert.equal((await post({...data,...bad})).status,400);
 assert.equal(calls,0);const res=await post(data);assert.equal(res.status,200);assert.equal(res.headers.get('content-type'),'audio/wav');assert.equal(res.headers.get('cache-control'),'no-store');assert.equal(await res.text(),'RIFFtest');assert.equal(calls,1);
 }finally{await app.close();await rm(root,{recursive:true,force:true});}
});
test('streamed replies deliver deltas before completion and surface model errors',async()=>{
 const root=await mkdtemp(join(tmpdir(),'mm-stream-'));let release;
 const gate=new Promise(r=>release=r);
 const app=await createApp({root,uiPort:0,devicePort:0,providers:{status:async()=>({session:{status:'connected',sharing:true,profileId:'test'}}),respond:async(_m,m,_s,_w,_r,onDelta)=>{onDelta('First words');await gate;if(m.at(-1).content==='fail')throw new Error('test failure');return {text:'First words complete',searched:false,citations:[]};}}});
 try{
 const url=`http://127.0.0.1:${app.ui.address().port}`,{token}=await(await fetch(url+'/bootstrap')).json();
 const post=content=>fetch(url+'/api/reply',{method:'POST',headers:{'X-MiniMate-Token':token,'Content-Type':'application/json'},body:JSON.stringify({model:'m',messages:[{role:'user',content}],stream:true})});
 const res=await post('hello');assert.match(res.headers.get('content-type'),/ndjson/);const reader=res.body.getReader();
 const first=new TextDecoder().decode((await reader.read()).value);assert.match(first,/"type":"delta"/);assert.ok(!first.includes('"result"'));release();
 let remaining='';while(true){const {value,done}=await reader.read();if(done)break;remaining+=new TextDecoder().decode(value);}assert.match(remaining,/"type":"result"/);
 const failed=await(await post('fail')).text();assert.match(failed,/"type":"error"/);assert.ok(!failed.includes('"type":"result"'));
 }finally{release();await app.close();await rm(root,{recursive:true,force:true});}
});
