// Each capture owns a short-lived, authenticated device connection and worker.
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';

export function openWifiMic(executable,args,signal) {
  const child=spawn(executable,args,{stdio:['pipe','pipe','pipe','pipe'],signal,
    env:{...process.env,MINIMATE_WIFI_MIC:'1'}});
  const session={key:randomBytes(16).toString('hex'),child,socket:null};
  let output=[],size=0,errors='';
  const timeout=setTimeout(()=>child.kill(),12000);
  session.attach=(socket)=>{
    if(session.socket)return false;
    clearTimeout(timeout);
    session.socket=socket;
    const channel=child.stdio[3];
    // The board can close immediately after WAKE OFF while Python is still
    // finishing its WAV on stdout. Deliver EOF without interrupting that write.
    socket.on('error',()=>channel.end());
    socket.once('close',()=>channel.end());
    channel.on('error',()=>socket.destroy());
    socket.write('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: minimate-mic\r\n\r\n');
    socket.pipe(channel).pipe(socket);
    return true;
  };
  child.stdout.on('data',part=>{
    size+=part.length;
    if(size>512000)child.kill();else output.push(part);
  });
  child.stderr.on('data',part=>{errors=(errors+part).slice(-2048);});
  session.result=new Promise((resolve,reject)=>{
    child.once('error',reject);
    child.once('close',(code,killed)=>{
      clearTimeout(timeout);session.socket?.destroy();
      if(code===0 && !killed && !signal.aborted && session.socket && size<=512000)resolve({stdout:Buffer.concat(output)});
      else reject(new Error(errors.trim().split('\n').at(-1)||'Wi-Fi microphone session ended'));
    });
  });
  return session;
}
