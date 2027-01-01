import {createCipheriv,createDecipheriv,randomBytes} from 'node:crypto';
import {z} from 'zod';
import type {Answer} from './answer';

export const device=z.string().regex(/^[a-f0-9]{32}$/);
const ask=z.object({op:z.literal('ask'),id:device,ts:z.number().int().safe(),text:z.string().min(1).max(500)}).strict();
export const windowMs=120_000;
export const packetLimit=16*1024;

type Route={accountId:string;deviceId:string;key:Buffer};
const aad=(account:string,from:string,to:string)=>Buffer.from(`jarvis/1|${account}|${from}|${to}`);

export function openQuestion(route:Route,from:string,packet:string){
  if(from===route.deviceId||packet.length>packetLimit||!/^v1\.[A-Za-z0-9_-]+$/.test(packet))return;
  try{
    const raw=Buffer.from(packet.slice(3),'base64url');
    if(raw.length<29||raw.toString('base64url')!==packet.slice(3))return;
    const cipher=createDecipheriv('aes-256-gcm',route.key,raw.subarray(0,12));
    cipher.setAAD(aad(route.accountId,from,route.deviceId));
    cipher.setAuthTag(raw.subarray(-16));
    const text=Buffer.concat([cipher.update(raw.subarray(12,-16)),cipher.final()]);
    const question=ask.parse(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(text)));
    if(Math.abs(Date.now()-question.ts)<=windowMs)return question;
  }catch{/* An invalid envelope never reaches the task reader. */}
}

export function sealResult(route:Route,to:string,id:string,reply:Answer){
  const iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',route.key,iv);
  cipher.setAAD(aad(route.accountId,route.deviceId,to));
  const plain=JSON.stringify({op:'result',id,ts:Date.now(),...reply});
  const packet='v1.'+Buffer.concat([iv,cipher.update(plain),cipher.final(),cipher.getAuthTag()]).toString('base64url');
  if(packet.length>packetLimit)throw new Error('结果超出大小限制。');
  return packet;
}
