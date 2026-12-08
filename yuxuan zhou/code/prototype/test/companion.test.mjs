import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import https from 'node:https';
import {PNG} from 'pngjs';
import decodeQR from 'jsqr';
import {createApp} from '../server.mjs';

test('companion QR expiry, replay, profile binding, restart and revocation', async()=>{
  const root=await mkdtemp(join(tmpdir(),'minimate-pair-test-'));
  let clock=100000,owner='A',app;
  const options={root,uiPort:0,devicePort:0,now:()=>clock,providers:{
    status:async()=>({session:{status:'connected',sharing:Boolean(owner),profileId:owner}})}};
  async function web(path,body){
    const url='http://127.0.0.1:'+app.ui.address().port;
    const {token}=await(await fetch(url+'/bootstrap')).json();
    return fetch(url+'/api/'+path,{method:body?'POST':'GET',headers:{'X-MiniMate-Token':token},body:body?JSON.stringify(body):undefined});
  }
  async function invite(){
    const {image}=await(await web('phone-pair',{})).json();
    const png=PNG.sync.read(Buffer.from(image.split(',')[1],'base64'));
    return JSON.parse(decodeQR(new Uint8ClampedArray(png.data),png.width,png.height).data);
  }
  async function phone(ticket,path,body,token) {
    const {port}=new URL(ticket.origin);
    const ca=await readFile(join(root,'.data/companion/identity/cert'));
    return new Promise((resolve,reject)=>{
      const req=https.request({host:'127.0.0.1',port,path,ca,checkServerIdentity:(_host,cert)=>cert.fingerprint256.replaceAll(':','').toLowerCase()===ticket.pin?undefined:new Error('Fingerprint mismatch'),
        method:body?'POST':'GET',headers:token?{Authorization:'Bearer '+token}:{}},res=>{
        let data='';res.setEncoding('utf8');res.on('data',chunk=>data+=chunk);
        res.on('end',()=>resolve({status:res.statusCode,...JSON.parse(data)}));
      });
      req.on('error',reject);req.end(body?JSON.stringify(body):undefined);
    });
  }
  try{
    app=await createApp(options);
    let ticket=await invite();
    clock+=120000;
    assert.equal((await phone(ticket,'/pair',{code:ticket.code})).status,403);
    ticket=await invite();
    const {token,status}=await phone(ticket,'/pair',{code:ticket.code});
    assert.equal(status,200);
    assert.equal((await phone(ticket,'/pair',{code:ticket.code})).status,403);
    assert.equal((await phone(ticket,'/snapshot')).status,401);
    assert.equal((await phone(ticket,'/snapshot',null,token)).status,200);
    const edit=(key,value)=>phone(ticket,'/command',{action:'preference',key,value},token);
    assert.equal((await edit('reasoning','medium')).status,200);
    assert.equal((await edit('robotVolume','9')).status,400);
    assert.equal((await(await web('status')).json()).preferences.reasoning,'medium');
    owner='B';assert.equal((await(await web('status')).json()).preferences.reasoning,'low');
    assert.equal((await phone(ticket,'/snapshot',null,token)).status,403);
    owner='';assert.equal((await phone(ticket,'/snapshot',null,token)).status,403);
    owner='A';
    await app.close();app=await createApp(options);
    const next=await invite();assert.equal(next.pin,ticket.pin);
    assert.equal((await phone(next,'/snapshot',null,token)).preferences.reasoning,'medium');
    const [{id}]=(await(await web('phones')).json()).phones;
    await web('phones',{id});
    assert.equal((await phone(next,'/snapshot',null,token)).status,401);
  }finally{await app?.close();await rm(root,{recursive:true,force:true});}
});
