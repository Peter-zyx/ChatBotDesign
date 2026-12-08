import { createFace } from './face.js';
import { createMemoryUI } from './memory-ui.js';
import { initI18n } from './i18n.js';
initI18n();
const $ = id => document.getElementById(id);
let token, deviceId = localStorage.getItem('minimate-device') || '', currentState='IDLE', history=[], working=false, recording=false;
let recorder, stream, chunks=[], recordingTimer, countdown, turn=0, controller, timerStarted, status, modelsProfile='', modelLoading=false;
let neuralAudio, neuralUrl, robotPlayback=false;
let capture=null, captureStage='idle', stopping=false;
let savingWake=false, wakeEnabled=false, wakeDevice='', wakeName='Jarvis', wakeGreeting='How can I help you, sir?';
let autoBackendUrl='', seenHistoryVersion='', refreshing=false;
let serialPort, serialReader, serialWriter, boardId='', serialTask, serialBuffer='', resolveConfig;
const memoryUI=createMemoryUI({api,renderHistory:restoreHistory,isBusy:()=>working||stopping,onReady:()=>buttons()});
function restoreHistory(messages){
  history=messages.map(({role,content})=>({role,content}));
  if(!messages.length && document.querySelector('.welcome'))return;
  $('messages').replaceChildren();
  for(const m of messages)message(m.role,m.content,m.citations||[],m.searched||false,m.source);
}
const faceRenderer=createFace($('face'));
const labels={IDLE:'待机',CURIOUS:'好奇',LISTENING:'正在聆听',THINKING:'正在思考',SPEAKING:'正在说话',HAPPY:'开心',SLEEP:'休息',OFFLINE:'离线'};
function notice(text=''){ $('notice').textContent=text; $('notice').hidden=!text; }
async function api(path, options={}) {
  const headers={'X-MiniMate-Token':token,...options.headers};
  if(options.json!==undefined){headers['Content-Type']='application/json';options.body=JSON.stringify(options.json);delete options.json;}
  const res=await fetch('/api'+path,{...options,headers}); const data=await res.json();
  if(!res.ok)throw new Error(data.error || '请求失败'); return data;
}
let manualPreview=false, phoneFaceStamp='', settingWrites=0;
async function savePreference(key,value){
  if(!status?.session?.sharing)return;
  settingWrites++;
  try{await api('/settings',{method:'POST',json:{action:'preference',profileId:status.session.profileId,key,value}});}
  catch(e){notice(e.message);}
  finally{settingWrites--;void refresh();}
}
function showPreferences(p){
  if(!p||settingWrites)return;
  for(const key of ['model','reasoning','voiceRate','audioOutput','robotVolume','voice']){
    const control=$(key);
    if(key==='model'&&!p.model)continue;
    if(Array.from(control.options||[]).some(o=>o.value===p[key]))control.value=p[key];
  }
  $('webSearch').checked=p.webSearch==='on';
}
function setFace(state){if(currentState===state && $('face').dataset.state===state)return;currentState=state;$('face').dataset.state=state;faceRenderer.setState(state);$('faceLabel').textContent=labels[state];}
async function state(state){setFace(state);if(deviceId)await api('/state',{method:'POST',json:{id:deviceId,state}});}
let speakingRenewal;
async function prepareComputerPlayback(id){
  const target=deviceId;
  if(target)await api('/state',{method:'POST',json:{id:target,state:'SPEAKING',waitForDisplay:true}});
  if(id!==turn)return false;
  setFace('SPEAKING');
  clearInterval(speakingRenewal);
  if(target)speakingRenewal=setInterval(()=>{
    if(id===turn)void api('/state',{method:'POST',json:{id:target,state:'SPEAKING'}}).catch(()=>{});
  },4000);
  return true;
}
function buttons(){
  if(working)manualPreview=false;
  if($('robotMic'))$('robotMic').disabled=working || stopping || !status?.sttReady;
  $('wake').disabled=!wakeEnabled && (savingWake || working || stopping || !deviceId || !status?.sttReady || !status?.session?.sharing || !$('model').value);
  $('wake').textContent=wakeEnabled?'关闭免按键对话':'开启免按键对话';
  $('saveWake').disabled=$('wakeGreeting').disabled=$('wakeName').disabled=savingWake||working||wakeEnabled||!deviceId;
  $('record').disabled=working || stopping || !status?.sttReady;
  $('record').hidden=recording;$('stopRecord').hidden=!recording;
  const capturing=['requesting','recording','transcribing'].includes(captureStage);
  $('restartRecord').hidden=!capturing && captureStage!=='review';$('restartRecord').disabled=stopping;
  $('useTyping').hidden=!capturing;$('useTyping').disabled=stopping;
  $('draft').readOnly=capturing;
  $('cancel').textContent=capturing?'放弃录音':'停止回复';
  $('send').disabled=working || stopping || !$('draft').value.trim() || !status?.session?.sharing || !$('model').value || !memoryUI.isReady();
  $('cancel').hidden=!working && !status?.mobileTask && !status?.devices?.some(d=>d.id===deviceId && ['queued','playing','downloading'].includes(d.audio?.status));$('clear').disabled=working;
  $('login').disabled=status?.loginRunning || working;
  $('audioOutput').disabled=working;$('robotVolume').disabled=working;$('model').disabled=working;$('reasoning').disabled=working;$('previewVoice').disabled=working;$('voice').disabled=working;$('voiceRate').disabled=working;$('webSearch').disabled=working;
  $('deviceSelect').disabled=working;
  document.querySelectorAll('[data-face]').forEach(b=>b.disabled=working);
  $('pairOpen').disabled=working;memoryUI.controls();
}
function phase(text){$('phase').textContent=text;}
function message(role,text,citations=[],searched=false,source){
  const bubble=document.createElement('div');bubble.className='bubble '+role;
  const name=document.createElement('small');name.dataset.ui='';name.textContent=role==='user'?(source==='iPhone'?'你 · iPhone':'你'):'MINIMATE';bubble.append(name);
  // Render only plain text and HTTP(S) Markdown links, never model-supplied HTML.
  let pos=0;for(const match of text.matchAll(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g)){
    bubble.append(document.createTextNode(text.slice(pos,match.index)));const a=document.createElement('a');a.href=match[2];a.textContent=match[1];a.target='_blank';a.rel='noopener noreferrer';bubble.append(a);pos=match.index+match[0].length;
  }bubble.append(document.createTextNode(text.slice(pos)));
  if(role==='assistant'){const b=document.createElement('button');b.className='replay textbutton';b.dataset.ui='';b.textContent='↻ 再听一次';b.onclick=()=>{if(!working){working=true;buttons();play(text,++turn);}};bubble.append(b);}
  if(role==='assistant'){
    const sources=document.createElement('div');sources.className='small';const sourceLabel=document.createElement('span');sourceLabel.dataset.ui='';sources.append(sourceLabel);sourceLabel.textContent=searched?(citations.length?'已联网检索 · 来源：':'已联网检索'):'本次未使用联网搜索';
    for(const c of citations){if(!/^https?:\/\//.test(c.url))continue;const a=document.createElement('a');a.href=c.url;a.target='_blank';a.rel='noopener noreferrer';a.textContent=' '+(c.title||new URL(c.url).hostname);sources.append(a);}
    bubble.append(sources);
  }
  $('messages').append(bubble);$('messages').scrollTop=$('messages').scrollHeight;
}
// getElementById is intentionally used elsewhere; the empty-state element is a class.
function removeWelcome(){document.querySelector('.welcome')?.remove();}
async function refresh(){
  if(refreshing)return;refreshing=true;
  try {
    status=await api('/status');
    const sel=$('deviceSelect');sel.replaceChildren(new Option('仅网页预览',''));
    for(const d of status.devices)sel.add(new Option(d.name+' · '+(d.online?'在线':'离线'),d.id));
    if(deviceId && !status.devices.some(d=>d.id===deviceId)){deviceId='';localStorage.removeItem('minimate-device');}
    sel.value=deviceId;const d=status.devices.find(d=>d.id===deviceId);
    const stamp=(d?.id||'')+'/'+(d?.phoneFace||0);
    if(stamp!==phoneFaceStamp || (!working && status.busy))manualPreview=false;
    phoneFaceStamp=stamp;
    if(d?.online && ((!working && !manualPreview) || captureStage==='robot')){
      const shown=captureStage==='robot'?d.desired:d.applied;
      if(labels[shown])setFace(shown);
    }
    if(wakeDevice!==deviceId||wakeName!==(d?.wakeName||'Jarvis')||wakeGreeting!==(d?.wakeGreeting??'How can I help you, sir?')){
      wakeGreeting=d?.wakeGreeting??'How can I help you, sir?';$('wakeGreeting').value=wakeGreeting;wakeDevice=deviceId;wakeName=d?.wakeName||'Jarvis';$('wakeName').value=wakeName;
    }
    $('deviceBadge').textContent=d?(d.online?'Wi-Fi 在线':'设备离线'):'未关联设备';$('deviceBadge').className='tag'+(d?.online?' online':'');
    $('ack').textContent=d?.online?`实机已回报：${labels[d.applied] || d.applied}`:d?'等待设备通过 Wi-Fi 上线':'网页预览 · 尚无实机连接';
    if(status.hosts.length){
      if(!$('backendUrl').value || $('backendUrl').value===autoBackendUrl)$('backendUrl').value=status.hosts[0];
      autoBackendUrl=status.hosts[0];
    }
    const s=status.session;
    await memoryUI.sync(s);
    if(s.sharing && status.historyVersion!==seenHistoryVersion && (!working || wakeEnabled) && memoryUI.isReady()){
      await memoryUI.reload();seenHistoryVersion=status.historyVersion;
    }
    if(!working && d && (status.mobileTask || d.stopPending || ['playing','queued','downloading'].includes(d.audio?.status))){
      phase(d.stopPending?'等待机器人确认停止':status.mobileTask?'正在处理 iPhone 消息':d.audio?.status==='playing'?'机器人正在播报':'正在传送语音');
      $('phase').dataset.remote='true';
    }else if(!working && $('phase').dataset.remote){delete $('phase').dataset.remote;phase('准备就绪');}
    $('accountBadge').textContent=s.sharing?'套餐已授权':s.status==='connected'?'未授权套餐':s.status==='connecting'?'等待授权':'未连接';
    $('accountBadge').className='tag'+(s.sharing?' online':'');
    $('accountText').textContent=s.sharing?`${s.identity?.email || s.profileLabel || '账号已连接'} · 正在使用 ChatGPT 套餐`:s.status==='connected'?'已登录，请重新授权允许使用套餐。':'使用你的 ChatGPT 账号授权。无需填写 API key。';
    $('login').textContent=s.status==='connected'?'重新授权套餐':'Continue with ChatGPT';
    $('authLink').hidden=!status.loginUrl;if(status.loginUrl)$('authLink').href=status.loginUrl;
    $('cancelLogin').hidden=!status.loginRunning;$('logout').hidden=s.status!=='connected';
    $('sttStatus').textContent=status.sttReady?'✓ Whisper 本地识别已就绪':'Whisper 尚未就绪，请先完成安装。';
    if(status.loginError)notice('登录未完成：'+status.loginError);
    if(!s.sharing){modelsProfile='';$('model').replaceChildren(new Option('登录后选择可用模型',''));}
    if(s.sharing && modelsProfile!==s.profileId && !modelLoading){
      modelLoading=true;
      try{const {models}=await api('/models');$('model').replaceChildren(...models.map(m=>new Option(m.displayName,m.slug)));modelsProfile=s.profileId;if(!models.length)notice('账号没有返回可用模型，请查看套餐用量。');}
      catch(e){notice(e.message);}finally{modelLoading=false;}
    }
    if(!migratedVoice && s.sharing && status.preferences){
      migratedVoice=true;
      const old=localStorage.getItem('minimate-neural-voice');
      const match=speechSynthesis.getVoices().find(v=>v.voiceURI===old);
      const value=match?'system:'+match.name:old;
      if(value && !status.hasVoicePreference && Array.from($('voice').options||[]).some(o=>o.value===value))await savePreference('voice',value);
    }
    showPreferences(status.preferences);
    buttons();
    if(d?.wifiMic){$('wake').textContent=d.handsFree?'关闭免按键对话':'开启免按键对话';$('wake').disabled=!d.online || (!d.handsFree && (working || status.busy));}
  }catch(e){$('deviceBadge').textContent='服务未连接';notice('本地服务不可用，请启动 MiniMate。');}finally{refreshing=false;}
}
async function finish(id,followup=false){if(id!==turn)return;clearInterval(speakingRenewal);working=false;recording=false;phase('准备就绪');$('timer').textContent='最长 60 秒';buttons();if(wakeEnabled){void listenForWake(followup);return;}try{await state('IDLE');}catch{} }
function cleanupMic(session=capture){
  if(!session)return;
  clearTimeout(session.timer);clearInterval(session.countdown);
  session.stream?.getTracks().forEach(t=>t.stop());
}
async function stopAll(){
  wakeEnabled=false;$('wakeStatus').textContent='';
  clearInterval(speakingRenewal);stopping=true;robotPlayback=false;++turn;controller?.abort();stopNeural();speechSynthesis.cancel();
  const old=capture;capture=null;captureStage='idle';
  if(old?.recorder?.state==='recording'){old.recorder.onstop=null;old.recorder.stop();}
  cleanupMic(old);
  working=false;recording=false;phase('已停止');$('timer').textContent='最长 60 秒';buttons();setFace('IDLE');
  try{await api('/stop',{method:'POST',json:{id:deviceId}});}catch(e){notice(e.message);}
  finally{stopping=false;buttons();}
}
function stopNeural(){if(neuralAudio){neuralAudio.onended=neuralAudio.onerror=neuralAudio.onplaying=null;neuralAudio.pause();neuralAudio.removeAttribute('src');neuralAudio.load();neuralAudio=undefined;}if(neuralUrl){URL.revokeObjectURL(neuralUrl);neuralUrl=undefined;}}
async function playNeural(text,id,voice,followup){
  const robotId=$('audioOutput').value!=='computer'?deviceId:'';
  controller=new AbortController();phase('正在合成自然语音');await state('THINKING');
  try{
    const res=await fetch('/api/speech',{method:'POST',headers:{'X-MiniMate-Token':token,'Content-Type':'application/json'},signal:controller.signal,body:JSON.stringify({text,voice,speed:Number($('voiceRate').value),...(robotId?{deviceId:robotId,volume:Number($('robotVolume').value)}:{})})});
    if(!res.ok)throw new Error((await res.json()).error||'语音合成失败');
    if(robotId){
      const {jobId}=await res.json();if(id!==turn)return;robotPlayback=true;phase('等待机器人下载语音');
      const started=Date.now();
      while(id===turn && Date.now()-started<125000){
        const s=await api('/status',{signal:controller.signal}),d=s.devices.find(d=>d.id===robotId);
        if(!d)throw new Error('机器人已解除关联。');
        if(!d.online)phase('连接暂时中断，等待重连并重试语音');
        if(d.audio?.id!==jobId)throw new Error('机器人播放任务已失效，请重新播放。');
        if(d.online && ['queued','downloading'].includes(d.audio.status))phase('正在下载语音；中断后会自动重试');
        if(d.online && d.audio.status==='playing'){
          setFace('SPEAKING');phase('机器人正在说话');
          if(followup && wakeEnabled){await listenForWake(true,jobId);return;}
        }
        if(d.audio.status==='done'){robotPlayback=false;await finish(id,followup);return;}
        if(['error','expired','cancelled'].includes(d.audio.status))throw new Error('机器人播放未完成：'+d.audio.status);
        await new Promise((resolve,reject)=>{const signal=controller.signal;const abort=()=>{clearTimeout(timer);reject(new DOMException('Aborted','AbortError'));};const timer=setTimeout(()=>{signal.removeEventListener('abort',abort);resolve();},500);signal.addEventListener('abort',abort,{once:true});});
      }
      if(id===turn)throw new Error('机器人播放超时。');return;
    }
    const blob=await res.blob();if(id!==turn)return;
    if(!await prepareComputerPlayback(id))return;
    stopNeural();neuralUrl=URL.createObjectURL(blob);neuralAudio=new Audio(neuralUrl);
    neuralAudio.onplaying=()=>{if(id===turn){phase('正在播放');}};
    neuralAudio.onended=()=>{if(id===turn){stopNeural();finish(id,followup);}};
    neuralAudio.onerror=()=>{if(id===turn){stopNeural();notice('播放失败，请点击再听一次。');finish(id);}};
    await neuralAudio.play();
  }catch(e){if(id===turn){robotPlayback=false;if(robotId)await api('/stop',{method:'POST',json:{id:robotId}}).catch(()=>{});stopNeural();notice(e.name==='NotAllowedError'?'浏览器阻止了自动播放，请点击再听一次。':e.message);await finish(id);}}
}
async function play(text,id,followup=false){
  const clean=text.replace(/\[([^\]]+)\]\(https?:[^)]+\)/g,'$1').replace(/https?:\/\/\S+|[^]*/g,'').replace(/[*#`]/g,'');
  const chosen=$('voice').value;
  if($('audioOutput').value!=='computer' && deviceId)return playNeural(clean,id,chosen.replace('neural:',''),followup);
  if(chosen.startsWith('system:') && !speechSynthesis.getVoices().some(v=>'system:'+v.name===chosen))return playNeural(clean,id,chosen,followup);
  if(chosen.startsWith('neural:') && !/[\u3400-\u9fff]/.test(clean))return playNeural(clean,id,chosen.slice(7),followup);
  if(chosen.startsWith('neural:'))notice('这款英式音色用于英语；本次中文回复使用系统普通话音色。');
  if(!('speechSynthesis' in window)){notice('当前浏览器不支持系统朗读，回复文字已保留。');await finish(id);return;}
  phase('准备播放');
  const u=new SpeechSynthesisUtterance(text.replace(/\[([^\]]+)\]\(https?:[^)]+\)/g,'$1').replace(/https?:\/\/\S+|[^]*/g,'').replace(/[*#`]/g,''));u.lang=/[\u3400-\u9fff]/.test(text)?'zh-CN':'en-GB';
  const voices=speechSynthesis.getVoices();u.voice=voices.find(v=>('system:'+v.name)===$('voice').value)||voices.find(v=>v.lang.replace('_','-')===u.lang && /Tingting|婷婷|Samantha|Daniel/i.test(v.name))||voices.find(v=>v.lang===u.lang && !/Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley/i.test(v.name))||null;
  if(u.voice)u.lang=u.voice.lang;
  u.rate=Number($('voiceRate').value);u.pitch=1;
  try{if(!await prepareComputerPlayback(id))return;}catch(e){notice(e.message);await finish(id);return;}
  let began=false;let timer=setTimeout(()=>{if(id===turn){speechSynthesis.cancel();notice('浏览器未开始朗读，请点击回答下方的「再听一次」。');finish(id);}},10000);
  u.onstart=()=>{if(id!==turn)return;began=true;clearTimeout(timer);timer=setTimeout(()=>{if(id===turn){speechSynthesis.cancel();notice('朗读超时，已停止。');finish(id);}},90000);phase('正在播放');};
  u.onend=()=>{clearTimeout(timer);finish(id,followup);};u.onerror=()=>{clearTimeout(timer);if(id===turn){notice(began?'朗读已中断。':'朗读未能开始，请点击「再听一次」。');finish(id);}};
  speechSynthesis.speak(u);
}
async function reply(text,id){
  if(id!==turn)return;
  phase('GPT 正在回复');await state('THINKING');
  const messages=[...history.slice(-8),{role:'user',content:text}];
  const preview=document.createElement('div');preview.className='bubble assistant';
  const caption=document.createElement('small');caption.dataset.ui='';caption.textContent='MINIMATE · 正在回复';const content=document.createElement('span');preview.append(caption,content);removeWelcome();$('messages').append(preview);
  let result;
  try{
    const res=await fetch('/api/reply',{method:'POST',headers:{'X-MiniMate-Token':token,'Content-Type':'application/json'},body:JSON.stringify({deviceId,model:$('model').value,messages:[{role:'user',content:text}],webSearch:$('webSearch').checked,reasoning:$('reasoning').value,stream:true,language:document.documentElement?.lang==='en'?'en':'zh',profileId:memoryUI.profileId()}),signal:controller.signal});
    if(!res.ok)throw new Error((await res.json()).error||'回复失败');
    const reader=res.body.getReader(),decoder=new TextDecoder();let buffer='';
    const event=line=>{if(!line.trim())return;const e=JSON.parse(line);if(e.type==='error')throw new Error(e.error);if(e.type==='delta' && id===turn){content.textContent+=e.text;$('messages').scrollTop=$('messages').scrollHeight;}if(e.type==='result')result=e;};
    try{while(true){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true});let n;while((n=buffer.indexOf('\n'))>=0){event(buffer.slice(0,n));buffer=buffer.slice(n+1);}}buffer+=decoder.decode();event(buffer);}finally{reader.releaseLock();}
    if(!result)throw new Error('回复中断，请重试。');preview.remove();
  }catch(e){if(content.textContent)caption.textContent='MINIMATE · 未完成';else preview.remove();throw e;}
  const {text:answer,citations=[],searched=false}=result;
  if(id!==turn)return;
  history=[...messages,{role:'assistant',content:answer}];removeWelcome();message('assistant',answer,citations,searched);if(result.memoryChanged)await memoryUI.reload();const spoken=result.speechText||answer;
  const asksQuestion=/[?？][\s"'”’）)\]*_]*$/u.test(spoken.trim());
  await play(spoken,id,wakeEnabled && asksQuestion);
}
$('send').onclick=async()=>{
  const text=$('draft').value.trim();if(!text || working || stopping)return;captureStage='idle';
  const id=++turn;controller=new AbortController();working=true;notice();buttons();removeWelcome();message('user',text);$('draft').value='';
  try{await reply(text,id);}catch(e){if(id===turn){$('draft').value=text;notice(e.message);await finish(id);}}
};
async function startRecording(){
  if(working || stopping)return;
  const id=++turn, session={id,chunks:[]};capture=session;captureStage='requesting';
  controller=new AbortController();const requestController=controller;
  working=true;buttons();notice();phase('等待麦克风');
  try{
    if(!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)throw new Error('请使用 Chrome 或 Edge，通过 localhost 打开页面。');
    session.stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true}});
    if(id!==turn){cleanupMic(session);return;}
    const mime=['audio/webm;codecs=opus','audio/mp4','audio/webm'].find(v=>MediaRecorder.isTypeSupported(v));
    const rec=session.recorder=new MediaRecorder(session.stream,mime?{mimeType:mime}:{});
    rec.ondataavailable=e=>{if(id===turn && e.data.size)session.chunks.push(e.data);};
    rec.onerror=()=>{if(id===turn){notice('录音失败，请检查麦克风权限。');void stopAll();}};
    rec.onstop=async()=>{
      cleanupMic(session);if(id!==turn)return;
      recording=false;captureStage='transcribing';buttons();
      try{
        phase('Whisper 正在转写');await state('THINKING');if(id!==turn)return;
        const blob=new Blob(session.chunks,{type:rec.mimeType});session.chunks=[];
        const {text}=await api('/transcribe',{method:'POST',body:blob,headers:{'Content-Type':blob.type || 'application/octet-stream'},signal:requestController.signal});
        if(id!==turn)return;
        // Only an explicit Send click may call the model. Recording creates a draft.
        $('draft').value=[$('draft').value.trim(),text].filter(Boolean).join('\n');
        capture=null;captureStage='review';await finish(id);if(id!==turn)return;
        phase('请确认文字后发送');notice('转写完成，尚未发送。可以修改文字、重新录制，确认后再点「发送」。');$('draft').focus();buttons();
      }catch(e){if(id===turn){capture=null;captureStage='idle';notice(e.message);await finish(id);}}
    };
    await state('LISTENING');if(id!==turn){cleanupMic(session);return;}
    rec.start(250);recording=true;captureStage='recording';const started=Date.now();phase('正在录音');buttons();
    session.countdown=setInterval(()=>$('timer').textContent=Math.floor((Date.now()-started)/1000)+' / 60 秒',250);
    session.timer=setTimeout(()=>{if(id===turn && rec.state==='recording')rec.stop();},60000);
  }catch(e){cleanupMic(session);if(id===turn){capture=null;captureStage='idle';notice(e.message);await finish(id);}}
}
if($('robotMic'))$('robotMic').onclick=async()=>{
  if(working || stopping)return;
  const id=++turn;working=true;controller=new AbortController();buttons();
  captureStage='robot';setFace('LISTENING');phase('正在录音，可以说话（6 秒）');
  try{
    const {text}=await api('/robot-transcribe',{method:'POST',json:{id:deviceId},signal:controller.signal});
    if(id!==turn)return;
    $('draft').value=[$('draft').value.trim(),text].filter(Boolean).join('\n');
    captureStage='review';phase('请确认文字后发送');$('draft').focus();
  }catch(e){if(id===turn){notice(e.message);phase('录音未完成');}}
  finally{if(id===turn){working=false;if(captureStage==='robot')captureStage='idle';setFace('IDLE');buttons();}}
};
$('saveWake').onclick=async()=>{
  try{
    savingWake=true;buttons();$('wakeStatus').textContent='正在准备唤醒应答';
    const {name,greeting}=await api('/wake-name',{method:'POST',json:{id:deviceId,name:$('wakeName').value.trim(),greeting:$('wakeGreeting').value.trim(),voice:$('voice').value.replace('neural:',''),speed:Number($('voiceRate').value),volume:Number($('robotVolume').value)}});
    wakeGreeting=greeting;$('wakeGreeting').value=greeting;wakeName=name;$('wakeName').value=name;$('wakeStatus').textContent='Hey '+name;
  }catch(e){notice(e.message);$('wakeStatus').textContent='';}finally{savingWake=false;buttons();}
};
async function listenForWake(followup=false,afterAudioId=0){
  const id=++turn;working=true;controller=new AbortController();buttons();notice();
  try{
    if(!afterAudioId)phase('正在连接机器人麦克风');
    const res=await fetch('/api/wake',{method:'POST',headers:{'X-MiniMate-Token':token,'Content-Type':'application/json'},body:JSON.stringify({id:deviceId,followup,afterAudioId}),signal:controller.signal});
    const resumeAfterPhone=()=>{
      phase('正在处理 iPhone 消息');setFace('IDLE');
      setTimeout(()=>{if(id===turn && wakeEnabled)void listenForWake();},1500);
    };
    if(res.status===423){resumeAfterPhone();return;}
    if(!res.ok)throw new Error((await res.json()).error);
    let question=null,buffer='';const decoder=new TextDecoder();
    const reader=res.body.getReader();
    try{while(true){
      const {value,done}=await reader.read();if(done)break;
      buffer+=decoder.decode(value,{stream:true});let n;
      while((n=buffer.indexOf('\n'))>=0){
        const e=JSON.parse(buffer.slice(0,n));buffer=buffer.slice(n+1);
        if(id!==turn)return;
        if(e.stage==='paused'){resumeAfterPhone();return;}
        if(e.error)throw new Error(e.error);
        if(e.stage==='ready'){robotPlayback=false;setFace('IDLE');phase('等待唤醒');$('wakeStatus').textContent='Hey '+e.name+' …';}
        if(e.stage==='detected'){setFace('LISTENING');phase('正在聆听');}
        if(e.stage==='greeting'){setFace('SPEAKING');phase('正在播放唤醒应答');}
        if(e.stage==='followup'){robotPlayback=false;setFace('LISTENING');phase('请直接回答');$('wakeStatus').textContent='正在等你回答（7 秒）';}
        if(e.stage==='voice'){phase('已听到你的回答');$('wakeStatus').textContent='正在收音';}
        if(e.stage==='transcribing'){setFace('THINKING');phase('Whisper 正在转写');}
        if(e.stage==='question')question=e.text;
      }
    }}finally{reader.releaseLock();}
    if(id!==turn)return;
    if(question===null)throw new Error('唤醒连接中断。');
    if(question){removeWelcome();message('user',question);await reply(question,id);}
    else await finish(id);
  }catch(e){if(id===turn){robotPlayback=false;wakeEnabled=false;notice(e.message);await finish(id);}}
}
$('wake').onclick=async()=>{
  const device=status?.devices.find(d=>d.id===deviceId);
  if(device?.wifiMic && !wakeEnabled){
    try{
      if(!device.handsFree && ($('wakeName').value.trim()!==wakeName || $('wakeGreeting').value.trim()!==wakeGreeting))throw new Error('请先保存唤醒设置。');
      await api('/settings',{method:'POST',json:{action:'handsFree',value:device.handsFree?'off':'on',id:deviceId,profileId:status.session.profileId}});
      await refresh();
    }catch(e){notice(e.message);}
    return;
  }
  if(wakeEnabled){await stopAll();return;}
  if(working||stopping)return;
  if($('wakeName').value.trim()!==wakeName||$('wakeGreeting').value.trim()!==wakeGreeting){notice('请先保存唤醒设置。');return;}
  wakeEnabled=true;await listenForWake();
};
$('record').onclick=startRecording;
$('stopRecord').onclick=()=>{if(capture?.recorder?.state==='recording'){recording=false;captureStage='transcribing';buttons();capture.recorder.stop();}};
$('restartRecord').onclick=async()=>{if(stopping)return;await stopAll();$('draft').value='';await startRecording();};
$('useTyping').onclick=async()=>{if(stopping)return;await stopAll();notice('录音已放弃，没有发送。现在可以直接打字。');phase('编辑文字');$('draft').focus();};
$('draft').oninput=buttons;
$('cancel').onclick=stopAll;
$('clear').onclick=()=>memoryUI.clear();
$('login').onclick=async()=>{try{await api('/login',{method:'POST',json:{reconsent:status?.session?.status==='connected'}});await refresh();}catch(e){notice(e.message);}};
$('cancelLogin').onclick=async()=>{await api('/cancel-login',{method:'POST'});await refresh();};
$('logout').onclick=async()=>{try{await api('/logout',{method:'POST'});history=[];await refresh();}catch(e){notice(e.message);}};
$('deviceSelect').onchange=async()=>{if(deviceId)await api('/state',{method:'POST',json:{id:deviceId,state:'IDLE'}}).catch(()=>{});deviceId=$('deviceSelect').value;localStorage.setItem('minimate-device',deviceId);manualPreview=false;refresh();};
for(const b of document.querySelectorAll('[data-face]'))b.onclick=()=>{manualPreview=true;state(b.dataset.face).catch(e=>notice(e.message));};
$('pairOpen').onclick=()=>$('pairDialog').showModal();
async function closeSerial(){resolveConfig?.(false);resolveConfig=undefined;try{await serialReader?.cancel();await serialTask;serialWriter?.releaseLock();await serialPort?.close();}catch{}serialReader=serialWriter=serialPort=undefined;}
$('pairClose').onclick=async()=>{await closeSerial();$('pairDialog').close();};
$('pairDialog').addEventListener('cancel',()=>{closeSerial();});
async function serialWrite(text){await serialWriter.write(new TextEncoder().encode(text+'\n'));}
$('serialConnect').onclick=async()=>{
  $('pairError').textContent='';
  try{
    if(!navigator.serial)throw new Error('设备配网需要桌面版 Chrome 或 Edge（Web Serial）。');
    await closeSerial();boardId='';$('provision').disabled=true;
    serialPort=await navigator.serial.requestPort();await serialPort.open({baudRate:115200});
    serialWriter=serialPort.writable.getWriter();serialReader=serialPort.readable.getReader();serialBuffer='';
    serialTask=(async()=>{const decoder=new TextDecoder();try{while(true){const {value,done}=await serialReader.read();if(done)break;serialBuffer+=decoder.decode(value,{stream:true});let n;while((n=serialBuffer.indexOf('\n'))>=0){const line=serialBuffer.slice(0,n).trim();serialBuffer=serialBuffer.slice(n+1);if(line.startsWith('MM_HELLO ')){const b=JSON.parse(line.slice(9));if(['minimate-wifi-v1','minimate-final-v1','minimate-final-face-v2'].includes(b.firmware) && /^MM-[A-F0-9]{12}$/.test(b.id)){boardId=b.id;$('serialStatus').textContent=`已识别 ${b.chip} · ${b.id}`;$('provision').disabled=false;}}if(line.startsWith('MM_NET ')){const n=JSON.parse(line.slice(7));$('serialStatus').textContent=!n.configured?'USB 已识别，尚未保存配网':n.wifi_status!==3?`配网已保存，尚未连上路由器（状态 ${n.wifi_status}，原因 ${n.disconnect_reason}）`:n.http_code===200?`Wi-Fi 已连接，电脑服务已连通 · ${n.ip}`:`Wi-Fi 已连接（${n.ip}），电脑服务未连通（HTTP ${n.http_code}）`;}
if(line==='MM_CONFIG_OK')resolveConfig?.(true);if(line.startsWith('MM_ERROR')){$('pairError').textContent=line;resolveConfig?.(false);}}if(serialBuffer.length>4096)serialBuffer='';}}catch{$('serialStatus').textContent='USB 已断开';}finally{serialReader?.releaseLock();}})();
    $('serialStatus').textContent='等待 MiniMate Wi-Fi 固件回报…';
    await serialWrite('HELLO');setTimeout(()=>{if(serialWriter && !boardId)serialWrite('HELLO').catch(()=>{});},1800);
  }catch(e){$('pairError').textContent=e.message;}
};
const b64=s=>btoa(String.fromCharCode(...new TextEncoder().encode(s)));
$('pairForm').onsubmit=async e=>{
  e.preventDefault();$('provision').disabled=true;$('pairError').textContent='';
  try{
    if(!boardId)throw new Error('请先识别设备。');
    const u=new URL($('backendUrl').value);if(u.protocol!=='http:' || !/^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(u.hostname) || u.pathname!=='/' || u.search || u.hash || u.username || u.password)throw new Error('第一版请使用电脑的局域网 HTTP 地址，例如 http://192.168.1.10:8788。');
    if(new TextEncoder().encode($('ssid').value).length>32)throw new Error('Wi-Fi 名称超过 32 字节。');
    const password=$('wifiPassword').value;if(password && (new TextEncoder().encode(password).length<8 || new TextEncoder().encode(password).length>63))throw new Error('Wi-Fi 密码应为 8–63 字节。');
    const {token:deviceToken}=await api('/devices',{method:'POST',json:{id:boardId,name:$('deviceName').value}});
    let timeout;const acknowledged=new Promise(resolve=>{resolveConfig=resolve;timeout=setTimeout(()=>resolve(false),8000);});
    await serialWrite(`CONFIG|${b64($('ssid').value)}|${b64(password)}|${b64(u.origin)}|${deviceToken}`);
    const ok=await acknowledged;clearTimeout(timeout);resolveConfig=undefined;if(!ok)throw new Error('板子未确认保存，点击重试配网。');
    deviceId=boardId;localStorage.setItem('minimate-device',deviceId);$('wifiPassword').value='';
    $('serialStatus').textContent='配置已保存。正在等待 Wi-Fi 上线…';notice('配网已保存。设备显示「Wi-Fi 在线」才代表实际连接成功。');await refresh();
  }catch(e){$('pairError').textContent=e.message;}finally{$('provision').disabled=!boardId;}
};
window.addEventListener('pagehide',()=>{cleanupMic();controller?.abort();stopNeural();speechSynthesis.cancel();if(deviceId && working)fetch('/api/stop',{method:'POST',headers:{'X-MiniMate-Token':token,'Content-Type':'application/json'},body:JSON.stringify({id:deviceId}),keepalive:true}).catch(()=>{});});
let macVoices=[], migratedVoice=false;
function loadVoices(){
  const selected=$('voice').value||localStorage.getItem('minimate-neural-voice')||'neural:bm_fable';
  $('voice').replaceChildren(new Option('Fable · 英式男声（本地 AI）','neural:bm_fable'),new Option('George · 英式男声（本地 AI）','neural:bm_george'),new Option('系统语音 · 自动',''),...macVoices.map(v=>new Option(v.name,v.value)));
  $('voice').value=selected;
}
speechSynthesis.addEventListener('voiceschanged',loadVoices);loadVoices();
for(const key of ['model','reasoning','voiceRate','audioOutput','robotVolume','voice','webSearch']){
  $(key).onchange=()=>{if(key==='voice')localStorage.setItem('minimate-neural-voice',$('voice').value);
    void savePreference(key,key==='webSearch'?($('webSearch').checked?'on':'off'):$(key).value);};
}
$('previewVoice').onclick=()=>{if(!working){working=true;buttons();play('Good evening. Everything is ready. Tell me what you have in mind, and we will take it from there.',++turn);}};
token=(await (await fetch('/bootstrap')).json()).token;
try{macVoices=(await api('/system-voices')).voices||[];loadVoices();}catch{}
await refresh();setInterval(refresh,1800);
if(window.WebSocket){
  const subscribe=()=>{const ws=new WebSocket('ws://'+location.host+'/events',token);ws.onmessage=refresh;ws.onclose=()=>setTimeout(subscribe,3000);};
  subscribe();
}
let phoneExpiry, phoneListTimer;
async function phoneList(){
  try {
    const {phones}=await api('/phones');
    $('phoneList').replaceChildren();
    for(const phone of phones){
      const row=document.createElement('p'), revoke=document.createElement('button');
      row.append(document.createTextNode(phone.label+' '));revoke.textContent='解除配对';
      revoke.onclick=async()=>{try{await api('/phones',{method:'POST',json:{id:phone.id}});await phoneList();}catch(e){$('phoneHint').textContent=e.message;}};
      row.append(revoke);$('phoneList').append(row);
    }
  }catch(e){$('phoneHint').textContent=e.message;}
}
$('newCode').onclick=async()=>{
  $('newCode').disabled=true;
  try {
    const code=await api('/phone-pair',{method:'POST',json:{}});
    clearTimeout(phoneExpiry);$('phoneCode').src=code.image;$('phoneCode').hidden=false;
    $('phoneHint').textContent='二维码两分钟内有效，可使用一次。';
    phoneExpiry=setTimeout(()=>{$('phoneCode').hidden=true;$('phoneHint').textContent='配对码已过期，请重新生成。';},Math.max(0,code.expires-Date.now()));
  }catch(e){$('phoneHint').textContent=e.message;}
  finally{$('newCode').disabled=false;}
};
$('phoneOpen').onclick=()=>{$('phoneDialog').showModal();void phoneList();void $('newCode').onclick();phoneListTimer=setInterval(phoneList,3000);};
$('phoneClose').onclick=()=>$('phoneDialog').close();
$('phoneDialog').addEventListener('close',()=>{clearInterval(phoneListTimer);clearTimeout(phoneExpiry);$('phoneCode').hidden=true;});

setInterval(()=>{if(deviceId && (working||manualPreview) && captureStage!=='robot' && !robotPlayback && currentState!=='IDLE')api('/state',{method:'POST',json:{id:deviceId,state:currentState}}).catch(()=>{});},3000);
