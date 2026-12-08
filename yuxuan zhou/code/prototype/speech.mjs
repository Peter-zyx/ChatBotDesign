import {Worker} from 'node:worker_threads';
let worker, pending=false;
export function warmSpeech(){
 if(worker)return;
 const w=new Worker(new URL('./speech-worker.mjs',import.meta.url));
 worker=w;
 w.on('error',()=>{if(worker===w)worker=undefined;});
 w.unref();
 w.postMessage({warm:true});
}
export async function synthesizeSpeech(text,voice,speed,signal){
 signal.throwIfAborted();
 if(pending)throw new Error('语音合成忙，请稍候。');
 pending=true;
 warmSpeech();
 const w=worker;
 return new Promise((resolve,reject)=>{
  const cleanup=()=>{pending=false;w.off('message',done);w.off('error',error);w.off('exit',exit);signal.removeEventListener('abort',abort);w.unref();};
  const done=({wav,error:message})=>{cleanup();message?reject(new Error(message)):resolve(Buffer.from(wav));};
  const error=()=>{cleanup();worker=undefined;reject(new Error('语音引擎异常，请重试。'));};
  const exit=()=>error();
  const abort=()=>{cleanup();worker=undefined;void w.terminate();reject(new DOMException('Aborted','AbortError'));};
  w.ref();w.once('message',done);w.once('error',error);w.once('exit',exit);signal.addEventListener('abort',abort,{once:true});
  w.postMessage({text,voice,speed});
 });
}
