import { KokoroTTS } from 'kokoro-js';
import { env } from '@huggingface/transformers';
env.cacheDir = new URL('../.runtime/tts-cache/',import.meta.url).pathname;
const tts=await KokoroTTS.from_pretrained('onnx-community/Kokoro-82M-v1.0-ONNX',{dtype:'fp32',device:'cpu'});
for(const voice of ['bm_fable','bm_george']){
 const started=Date.now();
 const audio=await tts.generate('Good evening. What would you like to work on? Tell me what you have in mind, and we can take it from there.',{voice,speed:1});
 await audio.save(new URL(`../.runtime/previews/${voice}.wav`,import.meta.url).pathname);
 console.log(voice,Date.now()-started,'ms');
}
