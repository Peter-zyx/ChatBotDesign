import {crc32} from 'node:zlib';
import {openEnvironment,dueExports} from './environment.mjs';
import {defaultPreferences, systemVoices, validatePreference} from './preferences.mjs';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import { createMemoryStore } from './memory.mjs';
import { robotPCM, pcmCRC, encodeRobotMP3 } from './robot-audio.mjs';
import {openWifiMic} from './wifi-mic.mjs';
import http from 'node:http';
import { openCompanion } from './companion.mjs';
import { WebSocketServer } from 'ws';
import { readFile, writeFile, mkdir, rename, access, mkdtemp, rm } from 'node:fs/promises';
import { randomBytes, createHash, timingSafeEqual } from 'node:crypto';
import { networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createProviders } from './providers.mjs';
const ROOT = dirname(fileURLToPath(import.meta.url));
const defaultGreeting='How can I help you, sir?';
async function speakOnMac(root,providers,text,voice,speed,signal) {
  const chinese=/[\u3400-\u9fff]/u.test(text);
  if(!chinese && ['bm_fable','bm_george'].includes(voice))return providers.speak(text,voice,speed,signal);
  const name=voice.startsWith('system:')?voice.slice(7):(chinese?'Tingting':'Daniel');
  const temp=await mkdtemp(join(root,'.data/mandarin-'));
  try {
    const input=join(temp,'text'),aiff=join(temp,'voice.aiff'),wav=join(temp,'voice.wav');
    await writeFile(input,text,{mode:0o600});
    await promisify(execFile)('/usr/bin/say',['-v',name,'-r',String(Math.round(175*speed)),'-o',aiff,'-f',input],{signal});
    await promisify(execFile)(process.env.FFMPEG_BIN || '/opt/homebrew/bin/ffmpeg',['-loglevel','error','-i',aiff,'-ar','24000','-ac','1','-c:a','pcm_s16le',wav],{signal});
    return await readFile(wav);
  } finally {await rm(temp,{recursive:true,force:true});}
}
async function prepareGreeting(root,providers,settings,signal,output='auto'){
  if(!settings.text)return '';
  const dir=join(root,'.data/greetings');
  const onMac=output==='computer';
  const file=join(dir,hash(JSON.stringify(settings))+(onMac?'.wav':'.pcm'));
  try{await access(file);return file;}catch(e){if(e.code!=='ENOENT')throw e;}
  await mkdir(dir,{recursive:true,mode:0o700});
  const temp=await mkdtemp(join(dir,'prepare-'));
  try{
    const wav=await speakOnMac(root,providers,settings.text,settings.voice,settings.speed,signal);
    const pcm=robotPCM(wav,settings.volume);
    if(pcm.length>12*48000)throw fail('唤醒应答最多 12 秒，请缩短文字。');
    await writeFile(join(temp,'audio'),onMac?wav:pcm,{mode:0o600});
    await rename(join(temp,'audio'),file);return file;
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
export async function createApp({ root = ROOT, providers, uiPort = 8787, devicePort = 8788, mobilePort = uiPort === 0 ? 0 : Number(process.env.MOBILE_PORT || 8789), now = Date.now } = {}) {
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
  const environment=openEnvironment(join(root,'.data','environment'));
  const micSessions=new Map();
  const audioJobs=new Map();let audioSequence=randomBytes(4).readUInt32LE(0)>>>1;
  const cancelAudio=(id,status='cancelled')=>{const job=audioJobs.get(id);if(job){job.status=status;job.payload=null;}};
  const currentAudio=id=>{const job=audioJobs.get(id);if(job && now()>job.expires && !['done','cancelled','error','expired'].includes(job.status))cancelAudio(id,'expired');return job;};
  const csrf = randomBytes(24).toString('hex');
  const getDevice = id => { if (typeof id !== 'string' || !Object.hasOwn(devices,id)) throw fail('请先关联设备。', 404); return devices[id]; };
  const setState = (id, state) => { if (!id) return; const d = getDevice(id); if (!states.has(state)) throw fail('未知表情。'); d.desired = state; d.lease = now() + 12000; };
  const visibleDevices = () => Object.entries(devices).map(([id, d]) => ({ id, name: d.name, handsFree:listener?.id===id,phoneFace:d.phoneFace || 0,wakeName:d.wakeName || 'Jarvis', wakeGreeting:greetingFor(d).text, environment:d.lastEnv, online: now() - d.lastSeen < 5000, lastSeen: d.lastSeen, stopPending:Boolean(d.stopPending), applied: d.applied, desired: d.lease > now() ? d.desired : 'IDLE', wifiMic:d.wifiMic===true,audioCapable:d.audioCapable===true, audio:(()=>{const j=currentAudio(id);return j?{id:j.id,status:j.status,durationMs:j.durationMs}:null;})() }));
  const hosts = () => Object.values(networkInterfaces()).flat().filter(v => v && v.family === 'IPv4' && !v.internal).map(v => `http://${v.address}:${device.address()?.port || devicePort}`);
  const webSockets = new WebSocketServer({noServer:true,maxPayload:128});
  let mobile, opening, historyVersion=0, wakeIdle=false, wakeDone, mobileReserved=false, mobileTask=false, activeDevice='';
  const epoch=randomBytes(8).toString('hex');
  const changed=()=>{mobile?.notify();for(const ws of webSockets.clients)if(ws.readyState===1 && !ws.bufferedAmount)ws.send('sync');};
  // Firmware reports applied only after rendering the frame. Avoid holding up Mac audio
  // indefinitely if the display is offline, manually overridden or stops polling.
  async function waitForSpeaking(id,signal) {
    if(!id)return false;
    const d=getDevice(id);
    if(!d.lastSeen || now()-d.lastSeen>=5000)return false;
    const previousPoll=d.lastSeen;
    const confirmed=()=>d.lastSeen!==previousPoll && d.applied==='SPEAKING';
    const deadline=performance.now()+1400;
    while(d.desired==='SPEAKING' && !confirmed() && performance.now()<deadline){
      await delay(20,undefined,{signal});
    }
    return d.desired==='SPEAKING' && confirmed();
  }
  const historyChanged=()=>{historyVersion++;changed();};
  async function replyTo(owner,userText,b,controller,onDelta,source) {
    const recent=memories.history(owner,4,true).map(({role,content})=>({role,content}));
    // The server owns history; browser-supplied earlier turns are never trusted or persisted.
    while(recent.length && recent.reduce((n,m)=>n+m.content.length,0)+userText.length>14000)recent.splice(0,2);
    const input=[...recent,{role:'user',content:userText}];
    const local=memories.command(owner,userText,b.language,source);
    const result = local || await providers.respond(b.model,input,controller.signal,b.webSearch !== false,b.reasoning || 'low',onDelta,memories.context(owner,userText));
    const answer=typeof result==='string'?{text:result}:result;
    controller.signal.throwIfAborted();
    if(await account()!==owner)throw fail('账户已改变，请重新发送。',409);
    controller.signal.throwIfAborted();
    if(!local)memories.append(owner,userText,answer,'chat',source);
    historyChanged();
    return answer;
  }
  async function queueSpeech(wav,b,target,controller) {
    if(now()-target.lastSeen>=5000)throw fail('合成期间机器人离线，请重新播放。',409);
    const pcm=robotPCM(wav,b.volume===undefined?0.12:b.volume);
    const compressed=target.mp3 && b.comparePCM!==true;
    const payload=compressed?await encodeRobotMP3(pcm,controller.signal):pcm;
    controller.signal.throwIfAborted();
    const id=audioSequence=(audioSequence+1)>>>0 || 1;
    audioJobs.set(b.deviceId,{id,payload,compressed,crc:pcmCRC(payload),status:'queued',durationMs:pcm.length/48,expires:now()+120000});setState(b.deviceId,'THINKING');
    return {jobId:id,durationMs:pcm.length/48,output:'robot',wireBytes:payload.length,codec:compressed?'mp3':'pcm',...(b.comparePCM===true?{pcmBase64:pcm.toString('base64'),pcmCRC:pcmCRC(pcm),sampleRate:24000}:{})};
  }
  const preferences=owner=>({...defaultPreferences,...memories.preferences(owner)});
  let listener=null;
  async function saveWake(b){
    const {id,name,greeting,voice,speed,volume}=b, d=getDevice(id);
    if(typeof name!=='string'||!/^[a-z]+(?:[ '-][a-z]+)*$/i.test(name)||name.length>30)throw fail('请输入 1–30 个字符的英文名字。');
    if(busy)throw fail('请先停止当前任务。',409);
    const settings={...greetingFor(d)};
    if(greeting!==undefined){
      if(typeof greeting!=='string'||greeting.length>120)throw fail('唤醒应答最多 120 个字符。');
      settings.text=greeting.trim();
      if(['bm_fable','bm_george',''].includes(voice))settings.voice=voice;
      else if(typeof voice==='string' && voice.startsWith('system:') && (await systemVoices()).some(v=>v.value===voice))settings.voice=voice;
      if(Number.isFinite(speed)&&speed>=.8&&speed<=1.2)settings.speed=speed;
      if(Number.isFinite(volume)&&volume>=.05&&volume<=.5)settings.volume=volume;
    }
    if(busy || mobileReserved)throw fail('请先停止当前任务。',409);
    busy=true;
    try{
      await prepareGreeting(root,providers,settings,AbortSignal.timeout(90000));
      d.wakeName=name;d.greeting=settings;await save();changed();return {name,greeting:settings.text};
    }finally{busy=false;}
  }
  async function updateSetting(owner,b){
    if(b.action==='options'){
      const [models,voices,status]=await Promise.all([providers.models(),systemVoices(),providers.status()]);
      if(status.session?.profileId!==owner)throw fail('账户已改变。',409);
      return {models:models.map(m=>({id:m.slug,name:m.displayName || m.slug})),voices,accountLabel:status.session?.profileLabel || '已授权',sttReady:status.sttReady===true};
    }
    if(b.action==='preference'){
      await validatePreference(b.key,b.value,providers);
      if(await account()!==owner)throw fail('账户已改变。',409);
      memories.putPreference(owner,b.key,b.value);changed();return {ok:true};
    }
    if(b.action==='wakeSettings'){
      const prefs=preferences(owner);
      return saveWake({...b,voice:prefs.voice.replace('neural:',''),speed:Number(prefs.voiceRate),volume:Number(prefs.robotVolume)});
    }
    if(b.action==='handsFree'){
      const d=getDevice(b.id);
      if(b.value==='off'){
        if(listener?.id===b.id && listener.owner===owner)listener.child.kill('SIGTERM');
        return {ok:true};
      }
      if(b.value!=='on'||!d.wifiMic||!d.lastSeen||now()-d.lastSeen>=5000)throw fail('请先连接支持 Wi-Fi 麦克风的机器人。',409);
      if(listener || busy || mobileReserved)throw fail('请先停止当前任务。',409);
      if(!(await providers.status()).sttReady)throw fail('Mac 语音识别尚未就绪。',409);
      if(await account()!==owner)throw fail('账户或设备状态已改变。',409);
      if(listener || busy || mobileReserved)throw fail('请先停止当前任务。',409);
      const child=spawn(process.execPath,[join(ROOT,'scripts/wifi-conversation.mjs'),b.id],{
        env:{...process.env,MINIMATE_RUNNER_ORIGIN:'http://127.0.0.1:'+ui.address().port,MINIMATE_RUNNER_OWNER:owner},
        stdio:'ignore'});
      listener={child,id:b.id,owner};
      const ended=()=>{if(listener?.child===child){listener=null;changed();}};
      child.once('exit',ended);child.once('error',ended);changed();return {ok:true};
    }
    if(b.action==='memorySave' || b.action==='memoryDelete'){
      if(busy || mobileReserved)throw fail('请先停止当前对话。',409);
      if(b.action==='memorySave')memories.save(owner,b.content,b.entryId);
      else memories.remove(owner,b.entryId);
      historyChanged();return {ok:true};
    }
    throw fail('未知设置。');
  }
  async function outputSpeech(text,prefs,id,d,controller,fromPhone=true){
    const wav=await speakOnMac(root,providers,text,prefs.voice.replace('neural:',''),Number(prefs.voiceRate),controller.signal);
    controller.signal.throwIfAborted();
    if(prefs.audioOutput==='computer'){
      const dir=await mkdtemp(join(root,'.data/playback-'));
      try{
        const file=join(dir,'speech.wav');await writeFile(file,wav,{mode:0o600});
        setState(id,'SPEAKING');
        await waitForSpeaking(id,controller.signal);
        const renew=setInterval(()=>setState(id,'SPEAKING'),4000);
        try{await promisify(execFile)('/usr/bin/afplay',[file],{signal:controller.signal});}
        finally{clearInterval(renew);}
      }finally{setState(id,'IDLE');await rm(dir,{recursive:true,force:true});}
      return {output:'computer'};
    }else{
      const job=await queueSpeech(wav,{deviceId:id,volume:Number(prefs.robotVolume)},d,controller);
      currentAudio(id).fromPhone=fromPhone;return job;
    }
  }
  function robotStatus() {
    return visibleDevices().map(d=>({id:d.id,name:d.name,online:d.online,applied:d.applied,
      wakeName:d.wakeName,wakeGreeting:d.wakeGreeting,wifiMic:d.wifiMic,handsFree:listener?.id===d.id,
      audio:d.audio?.status || 'idle',stopPending:Boolean(devices[d.id].stopPending)}));
  }
  function stopDevice(id,fromPhone=false) {
    if(!fromPhone || activeDevice===id)activeAbort?.abort();
    cancelAudio(id);setState(id,'IDLE');
    if(id)getDevice(id).stopPending=true;
    changed();
  }
  function snapshot(owner,previous) {
    const revision=epoch+'-'+historyVersion;
    return {messages:previous===revision?undefined:memories.history(owner,-1),devices:robotStatus(),busy:(busy && !wakeIdle)||mobileReserved,
      profileId:owner,revision,preferences:preferences(owner),memories:previous===revision?undefined:memories.list(owner)};
  }
  async function mobileCommand(owner,b) {
    if(['options','preference','wakeSettings','handsFree','memorySave','memoryDelete'].includes(b.action))return updateSetting(owner,b);
    const d=getDevice(b.id);
    if(!d.lastSeen || now()-d.lastSeen>=5000)throw fail('机器人离线，指令未发送。',409);
    if(b.action==='stop'){stopDevice(b.id,true);return {ok:true};}
    if(b.action==='face'){
      if(busy || mobileReserved || ['queued','downloading','playing'].includes(currentAudio(b.id)?.status))throw fail('机器人正在工作。',409);
      setState(b.id,b.face);d.phoneFace=(d.phoneFace||0)+1;changed();return {ok:true};
    }
    const preview=b.action==='previewVoice',prefs=preferences(owner);
    if(!preview && (b.action!=='message' || typeof b.text!=='string' || !b.text.trim() || b.text.length>4000))throw fail('消息无效。');
    if(prefs.audioOutput!=='computer' && !d.audioCapable)throw fail('机器人固件暂不支持播放。',409);
    if(mobileReserved || (busy && (!wakeIdle || activeDevice!==b.id)) || ['queued','downloading','playing'].includes(currentAudio(b.id)?.status))
      throw fail('正在处理上一轮，请稍候。',409);
    mobileReserved=true;
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),150000);
    let saved=false;
    try {
      if(wakeIdle){const finished=wakeDone;activeAbort.abort();await finished;}
      activeAbort=controller;activeDevice=b.id;busy=true;mobileTask=true;setState(b.id,'THINKING');changed();
      if(await account()!==owner)throw fail('账户已改变。',403);
      if(preview){await outputSpeech('Good evening. Everything is ready.',prefs,b.id,d,controller);return {ok:true};}
      const models=await providers.models();
      const model=models.find(m=>m.slug===prefs.model)?.slug || models[0]?.slug;
      if(!model)throw fail('Mac 上没有可用模型。',409);
      controller.signal.throwIfAborted();
      const answer=await replyTo(owner,b.text.trim(),{model,reasoning:prefs.reasoning,webSearch:prefs.webSearch==='on',language:'zh'},controller,undefined,'iPhone');
      saved=true;
      const spoken=(answer.speechText || answer.text).slice(0,4000);
      await outputSpeech(spoken,prefs,b.id,d,controller);
      return {ok:true};
    } catch(e) {
      setState(b.id,'IDLE');
      if(saved)return {ok:true,warning:'回答已保存，播报未完成。'};
      throw e;
    } finally {
      clearTimeout(timeout);activeAbort=undefined;activeDevice='';busy=false;mobileReserved=false;mobileTask=false;changed();
    }
  }
  function ensureMobile() {
    if(!opening)opening=openCompanion({directory:join(root,'.data/companion'),port:mobilePort,account,snapshot,
      command:mobileCommand,object,json,now}).then(service=>mobile=service).catch(e=>{opening=undefined;throw e;});
    return opening;
  }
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
      if (req.method==='POST' && path==='/api/phone-pair') {
        const owner=await account(), service=await ensureMobile();
        return json(res,await service.invite(owner));
      }
      if(path==='/api/phones') {
        const owner=await account();
        if(req.method==='GET')return json(res,{phones:mobile?.phones(owner)||[]});
        if(req.method==='POST'){const b=await object(req);mobile?.revoke(owner,b.id);return json(res,{ok:true});}
      }
      if(req.method==='GET' && path==='/api/system-voices')return json(res,{voices:await systemVoices()});
      if(req.method==='POST' && path==='/api/settings'){
        const b=await object(req),owner=await account();
        if(b.profileId!==owner)throw fail('账户已改变。',409);
        return json(res,await updateSetting(owner,b));
      }
      if(req.method==='GET' && path==='/api/status'){
        const status=await providers.status();
        return json(res,{...status,devices:visibleDevices(),hosts:hosts(),historyVersion:epoch+'-'+historyVersion,mobileTask,busy,
          preferences:status.session?.sharing?preferences(status.session.profileId):undefined,hasVoicePreference:status.session?.sharing && Object.hasOwn(memories.preferences(status.session.profileId),'voice')});
      }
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
        historyChanged();return json(res,{ok:true});
      }
      if (req.method === 'GET' && path === '/api/models') return json(res, { models: await providers.models() });
      if (req.method === 'POST' && path === '/api/login') { if(busy)throw fail('请先停止当前对话。',409); const b = await object(req); providers.login(b.reconsent === true); return json(res, { ok: true }); }
      if (req.method === 'POST' && path === '/api/cancel-login') { providers.cancelLogin(); return json(res, { ok: true }); }
      if (req.method === 'POST' && path === '/api/logout') { if (busy) throw fail('请先停止当前对话。',409); listener?.child.kill();await providers.logout(); return json(res,{ok:true}); }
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
        return json(res,await saveWake(await object(req)));
      }
      if (req.method === 'POST' && path === '/api/state') { const b = await object(req); setState(b.id,b.state);
        if(b.waitForDisplay===true && b.state==='SPEAKING')return json(res,{ok:true,displayConfirmed:await waitForSpeaking(b.id)});
        return json(res,{ok:true}); }
      if (req.method === 'POST' && path === '/api/stop') { const b = await object(req); stopDevice(b.id); return json(res,{ok:true}); }
      if (req.method === 'POST' && ['/api/wake','/api/robot-transcribe','/api/transcribe','/api/reply','/api/speech','/api/runner-speech'].includes(path)) {
        if(path==='/api/wake' && mobileReserved)throw fail('手机指令处理中。',423);
        if (busy || mobileReserved) throw fail('正在处理上一轮，请稍候。',409);
        busy = true; const controller = new AbortController(); activeAbort = controller;
        let endWake;
        if(path==='/api/wake')wakeDone=new Promise(resolve=>{endWake=resolve;});
        const timer = setTimeout(() => controller.abort(), 150000);
        const onClose = () => { if (!res.writableEnded) controller.abort(); }; res.on('close', onClose);
        try {
          if(path==='/api/wake'){
            clearTimeout(timer); // The listener lives only while its browser request is open.
            const {id,followup=false,afterAudioId=0,wifiOnly=false}=await object(req),d=getDevice(id),name=d.wakeName || 'Jarvis';
            activeDevice=id;
            const job=currentAudio(id);
            if(job?.fromPhone && ['queued','downloading','playing'].includes(job.status))throw fail('手机指令处理中。',423);
            if(wifiOnly && (!d.wifiMic || now()-d.lastSeen>5000))throw fail('Waiting for paired Wi-Fi microphone',409);
            const playback=afterAudioId?currentAudio(id):null;
            if(afterAudioId && (!followup || playback?.id!==afterAudioId || !['playing','done'].includes(playback.status)))throw fail('播放任务已结束或被取消。',409);
            const session=followup?null:(await providers.status()).session;
            const output=session?.sharing?preferences(session.profileId).audioOutput:'auto';
            const promptFile=followup?'':await prepareGreeting(root,providers,greetingFor(d),controller.signal,output);
            res.writeHead(200,{'Content-Type':'application/x-ndjson','Cache-Control':'no-store'});
            const emit=data=>{if(!res.destroyed)res.write(JSON.stringify(data)+'\n');};
            const python=join(ROOT,'.runtime/wake-env/bin/python');
            const args=[join(ROOT,'scripts/robot-wake.py'),name,id,promptFile,followup?'followup':'wake',String(playback?.durationMs||0)];
            const wifi=d.wifiMic?openWifiMic(python,args,controller.signal):null;
            if(wifi)micSessions.set(id,wifi);
            const task=wifi?.result || promisify(execFile)(python,args,{encoding:'buffer',signal:controller.signal,maxBuffer:512000});
            let pending='', wakeFace=afterAudioId?'SPEAKING':'IDLE', carryThinking=false;
            const show=(face)=>{wakeFace=face;setState(id,face);};
            const renew=setInterval(()=>{if(!controller.signal.aborted)setState(id,wakeFace);},4000);
            const worker=wifi?.child || task.child;
            worker.stdin?.on('error',()=>{}); // A cancelled listener can exit before the cue.
            worker.stderr.on('data',chunk=>{
              pending+=chunk.toString();let split;
              while((split=pending.indexOf('\n'))>=0){
                const line=pending.slice(0,split);pending=pending.slice(split+1);
                if(line==='READY'){wakeIdle=true;changed();show('IDLE');emit({stage:'ready',name,transport:wifi?'wifi':'usb'});}
                if(line==='GREETING'){
                  wakeIdle=false;show('SPEAKING');emit({stage:'greeting'});
                  if(output==='computer')void waitForSpeaking(id,controller.signal).then(()=>{
                    if(!worker.stdin.destroyed && !controller.signal.aborted)worker.stdin.write('P');
                  }).catch(()=>{}); // Cancellation also stops the worker.
                }
                if(line==='VOICE')emit({stage:'voice'});
                if(line==='FOLLOWUP'){show('LISTENING');emit({stage:'followup'});}
                if(line==='DETECTED'){wakeIdle=false;show('LISTENING');emit({stage:'detected'});}
              }
            });
            try{
              const {stdout}=await task;
              if(!stdout.length){emit({stage:'question',text:''});return;}
              show('THINKING');emit({stage:'transcribing'});
              const text=await providers.transcribe(stdout,controller.signal);
              const question=followup?text.trim():text.replace(new RegExp('^(?:(?:hey|嘿|嗨)[,，、 ]*)?'+name+'(?=$|[^a-z])[,，、。.!！:： ]*','i'),'').trim();
              carryThinking=Boolean(question);emit({stage:'question',text:question});
            }catch(e){if(mobileReserved && controller.signal.aborted)emit({stage:'paused'});else emit({error:e.stderr?.toString().trim().split('\n').at(-1)||e.message});}
            finally{micSessions.delete(id);clearInterval(renew);if(!carryThinking || controller.signal.aborted)setState(id,'IDLE');res.end();}
            return;
          }
          if(path==='/api/runner-speech'){
            const b=await object(req),owner=await account();
            if(b.profileId!==owner || typeof b.text!=='string' || !b.text.trim() || b.text.length>4000)throw fail('无效的播报请求。');
            activeDevice=b.deviceId;
            return json(res,await outputSpeech(b.text,preferences(owner),b.deviceId,getDevice(b.deviceId),controller,false));
          }
          if (path === '/api/speech') {
            const b=await object(req);
            if(typeof b.text!=='string' || !b.text.trim() || b.text.length>4000 || !(b.voice==='' || ['bm_fable','bm_george'].includes(b.voice) || (await systemVoices()).some(v=>v.value===b.voice)) || typeof b.speed!=='number' || b.speed<0.8 || b.speed>1.2) throw fail('语音参数无效。');
            let target;
            if(b.deviceId){activeDevice=b.deviceId;target=getDevice(b.deviceId);if(now()-target.lastSeen>=5000)throw fail('机器人离线，请先连接 Wi-Fi。',409);if(!target.audioCapable)throw fail('请先上传支持语音播放的 Final 固件。',409);const old=currentAudio(b.deviceId);if(old && ['queued','downloading','playing'].includes(old.status))throw fail('机器人正在播放，请先停止。',409);}
            const wav=await speakOnMac(root,providers,b.text,b.voice,b.speed,controller.signal);
            controller.signal.throwIfAborted();
            if(target){
              return json(res,await queueSpeech(wav,b,target,controller));
            }
            res.writeHead(200,{'Content-Type':'audio/wav','Cache-Control':'no-store','Content-Length':wav.length});return res.end(wav);
          }
          if(path==='/api/robot-transcribe'){
            const bytes=await body(req);
            const id=bytes.length?JSON.parse(bytes.toString()).id:'';activeDevice=id;
            setState(id,'LISTENING');
            try{
            const args=[join(ROOT,'scripts/robot-mic.py')];
            const wifi=getDevice(id).wifiMic?openWifiMic('python3',args,controller.signal):null;
            if(wifi)micSessions.set(id,wifi);
            const {stdout}=await (wifi?.result || promisify(execFile)('python3',args,{encoding:'buffer',signal:controller.signal,timeout:35000,maxBuffer:512000}));
            setState(id,'THINKING');
            return json(res,{text:await providers.transcribe(stdout,controller.signal)});
            }finally{micSessions.delete(id);setState(id,'IDLE');}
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
          activeDevice=typeof b.deviceId==='string'?b.deviceId:'';
          const userText=b.messages.at(-1).content;
          if(b.language!==undefined && !['zh','en'].includes(b.language))throw fail('操作无效。');
          const emit=data=>{if(!res.destroyed)res.write(JSON.stringify(data)+'\n');};
          if(b.stream){res.writeHead(200,{'Content-Type':'application/x-ndjson; charset=utf-8','Cache-Control':'no-store'});res.flushHeaders();}
          try{
            const answer=await replyTo(owner,userText,b,controller,b.stream?delta=>emit({type:'delta',text:delta}):undefined);
            if(b.stream){emit({type:'result',...answer});return res.end();}
            return json(res,answer);
          }catch(e){if(!b.stream)throw e;emit({type:'error',error:controller.signal.aborted?'已停止或请求超时。':e.message||'回复失败。'});return res.end();}
        } finally { activeDevice='';wakeIdle=false;endWake?.();clearTimeout(timer); busy = false; activeAbort = undefined; res.off('close',onClose); }
      }
      throw fail('Not found',404);
    } catch(e) { if (!res.destroyed && !res.writableEnded) json(res,{error: e.name === 'AbortError' ? '已停止或请求超时。' : (e.message || '请求失败。')},e.status || 500); }
  });
  const device = http.createServer(async (req,res) => {
    try {
      const journalRoute=req.method==='POST' && req.url==='/device/environment';
      const audioRoute=req.method==='GET' && /^\/device\/audio\/\d+$/.test(req.url);
      if(!audioRoute && !journalRoute && (req.method!=='POST' || req.url!=='/device/poll'))throw fail('Not found',404);
      const b=audioRoute||journalRoute?{id:req.headers['x-minimate-device']}:await object(req),d=getDevice(b.id);
      const bearer=req.headers.authorization||'';
      if(!bearer.startsWith('Bearer ') || !equal(hash(bearer.slice(7)),d.tokenHash))throw fail('Unauthorized',401);
      if(journalRoute){
        const sector=await body(req,4096);
        if(req.headers['x-mm-crc32']!==crc32(sector).toString(16).padStart(8,'0'))throw fail('Journal CRC mismatch');
        const ack=environment.storeSector(b.id,sector,now());
        res.writeHead(200,{'Content-Type':'text/plain','Cache-Control':'no-store'});return res.end(ack);
      }
      const job=currentAudio(b.id);
      if(audioRoute){
        if(!job?.payload || job.id!==Number(req.url.split('/').at(-1)))throw fail('Audio unavailable',404);
        job.status='downloading';res.writeHead(200,{'Content-Type':job.compressed?'audio/mpeg':'application/octet-stream','Content-Length':job.payload.length,'X-Audio-CRC32':job.crc,'Cache-Control':'no-store'});return res.end(job.payload);
      }
      const previous=JSON.stringify(robotStatus());
      if(!states.has(b.applied))throw fail('Invalid state');
      const environmental=b.envBatch ?? b.env;
      environment.ingest(b.id,environmental,now());
      const latest=Array.isArray(environmental)?environmental.at(-1):environmental;
      if(b.store && ['written','pending','errors'].every(k=>Number.isSafeInteger(b.store[k]) && b.store[k]>=0)){
        const time=now(),run=environment.journalConfig(b.id,time);
        res.setHeader('X-MM-Journal',[time,run?.start||0,run?.end||0].join(','));
        d.lastEnv={at:time,storage:'flash',written:b.store.written,pending:b.store.pending,errors:b.store.errors,reserved:b.store.reserved,boot:b.store.boot};
      }
      if(latest)d.lastEnv={at:now(),adc:latest.adc,windows:latest.windows,varied:latest.varied,enabled:latest.enabled};
      d.lastSeen=now();d.applied=b.applied;d.audioCapable=b.protocol===2;d.wifiMic=b.wifiMic===true;d.mp3=d.audioCapable && b.audioCodec==='mp3-64k';
      if(job && b.audioId===job.id && ['queued','downloading','playing'].includes(job.status) && ['playing','done','error','cancelled'].includes(b.audioStatus)){
        job.status=b.audioStatus;if(job.status!=='playing'){job.payload=null;if(d.desired!=='LISTENING')setState(b.id,'IDLE');}
      }
      if(d.stopPending && b.applied==='IDLE' && !['queued','downloading','playing'].includes(b.audioStatus))d.stopPending=false;
      if(JSON.stringify(robotStatus())!==previous)changed();
      const desired=now()<d.lease?d.desired:'IDLE';
      const nextJob=job && ['queued','downloading','playing'].includes(job.status)?job.id:0;
      res.setHeader('Content-Type','text/plain');res.setHeader('Cache-Control','no-store');const mic=micSessions.get(b.id);
      if(d.wifiMic && mic && !mic.socket)res.setHeader('X-MiniMate-Mic',mic.key);
      res.end(b.protocol===2?`${desired}|${nextJob}`:desired);
    } catch(e) { json(res,{error:'Device request rejected'},e.status || 400); }
  });
  device.on('upgrade',(req,socket,head)=>{
    const id=req.headers['x-minimate-device'], token=req.headers.authorization || '';
    const d=devices[id], mic=micSessions.get(id);
    if(req.url!=='/device/mic' || req.headers.upgrade!=='minimate-mic' || head.length ||
       !d || !mic || !token.startsWith('Bearer ') || !equal(hash(token.slice(7)),d.tokenHash) ||
       !equal(req.headers['x-mic-session'],mic.key) || !mic.attach(socket))socket.destroy();
  });
  ui.on('upgrade',(req,socket,head)=>{
    if(req.url!=='/events' || req.headers.origin!=='http://'+req.headers.host || req.headers['sec-websocket-protocol']!==csrf)return socket.destroy();
    try{secureUI(req);webSockets.handleUpgrade(req,socket,head,ws=>{ws.on('error',()=>ws.terminate());ws.on('message',()=>ws.close(1008));});}
    catch{socket.destroy();}
  });
  ui.requestTimeout = device.requestTimeout = 20000;
  ui.headersTimeout = device.headersTimeout = 10000;
  await new Promise((resolve,reject) => {ui.once('error',reject);ui.listen(uiPort,'127.0.0.1',resolve);});
  try { await new Promise((resolve,reject) => {device.once('error',reject);device.listen(devicePort,'0.0.0.0',resolve);}); } catch(e) { ui.close(); throw e; }
  try { await access(join(root,'.data/companion/phones.sqlite'));await ensureMobile(); }
  catch(e){if(e.code!=='ENOENT'){ui.close();device.close();throw e;}}
  let exporting=false;
  const exportTimer=setInterval(()=>{
    if(exporting || !dueExports(environment.db,now()).length)return;
    exporting=true;
    // Keep large daily exports outside the audio/heartbeat event loop.
    const helper=join(ROOT,'scripts/environment.mjs');
    execFile(process.execPath,[helper,'export'],{env:{...process.env,MINIMATE_ENV_DIR:join(root,'.data','environment')}},error=>{
      exporting=false;
      if(error)console.error('Environment export failed:',error.message);
    });
  },3000);
  exportTimer.unref();
  return { ui, device, async close() { clearInterval(exportTimer);listener?.child.kill();activeAbort?.abort();for(const ws of webSockets.clients)ws.terminate();webSockets.close();await mobile?.close(); await Promise.all([ui,device].map(s=>new Promise(r=>{s.close(r);s.closeAllConnections();}))); memories.close();environment.close(); } };
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const providers = await createProviders(ROOT);
  const app = await createApp({providers,uiPort:Number(process.env.PORT || 8787),devicePort:Number(process.env.DEVICE_PORT || 8788)});
  console.log(`MiniMate: http://localhost:${app.ui.address().port} — local prototype; keep this Mac running.`);
  const close = async () => { providers.cancelLogin(); await app.close(); process.exit(0); };
  process.on('SIGINT',close); process.on('SIGTERM',close);
}
