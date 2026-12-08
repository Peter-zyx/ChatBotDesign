// Run the existing conversation pipeline on the Mac without a browser or USB reader.
import {createInterface} from 'node:readline';
import {Readable} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';
import {createApp} from '../server.mjs';
import {createProviders} from '../providers.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const origin=process.env.MINIMATE_RUNNER_ORIGIN || 'http://127.0.0.1:8787';
const stop=new AbortController();
for(const event of ['SIGINT','SIGTERM'])process.once(event,()=>stop.abort());
let ownedServer,token;
async function request(route,data) {
  const res=await fetch(origin+route,{
    method:data===undefined?'GET':'POST',signal:stop.signal,
    headers:{'Content-Type':'application/json','X-MiniMate-Token':token || ''},
    body:data===undefined?undefined:JSON.stringify(data)
  });
  if(!res.ok)throw new Error((await res.json()).error || String(res.status));
  return res;
}
async function api(route,data){return (await request(route,data)).json();}
async function listen(id,followup,afterAudioId){
  const res=await request('/api/wake',{id,followup,afterAudioId,wifiOnly:true});
  const lines=createInterface({input:Readable.fromWeb(res.body)});
  for await(const line of lines){
    const e=JSON.parse(line);
    if(e.error)throw new Error(e.error);
    if(e.stage==='question')return e.text;
    console.log(e.stage,e.transport || '');
  }
  throw new Error('Wake stream ended unexpectedly');
}

try {
  try{token=(await api('/bootstrap')).token;}
  catch(e){
    if(process.env.MINIMATE_RUNNER_ORIGIN || e.cause?.code!=='ECONNREFUSED')throw e;
    ownedServer=await createApp({root,providers:await createProviders(root)});
    token=(await api('/bootstrap')).token;
  }
  const status=await api('/api/status');
  const id=process.argv[2] || (status.devices.length===1 && status.devices[0].id);
  if(!id || !status.devices.some(d=>d.id===id))throw new Error('Select a paired MiniMate by passing its device ID.');
  const owner=status.session?.profileId;
  if(process.env.MINIMATE_RUNNER_OWNER && process.env.MINIMATE_RUNNER_OWNER!==owner)throw new Error('Account changed');
  if(!status.session?.sharing || !owner)throw new Error('Connect your account on localhost:8787 first.');
  const model=(await api('/api/models')).models[0]?.slug;
  if(!model)throw new Error('No conversation model is available.');
  console.log('Wi-Fi conversation',id,model);
  let followup=false,afterAudioId=0,lastError='';
  while(!stop.signal.aborted){
    try{
      const status=await api('/api/status');
      if(status.session?.profileId!==owner || !status.session.sharing)break;
      const prefs=status.preferences;
      const question=await listen(id,followup,afterAudioId);
      followup=false;afterAudioId=0;lastError='';
      if(!question)continue;
      console.log('Transcribed',question);
      const answer=await api('/api/reply',{model:prefs?.model||model,reasoning:prefs?.reasoning||'low',webSearch:prefs?.webSearch!=='off',deviceId:id,messages:[{role:'user',content:question}],language:'en',profileId:owner});
      const spoken=answer.speechText || answer.text;
      console.log('Reply',spoken);
      const job=await api('/api/runner-speech',{deviceId:id,text:spoken,profileId:owner});
      if(job.output==='computer'){followup=/[?？]$/.test(spoken.trim());continue;}
      const deadline=Date.now()+125000;
      followup=/[?？][\s"'”’）)\]*_]*$/u.test(spoken.trim());
      for(;;){
        if(Date.now()>deadline)throw new Error('Playback timed out');
        await delay(250,undefined,{signal:stop.signal});
        const d=(await api('/api/status')).devices.find(d=>d.id===id);
        if(d?.audio?.id!==job.jobId || ['expired','error','cancelled'].includes(d.audio.status))throw new Error('Playback interrupted');
        if(d.audio.status==='done'){console.log('Playback confirmed',job.jobId);break;}
        if(followup && d.online && d.audio.status==='playing'){
          afterAudioId=job.jobId;break;
        }
      }
    }catch(e){
      followup=false;afterAudioId=0;
      if(stop.signal.aborted)break;
      if(lastError!==e.message)console.error(e.message);
      lastError=e.message;
      await delay(2000);
    }
  }
}finally{await ownedServer?.close();}
