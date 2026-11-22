import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

export async function encodeRobotMP3(pcm,signal){
 const task=promisify(execFile)('/opt/homebrew/bin/ffmpeg',[
   '-hide_banner','-loglevel','error','-f','s16le','-ar','24000','-ac','1','-i','pipe:0',
   '-codec:a','libmp3lame','-b:a','64k','-write_xing','0','-id3v2_version','0','-f','mp3','pipe:1'
 ],{signal,encoding:'buffer',timeout:15000,maxBuffer:1024*1024});
 // An aborted encoder may close stdin while Node is still writing PCM.
 task.child.stdin.on('error',()=>{});
 task.child.stdin.end(pcm);
 const {stdout}=await task;
 if(!stdout.length || stdout.length%192)throw new Error('语音编码失败。');
 return stdout;
}

// Preserve Kokoro's 24 kHz samples; only apply a bounded playback gain.
export function robotPCM(wav,volume=0.12){
 if(!Buffer.isBuffer(wav)||wav.length<44||wav.toString('ascii',0,4)!=='RIFF'||wav.toString('ascii',8,12)!=='WAVE')throw new Error('无效的语音 WAV。');
 let format,data;
 for(let offset=12;offset+8<=wav.length;){const size=wav.readUInt32LE(offset+4),start=offset+8;if(start+size>wav.length)throw new Error('语音文件不完整。');const tag=wav.toString('ascii',offset,offset+4);if(tag==='fmt ')format=wav.subarray(start,start+size);if(tag==='data')data=wav.subarray(start,start+size);offset=start+size+(size&1);}
 if(!format||format.length<16||format.readUInt16LE(0)!==1||format.readUInt16LE(2)!==1||format.readUInt32LE(4)!==24000||format.readUInt16LE(14)!==16||!data?.length||data.length%2)throw new Error('机器人需要 24 kHz 单声道 PCM16。');
 if(data.length>24000*2*60)throw new Error('机器人单次语音最长 60 秒，请缩短回答。');
 if(!Number.isFinite(volume)||volume<0.05||volume>0.5)throw new Error('机器人音量应为 5%–50%。');
 const pcm=Buffer.alloc(data.length);for(let i=0;i<data.length;i+=2)pcm.writeInt16LE(Math.round(data.readInt16LE(i)*volume),i);
 return pcm;
}

export function pcmCRC(bytes){
 let crc=0xffffffff;for(const byte of bytes){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
 return ((crc^0xffffffff)>>>0).toString(16).padStart(8,'0');
}
