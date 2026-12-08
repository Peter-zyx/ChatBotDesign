import https from 'node:https';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash, X509Certificate } from 'node:crypto';
import { readFile, mkdir, mkdtemp, rename, rm, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { hostname } from 'node:os';
import { WebSocketServer } from 'ws';
import QRCode from 'qrcode';

const exec = promisify(execFile);
const digest = value => createHash('sha256').update(value).digest('hex');
const secret = () => randomBytes(32).toString('hex');
const failure = (message, status) => Object.assign(new Error(message), { status });

async function identity(directory) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const pem = join(directory, 'identity');
  const load = async () => ({ key: await readFile(join(pem, 'key')), cert: await readFile(join(pem, 'cert')) });
  try { return await load(); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const temp = await mkdtemp(join(directory, 'tls-'));
  try {
    await exec('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-days', '3650',
      '-subj', '/CN=MiniMate Companion', '-keyout', join(temp,'key'), '-out', join(temp,'cert')]);
    await rename(temp, pem);
  } finally { await rm(temp, { recursive: true, force: true }); }
  return load();
}

export async function openCompanion({ directory, port, account, snapshot, command, object, json, now }) {
  const credentials = await identity(directory);
  const fingerprint = digest(new X509Certificate(credentials.cert).raw);
  const db = new DatabaseSync(join(directory,'phones.sqlite'));
  await chmod(join(directory,'phones.sqlite'), 0o600);
  db.exec('CREATE TABLE IF NOT EXISTS phones (hash TEXT PRIMARY KEY, owner TEXT NOT NULL, label TEXT NOT NULL, created INTEGER NOT NULL)');
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 128 });
  let invitation;
  // iOS can lose a response after the robot has accepted a turn. Reuse the original result on retry.
  const requests=new Map();
  function runOnce(phone,data) {
    if(data.action!=='message')return command(phone.owner,data);
    if(typeof data.requestId!=='string' || !/^[a-f0-9-]{36}$/i.test(data.requestId))throw failure('消息标识无效。',400);
    const key=phone.hash+'/'+data.requestId, payload=JSON.stringify([data.id,data.text]);
    const previous=requests.get(key);
    if(previous){
      if(previous.payload!==payload)throw failure('消息标识已被使用。',409);
      return previous.result;
    }
    if(requests.size>=256)requests.delete(requests.keys().next().value);
    const result=command(phone.owner,data).catch(error=>{requests.delete(key);throw error;});
    requests.set(key,{payload,result});
    return result;
  }
  function phoneFor(req) {
    const match = /^Bearer ([a-f0-9]{64})$/.exec(req.headers.authorization || '');
    const row = match && db.prepare('SELECT * FROM phones WHERE hash=?').get(digest(match[1]));
    if (!row) throw failure('配对已解除，请重新扫码。', 401);
    return row;
  }
  async function current(row) {
    const owner=await account().catch(e=>{if(e.status===401)throw failure('请在 Mac 登录配对时的账户。',403);throw e;});
    if (owner !== row.owner) throw failure('请在 Mac 切换回配对时的账户。', 403);
  }
  const server = https.createServer({ ...credentials, minVersion:'TLSv1.2' }, async (req,res) => {
    try {
      if (req.headers.origin) throw failure('仅供配对 App 使用。',403);
      if (req.method === 'POST' && req.url === '/pair') {
        const data = await object(req);
        const owner = await account();
        if (!invitation || invitation.owner !== owner || now() >= invitation.expires || data.code !== invitation.code)
          throw failure('二维码已失效，请在 Mac 重新生成。', 403);
        invitation = undefined;
        const token = secret();
        db.prepare('INSERT INTO phones VALUES (?,?,?,?)').run(digest(token),owner,String(data.label || 'iPhone').slice(0,60),now());
        return json(res,{token});
      }
      const phone = phoneFor(req);
      await current(phone);
      if (req.method === 'GET' && req.url === '/snapshot') return json(res, snapshot(phone.owner,req.headers['x-minimate-revision']));
      if (req.method === 'POST' && req.url === '/command') {
        const data = await object(req);
        await current(phoneFor(req));
        return json(res, await runOnce(phone,data));
      }
      throw failure('Unknown route',404);
    } catch (e) { if (!res.destroyed) json(res,{error:e.message},e.status || 500); }
  });
  server.on('upgrade', async (req,socket,head) => {
    try {
      if (req.url !== '/events' || req.headers.origin) throw Error();
      const phone = phoneFor(req);
      await current(phone);
      phoneFor(req);
      sockets.handleUpgrade(req,socket,head,ws=>{
        ws.phone = phone.hash;
        ws.on('error',()=>ws.terminate());
        ws.on('message',()=>ws.close(1008));
        ws.send('sync');
      });
    } catch { socket.destroy(); }
  });
  server.requestTimeout = 15000;
  try {
    await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(port,'0.0.0.0',resolve);});
  } catch (e) { db.close(); throw e; }
  let host;
  try { host = (await exec('/usr/sbin/scutil',['--get','LocalHostName'])).stdout.trim()+'.local'; }
  catch { host = hostname(); }
  return {
    server,
    async invite(owner, address = host) {
      const code = secret(), expires = now()+120000;
      invitation = {code,expires,owner};
      const origin = 'https://'+address+':'+server.address().port;
      const payload = JSON.stringify({v:1,origin,pin:fingerprint,code});
      return {image:await QRCode.toDataURL(payload,{width:320,margin:4}),expires,origin};
    },
    phones:owner=>db.prepare('SELECT hash AS id,label,created FROM phones WHERE owner=? ORDER BY created').all(owner),
    revoke(owner,id) {
      db.prepare('DELETE FROM phones WHERE owner=? AND hash=?').run(owner,id);
      for (const ws of sockets.clients) if (ws.phone === id) ws.close(1008);
    },
    notify() { for (const ws of sockets.clients) if (ws.readyState === 1 && !ws.bufferedAmount) ws.send('sync'); },
    async close() {
      for (const ws of sockets.clients) ws.terminate();
      sockets.close();
      await new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
      db.close();
    }
  };
}
