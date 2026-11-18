import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFile} from 'node:fs/promises';
const source=(await readFile(new URL('../public/app.js',import.meta.url),'utf8')).replace("import { initI18n } from './i18n.js';", 'const initI18n = () => {};').replace("import { createFace } from './face.js';", 'const createFace = () => ({setState(){}});').replace("import { createMemoryUI } from './memory-ui.js';", 'const createMemoryUI = () => ({sync:async()=>{},controls(){},isReady:()=>true,profileId:()=>"test",reload:async()=>{}});');
const deferred=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
async function harness(){
 const nodes=new Map(),calls=[],recorders=[],streams=[],transcriptions=[];
 const node=id=>{if(!nodes.has(id))nodes.set(id,{value:id==='model'?'gpt-6.2-sol':id==='reasoning'?'low':id==='voiceRate'?'1':'',textContent:'',remove(){},checked:true,dataset:{},hidden:false,children:[],replaceChildren(...v){this.children=v;if(v[0]?.value)this.value=v[0].value;},append(...v){this.children.push(...v);},add(v){this.children.push(v);},focus(){this.focused=true;},addEventListener(){},getTracks(){return[];}});return nodes.get(id);};
 class Recorder{static isTypeSupported(){return true;}constructor(stream){this.stream=stream;this.mimeType='audio/webm';this.state='inactive';recorders.push(this);}start(){this.state='recording';}stop(){this.state='inactive';this.ondataavailable?.({data:new Blob(['test audio'])});this.stopped=this.onstop?.();}}
 let getMedia=async()=>{const s={stopped:false,getTracks(){return[{stop(){s.stopped=true;}}];}};streams.push(s);return s;};
 const ctx={console,Blob,AbortController,TextEncoder,TextDecoder,URL,Date,Math,JSON,RegExp,String,Number,Uint8Array,setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,clearInterval(){},localStorage:{getItem(){return null;},setItem(){},removeItem(){}},Option:class{constructor(text,value){this.text=text;this.value=value;}},document:{getElementById:node,querySelectorAll:()=>[],querySelector:()=>null,createElement:()=>node(Symbol()),createTextNode:text=>text},navigator:{mediaDevices:{getUserMedia:()=>getMedia()}},MediaRecorder:Recorder,speechSynthesis:{cancel(){},getVoices:()=>[],addEventListener(){}},window:{MediaRecorder:Recorder,addEventListener(){}},fetch:async(url,options={})=>{
 calls.push(url);let data={};
 if(url==='/bootstrap')data={token:'test'};
 if(url==='/api/status')data={sttReady:true,session:{sharing:true,profileId:'test'},devices:[],hosts:[]};
 if(url==='/api/reply')return new Response(JSON.stringify({type:'delta',text:'Ready to help.'})+'\n'+JSON.stringify({type:'result',text:'Ready to help.',citations:[],searched:false})+'\n');
 if(url==='/api/models')data={models:[{slug:'gpt-6.2-sol',displayName:'model'}]};
 if(url==='/api/transcribe'){const d=deferred();transcriptions.push(d);data=await d.promise;}
 return {ok:true,json:async()=>data};
 }};
 await vm.runInNewContext(`(async()=>{${source}})()`,ctx);
 return {node,calls,recorders,streams,transcriptions,setMedia(fn){getMedia=fn;}};
}
const tick=()=>new Promise(r=>setImmediate(r));
test('recording only creates editable draft; it never sends to the model',async()=>{
 const h=await harness();h.node('draft').value='Existing note';await h.node('record').onclick();assert.equal(h.node('draft').readOnly,true);
 h.node('stopRecord').onclick();await tick();assert.equal(h.transcriptions.length,1);h.transcriptions[0].resolve({text:'Recognised words'});await h.recorders[0].stopped;
 assert.equal(h.node('draft').value,'Existing note\nRecognised words');assert.equal(h.node('draft').readOnly,false);assert.equal(h.node('send').disabled,false);assert.equal(h.node('phase').textContent,'请确认文字后发送');assert.ok(!h.calls.includes('/api/reply'));assert.equal(h.streams[0].stopped,true);
 h.node('draft').value='Edited before sending';await h.node('send').onclick();assert.equal(h.calls.filter(x=>x==='/api/reply').length,1);
});
test('restart discards first capture and only transcribes replacement',async()=>{
 const h=await harness();await h.node('record').onclick();await h.node('restartRecord').onclick();assert.equal(h.recorders.length,2);assert.equal(h.streams[0].stopped,true);assert.equal(h.transcriptions.length,0);
 h.node('stopRecord').onclick();await tick();h.transcriptions[0].resolve({text:'Second take'});await h.recorders[1].stopped;assert.equal(h.node('draft').value,'Second take');assert.ok(!h.calls.includes('/api/reply'));
});
test('switching to typing preserves draft and rejects late transcription',async()=>{
 const h=await harness();await h.node('record').onclick();h.node('stopRecord').onclick();await tick();await h.node('useTyping').onclick();h.node('draft').value='Typed instead';h.node('draft').oninput();h.transcriptions[0].resolve({text:'Stale recording'});await h.recorders[0].stopped;assert.equal(h.node('draft').value,'Typed instead');assert.equal(h.node('send').disabled,false);assert.ok(!h.calls.includes('/api/reply'));
});
test('a late microphone permission result cannot stop a restarted microphone',async()=>{
 const h=await harness(),late=deferred();h.setMedia(()=>late.promise);const first=h.node('record').onclick();
 const fresh={stopped:false,getTracks(){return[{stop(){fresh.stopped=true;}}];}};h.setMedia(async()=>fresh);await h.node('restartRecord').onclick();
 const old={stopped:false,getTracks(){return[{stop(){old.stopped=true;}}];}};late.resolve(old);await first;assert.equal(old.stopped,true);assert.equal(fresh.stopped,false);assert.equal(h.node('stopRecord').hidden,false);await h.node('cancel').onclick();
});
