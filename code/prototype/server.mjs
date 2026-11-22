import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import { createMemoryStore } from './memory.mjs';
import { robotPCM, pcmCRC, encodeRobotMP3 } from './robot-audio.mjs';
import http from 'node:http';
import { readFile, writeFile, mkdir, rename, access, mkdtemp, rm } from 'node:fs/promises';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProviders } from './providers.mjs';
const ROOT = dirname(fileURLToPath(import.meta.url));
const defaultGreeting='How can I help you, sir?';
async function prepareGreeting(root,providers,settings,signal){
  if(!settings.text)return '';
  const dir=join(root,'.data/greetings');
  const file=join(dir,hash(JSON.stringify(settings))+'.pcm');
  try{await access(file);return file;}catch(e){if(e.code!=='ENOENT')throw e;}
  await mkdir(dir,{recursive:true,mode:0o700});
  const temp=await mkdtemp(join(dir,'prepare-'));
  try{
    let wav;
    if(/[\u3400-\u9fff]/u.test(settings.text)){
      const input=join(temp,'text'),aiff=join(temp,'voice.aiff'),output=join(temp,'voice.wav');
      await writeFile(input,settings.text,{mode:0o600});
      await promisify(execFile)('/usr/bin/say',['-v','Tingting','-o',aiff,'-f',input],{signal});
      await promisify(execFile)('/opt/homebrew/bin/ffmpeg',['-loglevel','error','-i',aiff,'-ar','24000','-ac','1','-c:a','pcm_s16le',output],{signal});
      wav=await readFile(output);
    }else wav=await providers.speak(settings.text,settings.voice,settings.speed,signal);
    const pcm=robotPCM(wav,settings.volume);
    if(pcm.length>12*48000)throw fail('唤醒应答最多 12 秒，请缩短文字。');
    await writeFile(join(temp,'pcm'),pcm,{mode:0o600});
    await rename(join(temp,'pcm'),file);return file;
  }finally{await rm(temp,{recursive:true,force:true});}
}
const greetingFor=d=>d.greeting ?? {text:defaultGreeting,voice:'bm_fable',speed:1,volume:.25};
const states = new Set(['IDLE','CURIOUS','LISTENING','THINKING','SPEAKING','HAPPY','SLEEP','OFFLINE']);
const hash = v => createHash('sha256').update(v).digest('hex');
const equal = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const json = (res, data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(data)); };
async function body(req, max = 16384) {
  const chunks = []; let size = 0;
  for await (const c of req) { size += c.length; if (size > max) throw fail('请求太大。', 413); chunks.push(c); }
  return Buffer.concat(chunks);
}
async function object(req) { try { const v = JSON.parse((await body(req)).toString()); if (!v || Array.isArray(v) || typeof v !== 'object') throw 0; return v; } catch(e) { if (e.status) throw e; throw fail('请求格式错误。'); } }
export async function createApp({ root = ROOT, providers, uiPort = 8787, devicePort = 8788, now = Date.now } = {}) {
  await mkdir(join(root, '.data'), { recursive: true, mode: 0o700 });
  const memories = createMemoryStore(join(root, '.data/memory.sqlite'));
  async function account() {
    const session=(await providers.status()).session;
    if(session?.status!=='connected'||!session.sharing||typeof session.profileId!=='string'||!session.profileId)throw fail('请先连接并授权 ChatGPT 账户。',401);
    return session.profileId;
  }
  const file = join(root, '.data/devices.json');
  let devices = {}, saveQueue = Promise.resolve(), busy = false, activeAbort;
  try { const saved = JSON.parse(await readFile(file, 'utf8')); for (const [id, d] of Object.entries(saved)) devices[id] = { ...d, lastSeen: 0, applied: 'OFFLINE', desired: 'IDLE', lease: 0 }; }
  catch (e) { if (e.code !== 'ENOENT') throw new Error('设备存储损坏，请先检查 .data/devices.json，未覆盖原文件。'); }
  const save = () => {
    const snapshot = JSON.stringify(Object.fromEntries(Object.entries(devices).map(([id, d]) => [id, { name: d.name, wakeName:d.wakeName || 'Jarvis', greeting:greetingFor(d), tokenHash: d.tokenHash }])));
    saveQueue = saveQueue.then(async () => { await writeFile(file + '.tmp', snapshot, { mode: 0o600 }); await rename(file + '.tmp', file); });
    return saveQueue;
  };
  const audioJobs=new Map();let audioSequence=randomBytes(4).readUInt32LE(0)>>>1;
  const cancelAudio=(id,status='cancelled')=>{const job=audioJobs.get(id);if(job){job.status=status;job.payload=null;}};
  const currentAudio=id=>{const job=audioJobs.get(id);if(job && now()>job.expires && !['done','cancelled','error','expired'].includes(job.status))cancelAudio(id,'expired');return job;};
  const csrf = randomBytes(24).toString('hex');
  const getDevice = id => { if (typeof id !== 'string' || !devices[id]) throw fail('请先关联设备。', 404); return devices[id]; };
  const setState = (id, state) => { if (!id) return; const d = getDevice(id); if (!states.has(state)) throw fail('未知表情。'); d.desired = state; d.lease = now() + 12000; };
  const visibleDevices = () => Object.entries(devices).map(([id, d]) => ({ id, name: d.name, wakeName:d.wakeName || 'Jarvis', wakeGreeting:greetingFor(d).text, online: now() - d.lastSeen < 5000, lastSeen: d.lastSeen, applied: d.applied, desired: d.lease > now() ? d.desired : 'IDLE', audioCapable:d.audioCapable===true, audio:(()=>{const j=currentAudio(id);return j?{id:j.id,status:j.status,durationMs:j.durationMs}:null;})() }));
  const hosts = () => Object.values(networkInterfaces()).flat().filter(v => v && v.family === 'IPv4' && !v.internal).map(v => `http://${v.address}:${device.address()?.port || devicePort}`);
  function secureUI(req) {
    const host = req.headers.host;
    if (!/^localhost:\d+$/.test(host || '') && !/^127\.0\.0\.1:\d+$/.test(host || '')) throw fail('仅允许从这台电脑打开。', 403);
    if (req.headers.origin && req.headers.origin !== `http://${host}`) throw fail('来源不匹配。', 403);
    if (req.headers['sec-fetch-site'] === 'cross-site') throw fail('来源不匹配。', 403);
    if (req.url.startsWith('/api/') && req.headers['x-minimate-token'] !== csrf) throw fail('请刷新网页后重试。', 403);
  }
  const ui = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      secureUI(req);
      const path = new URL(req.url, 'http://localhost').pathname;
      if (req.method === 'GET' && ['/','/app.js','/i18n.js','/memory-ui.js','/face.js','/style.css','/bootstrap'].includes(path)) {
        if (path === '/bootstrap') return json(res, { token: csrf });
        const ext = path === '/' ? 'index.html' : path.slice(1);
        res.setHeader('Content-Type', ext.endsWith('.js') ? 'text/javascript' : ext.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        return res.end(await readFile(join(ROOT, 'public', ext)));
      }
      if (req.method === 'GET' && path === '/api/status') return json(res, { ...await providers.status(), devices: visibleDevices(), hosts: hosts(), busy });
      if (path === '/api/memory' || path === '/api/history') {
        const owner=await account();
        if(req.method==='GET') return json(res,path==='/api/memory'?{memories:memories.list(owner),profileId:owner}:{messages:memories.history(owner),profileId:owner});
        if(req.method!=='POST')throw fail('Not found',404);
        if(busy)throw fail('请先停止当前对话。',409);
        const b=await object(req);
        if(busy)throw fail('请先停止当前对话。',409);
        if(await account()!==owner || b.profileId!==owner)throw fail('账户已改变，请重新发送。',409);
        if(path==='/api/history') {if(b.action!=='clear')throw fail('操作无效。');memories.clear(owner);}
        else if(b.action==='save')memories.save(owner,b.content,b.id);
        else if(b.action==='delete')memories.remove(owner,b.id);
        else throw fail('操作无效。');
        return json(res,{ok:true});
      }
      if (req.method === 'GET' && path === '/api/models') return json(res, { models: await providers.models() });
      if (req.method === 'POST' && path === '/api/login') { if(busy)throw fail('请先停止当前对话。',409); const b = await object(req); providers.login(b.reconsent === true); return json(res, { ok: true }); }
      if (req.method === 'POST' && path === '/api/cancel-login') { providers.cancelLogin(); return json(res, { ok: true }); }
      if (req.method === 'POST' && path === '/api/logout') { if (busy) throw fail('请先停止当前对话。',409); await providers.logout(); return json(res,{ok:true}); }
      if (req.method === 'POST' && path === '/api/devices') {
        const b = await object(req);
        if (typeof b.id !== 'string' || !/^MM-[A-F0-9]{12}$/.test(b.id)) throw fail('设备标识无效。请先安装 Wi-Fi 固件并识别。');
        if (Object.keys(devices).length >= 16 && !devices[b.id]) throw fail('设备数已达上限。');
        cancelAudio(b.id);
        const token = randomBytes(32).toString('hex');
        devices[b.id] = { name: String(b.name || 'MiniMate').slice(0,40), tokenHash: hash(token), desired:'IDLE', applied:'OFFLINE', lastSeen:0, lease:0 };
        await save(); return json(res, { id: b.id, token });
      }
      if (req.method === 'POST' && path === '/api/wake-name') {
        const {id,name,greeting,voice,speed,volume}=await object(req), d=getDevice(id);
        if(typeof name!=='string'||!/^[a-z]+(?:[ '-][a-z]+)*$/i.test(name)||name.length>30)throw fail('请输入 1–30 个字符的英文名字。');
        if(busy)throw fail('请先停止当前任务。',409);
        const settings={...greetingFor(d)};
        if(greeting!==undefined){
          if(typeof greeting!=='string'||greeting.length>120)throw fail('唤醒应答最多 120 个字符。');
          settings.text=greeting.trim();
          if(['bm_fable','bm_george'].includes(voice))settings.voice=voice;
          if(Number.isFinite(speed)&&speed>=.8&&speed<=1.2)settings.speed=speed;
          if(Number.isFinite(volume)&&volume>=.05&&volume<=.5)settings.volume=volume;
        }
        busy=true;
        try{
          await prepareGreeting(root,providers,settings,AbortSignal.timeout(90000));
          d.wakeName=name;d.greeting=settings;await save();return json(res,{name,greeting:settings.text});
        }finally{busy=false;}
      }
      if (req.method === 'POST' && path === '/api/state') { const b = await object(req); setState(b.id,b.state); return json(res,{ok:true}); }
      if (req.method === 'POST' && path === '/api/stop') { const b = await object(req); activeAbort?.abort(); cancelAudio(b.id); setState(b.id,'IDLE'); return json(res,{ok:true}); }
      if (req.method === 'POST' && ['/api/wake','/api/robot-transcribe','/api/transcribe','/api/reply','/api/speech'].includes(path)) {
        if (busy) throw fail('正在处理上一轮，请稍候。',409);
        busy = true; const controller = new AbortController(); activeAbort = controller;
        const timer = setTimeout(() => controller.abort(), 150000);
        const onClose = () => { if (!res.writableEnded) controller.abort(); }; res.on('close', onClose);
        try {
          if(path==='/api/wake'){
            clearTimeout(timer); // The listener lives only while its browser request is open.
            const {id,followup=false,afterAudioId=0}=await object(req),d=getDevice(id),name=d.wakeName || 'Jarvis';
            const playback=afterAudioId?currentAudio(id):null;
            if(afterAudioId && (!followup || playback?.id!==afterAudioId || !['playing','done'].includes(playback.status)))throw fail('播放任务已结束或被取消。',409);
            const promptFile=followup?'':await prepareGreeting(root,providers,greetingFor(d),controller.signal);
            res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'});
            const emit=data=>{if(!res.destroyed)res.write(JSON.stringify(data)+'\n');};
            const task=promisify(execFile)(join(ROOT,'.runtime/wake-env/bin/python'),[join(ROOT,'scripts/robot-wake.py'),name,id,promptFile,followup?'followup':'wake',String(playback?.durationMs||0)],{encoding:'buffer',signal:controller.signal,maxBuffer:512000});
            let pending='', wakeFace=afterAudioId?'SPEAKING':'IDLE', carryThinking=false;
            const show=(face)=>{wakeFace=face;setState(id,face);};
            const renew=setInterval(()=>{if(!controller.signal.aborted)setState(id,wakeFace);},4000);
            task.child.stderr.on('data',chunk=>{
              pending+=chunk.toString();let split;
              while((split=pending.indexOf('\n'))>=0){
                const line=pending.slice(0,split);pending=pending.slice(split+1);
                if(line==='READY'){show('IDLE');emit({stage:'ready',name});}
                if(line==='GREETING'){show('SPEAKING');emit({stage:'greeting'});}
                if(line==='VOICE')emit({stage:'voice'});
                if(line==='FOLLOWUP'){show('LISTENING');emit({stage:'followup'});}
                if(line==='DETECTED'){show('LISTENING');emit({stage:'detected'});}
              }
            });
            try{
              const {stdout}=await task;
              if(!stdout.length){emit({stage:'question',text:''});return;}
              show('THINKING');emit({stage:'transcribing'});
              const text=await providers.transcribe(stdout,controller.signal);
              const question=followup?text.trim():text.replace(new RegExp('^(?:(?:hey|嘿|嗨)[,，、 ]*)?'+name+'(?=$|[^a-z])[,，、。.!！:： ]*','i'),'').trim();
              carryThinking=Boolean(question);emit({stage:'question',text:question});
            }catch(e){emit({error:e.stderr?.toString().trim().split('\n').at(-1)||e.message});}
            finally{clearInterval(renew);if(!carryThinking || controller.signal.aborted)setState(id,'IDLE');res.end();}
            return;
          }
          if (path === '/api/speech') {
            const b=await object(req);
            if(typeof b.text!=='string' || !b.text.trim() || b.text.length>4000 || !['bm_fable','bm_george'].includes(b.voice) || typeof b.speed!=='number' || b.speed<0.8 || b.speed>1.2) throw fail('语音参数无效。');
            let target;
            if(b.deviceId){target=getDevice(b.deviceId);if(now()-target.lastSeen>=5000)throw fail('机器人离线，请先连接 Wi-Fi。',409);if(!target.audioCapable)throw fail('请先上传支持语音播放的 Final 固件。',409);const old=currentAudio(b.deviceId);if(old && ['queued','downloading','playing'].includes(old.status))throw fail('机器人正在播放，请先停止。',409);}
            const wav=await providers.speak(b.text,b.voice,b.speed,controller.signal);
            controller.signal.throwIfAborted();
            if(target){
              if(now()-target.lastSeen>=5000)throw fail('合成期间机器人离线，请重新播放。',409);
              const pcm=robotPCM(wav,b.volume===undefined?0.12:b.volume);
              const compressed=target.mp3 && b.comparePCM!==true;
              const payload=compressed?await encodeRobotMP3(pcm,controller.signal):pcm;
              controller.signal.throwIfAborted();
              const id=audioSequence=(audioSequence+1)>>>0 || 1;
              audioJobs.set(b.deviceId,{id,payload,compressed,crc:pcmCRC(payload),status:'queued',durationMs:pcm.length/48,expires:now()+120000});setState(b.deviceId,'THINKING');
              return json(res,{jobId:id,durationMs:pcm.length/48,output:'robot',wireBytes:payload.length,codec:compressed?'mp3':'pcm',...(b.comparePCM===true?{pcmBase64:pcm.toString('base64'),pcmCRC:pcmCRC(pcm),sampleRate:24000}:{})});
            }
            res.writeHead(200,{'Content-Type':'audio/wav','Cache-Control':'no-store','Content-Length':wav.length});return res.end(wav);
          }
          if(path==='/api/robot-transcribe'){
            const bytes=await body(req);
            const id=bytes.length?JSON.parse(bytes.toString()).id:'';
            setState(id,'LISTENING');
            try{
            const {stdout}=await promisify(execFile)('python3',[join(ROOT,'scripts/robot-mic.py')],{encoding:'buffer',signal:controller.signal,timeout:35000,maxBuffer:512000});
            setState(id,'THINKING');
            return json(res,{text:await providers.transcribe(stdout,controller.signal)});
            }finally{setState(id,'IDLE');}
          }
          if (path === '/api/transcribe') {
            if (!/^(audio\/|video\/webm|application\/octet-stream)/.test(req.headers['content-type'] || '')) throw fail('不支持的音频格式。');
            const bytes = await body(req, 12 * 1024 * 1024); if (bytes.length < 100) throw fail('录音为空。');
            return json(res, { text: await providers.transcribe(bytes, controller.signal) });
          }
          const b = await object(req);
          if (typeof b.model !== 'string' || !b.model || b.model.length > 150 || !Array.isArray(b.messages) || !b.messages.length || b.messages.length > 17) throw fail('请选择模型并输入文字。');
          if (!b.messages.every(m => m && ['user','assistant'].includes(m.role) && typeof m.content === 'string' && m.content.length <= 4000) || b.messages.at(-1).role !== 'user') throw fail('对话内容无效或过长。');
          if (b.messages.reduce((n,m)=>n+m.content.length,0)>14000) throw fail('对话太长，请清空后重试。');
          if (b.webSearch !== undefined && typeof b.webSearch !== 'boolean') throw fail('搜索选项无效。');
          if(b.reasoning!==undefined && !['low','medium'].includes(b.reasoning))throw fail('回复方式无效。');
          if(b.stream!==undefined && typeof b.stream!=='boolean')throw fail('流式选项无效。');
          const owner=await account();
          if(b.profileId!==undefined && b.profileId!==owner)throw fail('账户已改变，请重新发送。',409);
          const userText=b.messages.at(-1).content;
          if(b.language!==undefined && !['zh','en'].includes(b.language))throw fail('操作无效。');
          const recent=memories.history(owner,4,true).map(({role,content})=>({role,content}));
          // The server owns history; browser-supplied earlier turns are never trusted or persisted.
          while(recent.length && recent.reduce((n,m)=>n+m.content.length,0)+userText.length>14000)recent.splice(0,2);
          const input=[...recent,{role:'user',content:userText}];
          const emit=data=>{if(!res.destroyed)res.write(JSON.stringify(data)+'\n');};
          if(b.stream){res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store'});res.flushHeaders();}
          try{
            const local=memories.command(owner,userText,b.language);
            const result = local || await providers.respond(b.model,input,controller.signal,b.webSearch !== false,b.reasoning || 'low',b.stream?delta=>emit({type:'delta',text:delta}):undefined,memories.context(owner,userText));
            const answer=typeof result==='string'?{text:result}:result;
            controller.signal.throwIfAborted();
            if(await account()!==owner)throw fail('账户已改变，请重新发送。',409);
            controller.signal.throwIfAborted();
            if(!local)memories.append(owner,userText,answer);
            if(b.stream){emit({type:'result',...answer});return res.end();}
            return json(res,answer);
          }catch(e){if(!b.stream)throw e;emit({type:'error',error:controller.signal.aborted?'已停止或请求超时。':e.message||'回复失败。'});return res.end();}
        } finally { clearTimeout(timer); busy = false; activeAbort = undefined; res.off('close',onClose); }
      }
      throw fail('Not found',404);
    } catch(e) { if (!res.destroyed && !res.writableEnded) json(res,{error: e.name === 'AbortError' ? '已停止或请求超时。' : (e.message || '请求失败。')},e.status || 500); }
  });
  const device = http.createServer(async (req,res) => {
    try {
      const audioRoute=req.method==='GET' && /^\/device\/audio\/\d+$/.test(req.url);
      if(!audioRoute && (req.method!=='POST' || req.url!=='/device/poll'))throw fail('Not found',404);
      const b=audioRoute?{id:req.headers['x-minimate-device']}:await object(req),d=getDevice(b.id);
      const bearer=req.headers.authorization||'';
      if(!bearer.startsWith('Bearer ') || !equal(hash(bearer.slice(7)),d.tokenHash))throw fail('Unauthorized',401);
      const job=currentAudio(b.id);
      if(audioRoute){
        if(!job?.payload || job.id!==Number(req.url.split('/').at(-1)))throw fail('Audio unavailable',404);
        job.status='downloading';res.writeHead(200,{'Content-Type':job.compressed?'audio/mpeg':'application/octet-stream','Content-Length':job.payload.length,'X-Audio-CRC32':job.crc,'Cache-Control':'no-store'});return res.end(job.payload);
      }
      if(!states.has(b.applied))throw fail('Invalid state');
      d.lastSeen=now();d.applied=b.applied;d.audioCapable=b.protocol===2;d.mp3=d.audioCapable && b.audioCodec==='mp3-64k';
      if(job && b.audioId===job.id && ['queued','downloading','playing'].includes(job.status) && ['playing','done','error','cancelled'].includes(b.audioStatus)){
        job.status=b.audioStatus;if(job.status!=='playing'){job.payload=null;if(d.desired!=='LISTENING')setState(b.id,'IDLE');}
      }
      const desired=now()<d.lease?d.desired:'IDLE';
      const nextJob=job && ['queued','downloading','playing'].includes(job.status)?job.id:0;
      res.writeHead(200,{'Content-Type':'text/plain','Cache-Control':'no-store'});res.end(b.protocol===2?`${desired}|${nextJob}`:desired);
    } catch(e) { json(res,{error:'Device request rejected'},e.status || 400); }
  });
  ui.requestTimeout = device.requestTimeout = 20000;
  ui.headersTimeout = device.headersTimeout = 10000;
  await new Promise((resolve,reject) => {ui.once('error',reject);ui.listen(uiPort,'127.0.0.1',resolve);});
  try { await new Promise((resolve,reject) => {device.once('error',reject);device.listen(devicePort,'0.0.0.0',resolve);}); } catch(e) { ui.close(); throw e; }
  return { ui, device, async close() { activeAbort?.abort(); await Promise.all([ui,device].map(s=>new Promise(r=>{s.close(r);s.closeAllConnections();}))); memories.close(); } };
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const providers = await createProviders(ROOT);
  const app = await createApp({providers,uiPort:Number(process.env.PORT || 8787),devicePort:Number(process.env.DEVICE_PORT || 8788)});
  console.log(`MiniMate: http://localhost:${app.ui.address().port} — local prototype; keep this Mac running.`);
  const close = async () => { providers.cancelLogin(); await app.close(); process.exit(0); };
  process.on('SIGINT',close); process.on('SIGTERM',close);
}
