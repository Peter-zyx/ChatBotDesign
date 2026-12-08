import assert from 'node:assert/strict';
import {once} from 'node:events';
import net from 'node:net';
import test from 'node:test';
import {openWifiMic} from '../wifi-mic.mjs';

test('closing the board link after WAKE OFF preserves the complete worker output',async()=>{
  const worker=openWifiMic(process.execPath,['-e',`
    const channel=new (require('node:net').Socket)({fd:3});
    channel.once('data',()=>{channel.write('WAKE OFF\\n');});
    channel.on('end',()=>{setTimeout(()=>process.stdout.write(Buffer.alloc(208044)),30);});
  `],new AbortController().signal);
  const server=net.createServer(s=>worker.attach(s));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const board=net.connect(server.address().port,'127.0.0.1');
  let received='';
  board.on('data',data=>{
    received+=data;
    if(received.includes('WAKE OFF'))board.end();
    else if(received.includes('101 Switching Protocols'))board.write('MM_WAVE test\n');
  });
  try{assert.equal((await worker.result).stdout.length,208044);}
  finally{board.destroy();server.close();}
});
