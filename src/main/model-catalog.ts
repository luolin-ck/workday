import {z} from 'zod';
import {catalogResources} from './cowork/resource-feedback';
import {isOfficialOpenAI,OPENAI_DEFAULT_MODEL_ID} from '../shared/openai-source';
import type {Source} from '../shared/types';
import {requireThat} from './validation';

async function readOfficialCatalog(response:Response):Promise<unknown>{
 requireThat(response.body,'模型目录为空','REMOTE');
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];
 let size=0;
 try{
  for(;;){
   const chunk=await reader.read();
   if(chunk.done)break;
   size+=chunk.value.byteLength;
   requireThat(size<=2*1024*1024,'模型目录响应超过 2 MiB','REMOTE');
   chunks.push(chunk.value);
  }
 }finally{
  await reader.cancel().catch(()=>undefined);
  reader.releaseLock();
 }
 return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function chatCandidate(id:string){
 // Fine-tuned model IDs include the base model before the organization and suffix.
 const base=id.startsWith('ft:')?id.split(':')[1]:id;
 return /^(?:gpt-[0-9]|chatgpt-|o[1-9](?:-|$))/.test(base)
  &&!/(?:^|-)(?:image|audio|realtime|transcribe|tts|instruct|codex|deep-research|pro)(?:-|$)/.test(base);
}

export async function readModelCatalog(response:Response,source:Source):Promise<Source['models']>{
 const official=isOfficialOpenAI(source.baseUrl);
 const body=official?await readOfficialCatalog(response):await response.json();
 const limit=official?5000:100;
 const data=body?.data;
 requireThat(Array.isArray(data)&&data.length<=limit,`模型目录无效，接口需返回 data 数组和有效模型 ID（最多 ${limit} 个）`,'REMOTE');
 const catalog=z.array(z.object({id:z.string().min(1).max(200)})).safeParse(data);
 requireThat(catalog.success,'模型目录无效，接口需返回有效模型 ID','REMOTE');
 const ids=catalog.data.map(m=>m.id);
 const resources=new Map(catalog.data.map((m,index)=>[m.id,catalogResources(data[index])]));
 const model=(id:string)=>({id,name:id,...(resources.get(id)?{resources:resources.get(id)}:{}),supportsTools:source.models.find(m=>m.id===id)?.supportsTools??false,toolPolicy:source.models.find(m=>m.id===id)?.toolPolicy??'auto' as const,...(source.models.find(m=>m.id===id)?.toolObservation?{toolObservation:source.models.find(m=>m.id===id)!.toolObservation}:{}),...(official&&/^(gpt-image-|dall-e-)/.test(id)?{supportsChat:false}:source.models.find(m=>m.id===id)?.supportsChat===false?{supportsChat:false}:{})});
 if(!official)return ids.map(model);

 const available=new Set(ids.filter(id=>chatCandidate(id)||/^(gpt-image-|dall-e-)/.test(id)));
 requireThat(available.size,'未发现可用的聊天或图片模型，已有模型已保留，可手动填写模型 ID','REMOTE');
 const configured=source.models.filter(m=>available.has(m.id));
 const aliases=[...available].filter(id=>!id.startsWith('ft:')&&!/-\d{4}(?:-\d{2}-\d{2})?$/.test(id));
 const preferred=[OPENAI_DEFAULT_MODEL_ID,...[...available].filter(id=>/^(gpt-image-|dall-e-)/.test(id)),...configured.map(m=>m.id),...aliases,...available];
 const chosen=[...new Set(preferred)].filter(id=>available.has(id)).slice(0,100);
 return chosen.map(id=>({...model(id),...configured.find(m=>m.id===id),resources:resources.get(id),...(/^(gpt-image-|dall-e-)/.test(id)?{supportsChat:false}:{})}));
}
