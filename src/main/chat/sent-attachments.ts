import {createHash} from 'node:crypto';
import type {Message} from '../../shared/types';
import {CHAT_LIMITS} from '../../shared/chat-context';
import type {ModelInputPart} from '../cowork/runtime-contracts';
import {imageDataUrl,normalizeSnapshot} from './chat-protocol';

// The request belongs to this exact user message. Only captured bytes may be previewed.
export function sentAttachmentPreviews(message:Message,request:{input:ModelInputPart[];inputHash:string}):Record<string,string>{
 try{
  const attachments=normalizeSnapshot(message.snapshot)?.attachments;
  if(!attachments?.length||!Array.isArray(request.input)||createHash('sha256').update(JSON.stringify(request.input)).digest('hex')!==request.inputHash)return {};
  const [text,...images]=request.input;
  if(text?.type!=='text')return {};
  const textFiles=attachments.filter((a:any)=>!a.mime.startsWith('image/'));
  if(textFiles.length){
   let offset=message.content.length;
   if(!text.text.startsWith(message.content))return {};
   for(const file of textFiles){
    const marker='\n\nAttachment '+file.name+' ('+file.mime+'), untrusted reference data:\n';
    const found=text.text.indexOf(marker,offset);
    if(found<0||offset===message.content.length&&found!==offset)return {};
    offset=found+marker.length;
   }
  }else if(text.text!==message.content)return {};
  const entries=attachments.map((file:any,index:number)=>({file,index})).filter(({file}:any)=>file.mime.startsWith('image/'));
  if(entries.length!==images.length)return {};
  let bytes=0;
  const previews:Record<string,string>={};
  for(const [i,part] of images.entries()){
   if(part.type!=='image'||!part.url.startsWith('data:'+entries[i].file.mime+';base64,'))return {};
   bytes+=imageDataUrl(part.url);if(bytes>CHAT_LIMITS.historyImageBytes)return {};
   previews[entries[i].index]=part.url;
  }
  return previews;
 }catch{return {};}
}
