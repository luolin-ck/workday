import {constants,createHash,createPublicKey,publicEncrypt,type KeyObject} from 'node:crypto';
import {z} from 'zod';
import {device} from './packet';

const lifetime=90_000;
const proposal=z.object({
  id:device,ts:z.number().int().safe(),spki:z.string().min(1).max(512)
}).strict();
type Pending={id:string;from:string;digits:string;expires:number;key:KeyObject};
type Route={accountId:string;deviceId:string};

function bytes(text:string){
  const raw=Buffer.from(text,'base64url');
  if(raw.toString('base64url')!==text)throw new Error('invalid encoding');
  return raw;
}

// This inbox is local to a MobileLink. An approval consumes its one slot before
// any network await. Only short-lived request IDs survive a grant rotation.
export class PairingInbox {
  private current?:Pending;
  private timer?:NodeJS.Timeout;
  private readonly seen=new Map<string,number>();

  clear(){
    clearTimeout(this.timer);
    this.current=undefined;
  }

  private active(){
    if(this.current&&this.current.expires<=Date.now())this.clear();
    return this.current;
  }

  status(){
    const request=this.active();
    if(request)return {id:request.id,digits:request.digits};
  }

  receive(route:Route,from:string,packet:string){
    if(from===route.deviceId||packet.length>1024||!packet.startsWith('p1.'))return;
    const now=Date.now();
    for(const [id,until] of this.seen)if(until<=now)this.seen.delete(id);
    if(this.seen.size>=128)return;
    try{
      const content=new TextDecoder('utf-8',{fatal:true}).decode(bytes(packet.slice(3)));
      const {id,ts,spki}=proposal.parse(JSON.parse(content));
      if(Math.abs(now-ts)>=lifetime||this.seen.has(id))return;
      const der=bytes(spki);
      const key=createPublicKey({key:der,type:'spki',format:'der'});
      const details=key.asymmetricKeyDetails;
      if(key.asymmetricKeyType!=='rsa'||details?.modulusLength!==2048||details.publicExponent!==65537n
        ||!key.export({type:'spki',format:'der'}).equals(der))return;
      // Block replays and same-ID substitutions even if another phone already has the slot.
      this.seen.set(id,now+2*lifetime);
      if(this.active())return;
      const hash=createHash('sha256').update(['pair/1',route.accountId,from,route.deviceId,id,spki].join('|')).digest();
      const digits=String(hash.readUInt32BE(0)%1000000).padStart(6,'0');
      const expires=Math.min(now,ts)+lifetime;
      this.current={id,from,key,digits,expires};
      this.timer=setTimeout(()=>this.clear(),expires-now).unref();
    }catch{/* Untrusted packets never reach the UI or the task reader. */}
  }

  take(id:string){
    const request=this.active();
    if(!request||request.id!==id)return;
    this.clear();
    return request;
  }
}

export function wrapPairing(request:Pending,pairing:string){
  const payload=Buffer.from(pairing,'utf8');
  try{
    const cipher=publicEncrypt({
      key:request.key,padding:constants.RSA_PKCS1_OAEP_PADDING,oaepHash:'sha256'
    },payload);
    return 'a1.'+request.id+'.'+cipher.toString('base64url');
  }finally{payload.fill(0);}
}
