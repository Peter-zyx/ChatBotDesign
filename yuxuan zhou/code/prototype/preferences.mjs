import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
const exec=promisify(execFile);

export const defaultPreferences=Object.freeze({
  model:'',reasoning:'low',webSearch:'on',audioOutput:'auto',robotVolume:'0.25',
  voice:'neural:bm_fable',voiceRate:'1'
});
const choices={
  reasoning:['low','medium'],webSearch:['on','off'],audioOutput:['auto','computer'],
  robotVolume:['0.12','0.25','0.4'],voiceRate:['0.9','0.95','1','1.1']
};
let voicesPromise;
export function systemVoices(){
  voicesPromise ??= exec('/usr/bin/say',['-v','?']).then(({stdout})=>stdout.split('\n').flatMap(line=>{
    const match=line.match(/^(.+?)\s+((?:en|zh)[_-]\w+)\s+#/);
    return match?[{value:'system:'+match[1].trim(),name:match[1].trim()+' · '+match[2]}]:[];
  })).catch(()=>{voicesPromise=undefined;return [];});
  return voicesPromise;
}
export async function validatePreference(key,value,providers) {
  let allowed=Object.hasOwn(choices,key) && choices[key].includes(value);
  if(key==='model')allowed=value==='' || (await providers.models()).some(m=>m.slug===value);
  if(key==='voice')allowed=['','neural:bm_fable','neural:bm_george'].includes(value) ||
    (await systemVoices()).some(v=>v.value===value);
  if(!allowed)throw Object.assign(new Error('此设置值不可用。'),{status:400});
}
