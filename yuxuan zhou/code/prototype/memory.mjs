import { DatabaseSync } from 'node:sqlite';
import { chmodSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const invalid = message => Object.assign(new Error(message), {status:400});
export function memoryCommand(text) {
  const s=text.trim();
  if (/^(?:你记得我什么|你记住了什么|查看记忆|what do you remember about me|show (?:my )?memories)[？?。.!！]*$/i.test(s)) return {kind:'list'};
  let m=s.match(/^(?:请)?(?:记住|记一下)[：:\s，,]*(.+)$/s) || s.match(/^remember(?: that)?[\s:]+(.+)$/is);
  if(m) return {kind:'save',text:m[1].trim()};
  m=s.match(/^(?:请)?(?:忘掉|忘记)[：:\s，,]*(.+)$/s) || s.match(/^forget[\s:]+(.+)$/is);
  return m?{kind:'forget',text:m[1].trim()}:null;
}
export function createMemoryStore(file) {
  const db=new DatabaseSync(file);
  chmodSync(file,0o600);
  db.exec(`PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON;
    CREATE TABLE IF NOT EXISTS preferences (account TEXT NOT NULL, key TEXT NOT NULL,value TEXT NOT NULL, PRIMARY KEY(account,key));
    CREATE TABLE IF NOT EXISTS memories (id TEXT PRIMARY KEY, account TEXT NOT NULL, content TEXT NOT NULL,
      source TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(account,content));
    CREATE TABLE IF NOT EXISTS turns (id INTEGER PRIMARY KEY, account TEXT NOT NULL, user_text TEXT NOT NULL,
      answer TEXT NOT NULL, metadata TEXT NOT NULL, kind TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS turns_account ON turns(account,id);`);
  const list=account=>db.prepare('SELECT id,content,source,created_at AS createdAt,updated_at AS updatedAt FROM memories WHERE account=? ORDER BY updated_at DESC,id').all(account);
  const validate=text=>{if(typeof text!=='string'||!text.trim()||text.trim().length>600)throw invalid('记忆内容应为 1–600 个字符。');return text.trim();};
  const transaction=fn=>{db.exec('BEGIN IMMEDIATE');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}};
  const purgeMentions=(account,content)=>db.prepare('DELETE FROM turns WHERE account=? AND (instr(user_text,?)>0 OR instr(answer,?)>0)').run(account,content,content);
  function save(account,text,id,source='manual') {
    const content=validate(text), now=new Date().toISOString();
    if(id){
      const old=db.prepare('SELECT content FROM memories WHERE account=? AND id=?').get(account,id);
      if(!old)throw Object.assign(new Error('记忆不存在。'),{status:404});
      const duplicate=list(account).find(m=>m.content===content && m.id!==id);
      if(duplicate)throw invalid('这条记忆已经存在。');
      if(old.content!==content)purgeMentions(account,old.content);
      db.prepare('UPDATE memories SET content=?,updated_at=? WHERE account=? AND id=?').run(content,now,account,id);
    }else{
      const existing=list(account).find(m=>m.content===content);
      if(existing)return existing;
      if(list(account).length>=100)throw invalid('最多保存 100 条记忆，请先整理。');
      id=randomUUID();db.prepare('INSERT INTO memories VALUES (?,?,?,?,?,?)').run(id,account,content,source,now,now);
    }
    return list(account).find(m=>m.id===id);
  }
  function remove(account,id) {
    const row=db.prepare('SELECT content FROM memories WHERE account=? AND id=?').get(account,id);
    if(!row)throw Object.assign(new Error('记忆不存在。'),{status:404});
    purgeMentions(account,row.content);
    db.prepare('DELETE FROM memories WHERE account=? AND id=?').run(account,id);
  }
  function append(account,user,answer,kind='chat',source) {
    db.prepare('INSERT INTO turns(account,user_text,answer,metadata,kind,created_at) VALUES (?,?,?,?,?,?)').run(account,user,answer.text,JSON.stringify({source,citations:answer.citations||[],searched:answer.searched===true}),kind,new Date().toISOString());
  }
  function history(account,limit=100,context=false) {
    const rows=db.prepare(`SELECT * FROM turns WHERE account=? ${context?"AND kind='chat'":''} ORDER BY id DESC LIMIT ?`).all(account,limit).reverse();
    return rows.flatMap(r=>{
      const metadata=JSON.parse(r.metadata);
      const info={createdAt:r.created_at,source:metadata.source};
      return [{...info,id:r.id+'-user',role:'user',content:r.user_text},
        {...info,id:r.id+'-assistant',role:'assistant',content:r.answer,...metadata}];
    });
  }
  function context(account,query) {
    const terms=new Set((query.toLowerCase().match(/[a-z0-9]{2,}|[\u3400-\u9fff]/g)||[]));
    return list(account).map(m=>({...m,score:[...terms].filter(t=>m.content.toLowerCase().includes(t)).length}))
      .sort((a,b)=>b.score-a.score).slice(0,8).reduce((out,m)=>out.join('').length+m.content.length<=3000?[...out,m.content]:out,[]);
  }
  function command(account,text,language='zh',source) {
    const cmd=memoryCommand(text);if(!cmd)return null;
    const en=language==='en';
    return transaction(()=>{
      let answer;
      if(cmd.kind==='save') {save(account,cmd.text,undefined,'explicit');answer=en?'Remembered. You can review or edit it in Memory.':'记住了。你可以在「记忆」里查看或修改。';}
      if(cmd.kind==='list') {const items=list(account);answer=items.length?(en?'Here is what I remember:\n':'我记住了这些：\n')+items.map((m,i)=>`${i+1}. ${m.content}`).join('\n'):(en?'I have no saved memories yet.':'目前还没有保存长期记忆。');}
      if(cmd.kind==='forget') {
        const items=list(account), needle=cmd.text.replace(/[。.!！]$/,'');
        if(!needle.trim())throw invalid('请明确要忘掉的记忆内容。');
        const exact=items.filter(m=>m.content===cmd.text||m.content.replace(/[。.!！]$/,'')===needle||m.id===needle);
        const matches=exact.length?exact:items.filter(m=>m.content.toLowerCase().includes(needle.toLowerCase()));
        if(matches.length===1){remove(account,matches[0].id);answer=en?'Forgot that memory and removed chat entries containing its exact text.':'已删除这条记忆，并移除包含其原文的聊天记录。';}
        else answer=matches.length?(en?'Several memories match. Please select the one to delete in Memory.':'有多条记忆匹配，请在「记忆」中选择要删除的那条。'):(en?'No matching memory found. You can review saved entries in Memory.':'没有找到匹配的记忆，可以在「记忆」中查看已保存的内容。');
      }
      const result={text:answer,citations:[],searched:false,memoryChanged:cmd.kind!=='list',...(cmd.kind==='list'?{speechText:en?'You can review my saved memories in the Memory panel.':'你可以在记忆面板中查看我保存的内容。'}:{})};
      append(account,text,result,'command',source);return result;
    });
  }
  return {list,history,context,command,append,
    preferences:owner=>Object.fromEntries(db.prepare('SELECT key,value FROM preferences WHERE account=?').all(owner).map(r=>[r.key,r.value])),
    putPreference:(owner,key,value)=>db.prepare('INSERT OR REPLACE INTO preferences(account,key,value) VALUES (?,?,?)').run(owner,key,value),
    save:(...args)=>transaction(()=>save(...args)),remove:(...args)=>transaction(()=>remove(...args)),
    clear:account=>db.prepare('DELETE FROM turns WHERE account=?').run(account),close:()=>db.close()};
}
