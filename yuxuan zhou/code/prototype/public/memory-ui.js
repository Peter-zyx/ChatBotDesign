import { translate } from './i18n.js';
const $=id=>document.getElementById(id);
const t=text=>translate(text,document.documentElement.lang==='en'?'en':'zh');
export function createMemoryUI({api,renderHistory,isBusy,onReady}) {
  let owner='',ready=false,loading=false,entries=[],epoch=0,editing='';
  function controls(){
    const disabled=!owner||!ready||isBusy()||loading;
    for(const id of ['memorySave','memoryDraft','memoryCancel'])$(id).disabled=disabled;
    for(const b of $('memoryList').querySelectorAll('button'))b.disabled=disabled;
  }
  function resetEditor(){editing='';$('memoryDraft').value='';$('memorySave').textContent='保存记忆';$('memoryCancel').hidden=true;}
  function draw(){
    $('memoryCount').textContent=String(entries.length);
    $('memoryList').replaceChildren();
    $('memoryHint').textContent=!owner?'连接账户后即可使用长期记忆。':'只保存你明确要求记住的内容。相关记忆会随请求发送给模型。';
    for(const entry of entries){
      const row=document.createElement('div');row.className='memory-entry';
      const content=document.createElement('p');content.dataset.userContent='';content.textContent=entry.content;
      const meta=document.createElement('small');meta.textContent=entry.updatedAt.slice(0,10);
      const actions=document.createElement('div');actions.className='memory-actions';
      const edit=document.createElement('button');edit.type='button';edit.textContent='编辑';edit.onclick=()=>{editing=entry.id;$('memoryDraft').value=entry.content;$('memorySave').textContent='更新记忆';$('memoryCancel').hidden=false;$('memoryDraft').focus();};
      const remove=document.createElement('button');remove.type='button';remove.textContent='删除';remove.onclick=async()=>{
        if(!window.confirm(t('删除这条记忆？包含其原文的聊天记录也会移除；其他改写或引用需要另行清空对话。')))return;
        await mutate({action:'delete',id:entry.id});
      };
      actions.append(edit,remove);row.append(content,meta,actions);$('memoryList').append(row);
    }
    controls();
  }
  async function reload(){
    const version=epoch,account=owner;if(!account)return;
    const [memory,history]=await Promise.all([api('/memory'),api('/history')]);
    if(version!==epoch || owner!==account)return;
    if(memory.profileId!==account || history.profileId!==account)throw new Error('账户已改变，请重新发送。');
    entries=memory.memories;renderHistory(history.messages);ready=true;draw();
  }
  async function mutate(payload){
    loading=true;controls();onReady();$('memoryError').textContent='';
    try{await api('/memory',{method:'POST',json:{...payload,profileId:owner}});resetEditor();await reload();}
    catch(e){$('memoryError').textContent=e.message;}
    finally{loading=false;controls();onReady();}
  }
  $('memorySave').onclick=()=>mutate({action:'save',content:$('memoryDraft').value,...(editing?{id:editing}:{})});
  $('memoryCancel').onclick=resetEditor;
  async function sync(session){
    const next=session?.status==='connected' && session.sharing?session.profileId||'':'';
    if(next!==owner){epoch++;owner=next;ready=false;entries=[];resetEditor();renderHistory([]);$('draft').value='';draw();}
    if(owner && !ready && !loading){
      loading=true;controls();
      try{await reload();$('memoryError').textContent='';}
      catch(e){$('memoryError').textContent=e.message;}
      finally{loading=false;controls();onReady();}
    }
  }
  async function clear(){
    if(!owner||isBusy())return;
    if(!window.confirm(t('清空当前账户的聊天记录？长期记忆会保留。')))return;
    try{await api('/history',{method:'POST',json:{action:'clear',profileId:owner}});await reload();}
    catch(e){$('memoryError').textContent=e.message;}
  }
  draw();
  return {sync,reload,clear,controls,isReady:()=>ready&&!loading,profileId:()=>owner};
}
