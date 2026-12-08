import {createApp} from '../server.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import http from 'node:http';

const root=await mkdtemp(join(tmpdir(),'minimate-ios-'));
const session={status:'connected',sharing:true,profileId:'fixture-owner'};
const wav=Buffer.alloc(44+4800);
wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);
wav.writeUInt32LE(24000,24);wav.writeUInt32LE(48000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(4800,40);
let lastReply,lastVoice;
const app=await createApp({root,uiPort:0,devicePort:0,mobilePort:0,providers:{
  status:async()=>({session}),models:async()=>[{slug:'test',displayName:'Fixture'}],respond:async(model,input,signal,search,reasoning)=>{lastReply={model,search,reasoning};return {text:'Fixture reply'};},speak:async(text,voice,speed)=>{lastVoice={voice,speed};return wav;}
}});
const ui='http://127.0.0.1:'+app.ui.address().port, dev='http://127.0.0.1:'+app.device.address().port;
const {token}=await(await fetch(ui+'/bootstrap')).json();
async function api(path,data){const r=await fetch(ui+'/api/'+path,{method:data?'POST':'GET',headers:{'Content-Type':'application/json','X-MiniMate-Token':token},body:data?JSON.stringify(data):undefined});if(!r.ok)throw Error('fixture '+r.status);return r.json();}
const board=await api('devices',{id:'MM-000000000123',name:'Test robot'});
let applied='IDLE',audioStatus='idle',audioId=0;
async function heartbeat(){const r=await fetch(dev+'/device/poll',{method:'POST',headers:{Authorization:'Bearer '+board.token},body:JSON.stringify({id:board.id,protocol:2,applied,audioStatus,audioId})});const [face,id]= (await r.text()).split('|');audioId=Number(id);audioStatus=audioId?'playing':'idle';applied=audioId?'SPEAKING':face;}
await heartbeat();const timer=setInterval(heartbeat,350);
await api('reply',{model:'test',messages:[{role:'user',content:'Desktop seed'}]});
const control=http.createServer(async(req,res)=>{
 try{
 if(req.url==='/invite')res.end(JSON.stringify(await api('phone-pair',{})));
 else if(req.url==='/webSettings')res.end(JSON.stringify((await api('status')).preferences));
 else if(req.url==='/webChange')res.end(JSON.stringify(await api('settings',{action:'preference',key:'webSearch',value:'off',profileId:'fixture-owner'})));
 else if(req.url==='/usedSettings')res.end(JSON.stringify({...lastReply,...lastVoice}));
 else if(req.url==='/webHistory')res.end(JSON.stringify(await api('history')));
 else if(req.url==='/webReply')res.end(JSON.stringify(await api('reply',{model:'test',messages:[{role:'user',content:'Desktop update'}]})));
 else if(req.url==='/halt'){clearInterval(timer);await app.close();res.end('ok');control.close();await rm(root,{recursive:true,force:true});}
 else {res.writeHead(404);res.end();}
 }catch(e){res.writeHead(500);res.end(e.message);}
});
control.listen(18946,'127.0.0.1',()=>console.log('Fixture ready '+ui));
process.on('SIGTERM',async()=>{clearInterval(timer);control.close();await rm(root,{recursive:true,force:true});process.exit(0);});
