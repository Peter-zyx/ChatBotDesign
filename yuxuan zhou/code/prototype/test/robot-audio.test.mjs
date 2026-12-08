import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApp} from '../server.mjs';
import {robotPCM,pcmCRC} from '../robot-audio.mjs';
function wav(){const b=Buffer.alloc(44+4800);b.write('RIFF');b.writeUInt32LE(b.length-8,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(24000,24);b.writeUInt32LE(48000,28);b.writeUInt16LE(2,32);b.writeUInt16LE(16,34);b.write('data',36);b.writeUInt32LE(4800,40);for(let i=44;i<b.length;i+=2)b.writeInt16LE(10000,i);return b;}
test('PCM preserves rate/sample count and bounds gain and format',()=>{
 assert.equal(pcmCRC(Buffer.from('123456789')),'cbf43926');
 const b=wav(),p=robotPCM(b);assert.equal(p.length,4800);assert.equal(p.readInt16LE(0),1200);assert.throws(()=>robotPCM(b,1));const bad=Buffer.from(b);bad.writeUInt32LE(16000,24);assert.throws(()=>robotPCM(bad));assert.throws(()=>robotPCM(b.subarray(0,50)));
});
test('robot jobs require ownership, acknowledge actual playback, cancel, expire and reject old firmware',async()=>{
 const root=await mkdtemp(join(tmpdir(),'mm-robot-'));let clock=100000;
 const app=await createApp({root,uiPort:0,devicePort:0,now:()=>clock,providers:{status:async()=>({}),speak:async()=>wav()}});
 try{
 const u=`http://127.0.0.1:${app.ui.address().port}`,d=`http://127.0.0.1:${app.device.address().port}`;
 const {token}=await(await fetch(u+'/bootstrap')).json();const post=(path,b)=>fetch(u+'/api'+path,{method:'POST',headers:{'X-MiniMate-Token':token,'Content-Type':'application/json'},body:JSON.stringify(b)});
 const pair=await(await post('/devices',{id:'MM-123456ABCDEF'})).json(),other=await(await post('/devices',{id:'MM-111111111111'})).json();
 const poll=(b={})=>fetch(d+'/device/poll',{method:'POST',headers:{Authorization:'Bearer '+pair.token,'Content-Type':'application/json'},body:JSON.stringify({id:pair.id,applied:'IDLE',protocol:2,...b})});
 const audio=(id,p=pair)=>fetch(d+'/device/audio/'+id,{headers:{Authorization:'Bearer '+p.token,'X-MiniMate-Device':p.id}});
 const status=async()=> (await(await fetch(u+'/api/status',{headers:{'X-MiniMate-Token':token}})).json()).devices.find(x=>x.id===pair.id);
 const speak=(extra={})=>post('/speech',{text:'Hello',voice:'bm_fable',speed:1,deviceId:pair.id,...extra});
 assert.equal((await speak()).status,409);await poll();const job=await(await speak({comparePCM:true})).json();assert.equal(job.output,'robot');assert.equal(job.durationMs,100);
 assert.equal(await(await poll()).text(),`THINKING|${job.jobId}`);assert.equal((await audio(job.jobId,other)).status,404);assert.equal((await audio(job.jobId,{id:pair.id,token:'bad'})).status,401);
 const download=await audio(job.jobId);const pcm=Buffer.from(await download.arrayBuffer());assert.equal(download.headers.get('x-audio-crc32'),pcmCRC(pcm));assert.equal(pcm.readInt16LE(0),1200);assert.deepEqual(Buffer.from(job.pcmBase64,'base64'),pcm);assert.equal(job.pcmCRC,pcmCRC(pcm));
 // A temporary network outage must retain the same unplayed job and identical PCM.
 clock+=15000;assert.equal((await status()).online,false);assert.equal((await status()).audio.status,'downloading');
 assert.match(await(await poll({audioId:job.jobId,audioStatus:'downloading'})).text(),new RegExp(`\\|${job.jobId}$`));
 assert.deepEqual(Buffer.from(await(await audio(job.jobId)).arrayBuffer()),pcm);
 await poll({audioId:job.jobId,audioStatus:'playing',applied:'SPEAKING'});assert.equal((await status()).audio.status,'playing');assert.equal((await speak()).status,409);
 await poll({audioId:job.jobId,audioStatus:'done'});assert.equal((await status()).audio.status,'done');assert.equal((await audio(job.jobId)).status,404);
 const second=await(await speak()).json();assert.equal(second.pcmBase64,undefined);await post('/stop',{id:pair.id});assert.equal(await(await poll({audioId:second.jobId,audioStatus:'playing'})).text(),'IDLE|0');assert.equal((await status()).audio.status,'cancelled');assert.equal((await audio(second.jobId)).status,404);
 await speak();clock+=121000;await poll();assert.equal((await status()).audio.status,'expired');
 await poll({protocol:1});assert.equal((await speak()).status,409);
 }finally{await app.close();await rm(root,{recursive:true,force:true});}
});
