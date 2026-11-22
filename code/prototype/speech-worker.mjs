// Local neural synthesis. No account tokens or conversation history enter this worker.
import { parentPort } from 'node:worker_threads';
import { KokoroTTS, TextSplitterStream } from 'kokoro-js';
import { env } from '@huggingface/transformers';
env.cacheDir = new URL('./.runtime/tts-cache/',import.meta.url).pathname;
let model;
parentPort.on('message',async({text,voice,speed,warm})=>{
 try{
  model ??= KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX',{dtype:'fp32',device:'cpu'});
  const tts=await model.catch(e=>{model=undefined;throw e;});
  if(warm)return;
  const pieces=[];let length=0;
  // stream() handles the model's token limit without silently truncating long replies.
  const splitter=new TextSplitterStream();
  // Explicitly close the input: kokoro-js 1.2.1 leaves string streams open.
  const bounded=text.match(/.{1,250}(?:\s|$)|.{1,250}/gs)||[];
  for(const chunk of bounded)splitter.push(chunk+'\n');
  splitter.close();
  for await(const {audio} of tts.stream(splitter,{voice,speed})) {pieces.push(audio.audio);length+=audio.audio.length;}
  if(!length)throw new Error('Empty speech');
  const wav=Buffer.alloc(44+length*2);
  wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
  wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(24000,24);wav.writeUInt32LE(48000,28);wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(length*2,40);
  let offset=44;for(const piece of pieces)for(const sample of piece){wav.writeInt16LE(Math.round(Math.max(-1,Math.min(1,sample))*32767),offset);offset+=2;}
  parentPort.postMessage({wav});
 }catch{if(!warm)parentPort.postMessage({error:'本地语音合成失败，请重试或选择系统音色。'});}
});
