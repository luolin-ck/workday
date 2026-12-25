import {createHash} from 'node:crypto';
import {AppError,requireThat,strictUtf8} from '../validation';

const pageLength=12000;
const credential=/-----BEGIN (?:[A-Z ]*PRIVATE KEY-----|[A-Z ]{100})|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-(?:proj-)?[A-Za-z0-9_-]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{20,}|AIza[A-Za-z0-9_-]{30,})\b|(?:api[_-]?key|access[_-]?token|client[_-]?secret|secret[_-]?access[_-]?key|authorization)["']?\s*[:=]\s*["']?(?:Bearer\s+)?[A-Za-z0-9_./+-]{20,}/i;
const invalidText='文件不是可读取的 UTF-8 文本';
function checkText(text:string,first:boolean){
 if(first)requireThat(!text.startsWith('version https://git-lfs.github.com/spec/v1'),'不读取 Git LFS 指针文件','FILE');
 requireThat(!credential.test(text),'文件含常见凭证格式，已过滤','FILE');
}
export function projectSafeText(bytes:Uint8Array){
 let text:string;
 try{text=strictUtf8(bytes);}catch{throw new AppError('FILE',invalidText);}
 checkText(text,true);
 return text;
}

// Offsets match String.slice. Never produce a lone surrogate at either page boundary.
export function prefix(value:string,limit:number){
 if(value.length<=limit)return value;
 return value.slice(0,/[\uD800-\uDBFF]/.test(value[limit-1])?limit-1:limit);
}
export function pageText(value:string){
 let text=prefix(value,pageLength);
 // Escaping unusual control characters can expand the result past the tool envelope.
 while(JSON.stringify(text).length>27000)text=prefix(text,Math.floor(text.length/2));
 return text;
}

export type SearchHit={line:number;offset:number;snippet:string};
// A line may be the entire file. Carry only enough for a boundary match and its context.
export class LineSearch {
 readonly hits:SearchHit[]=[];
 private line=1;
 private tail='';
 private matched=false;
 constructor(private term:string){}
 push(chunk:string,offset:number,last:boolean){
  for(let i=0;i<chunk.length&&this.hits.length<50;){
   const end=chunk.indexOf('\n',i);
   if(!this.matched){
    const text=this.tail+chunk.slice(i,end<0?undefined:end);
    const found=text.indexOf(this.term);
    if(found>=0){
     let start=Math.max(0,found-100);
     if(/[\uDC00-\uDFFF]/.test(text[start]))start++;
     if(end<0&&!last&&text.length-start<300){this.tail=text.slice(start);return;}
     this.hits.push({line:this.line,offset:offset+i-this.tail.length+found,snippet:prefix(text.slice(start),300)});
     this.matched=true;
    }else if(end<0)this.tail=text.slice(-(100+this.term.length));
   }
   if(end<0)break;
   this.tail='';this.matched=false;this.line++;i=end+1;
  }
 }
}

type Point={byte:number;character:number};
export type TextIndex={points:Point[];characters:number;hash:string};
type Read=(buffer:Buffer,position:number)=>Promise<number>;

// The first scan checks all bytes, even after the requested page or last hit.
// Only the hash and sparse character/byte positions survive the call.
export async function scanText(read:Read,size:number,offset:number,term?:string,known?:TextIndex,validate?:(text:string)=>void){
 if(known)requireThat(offset<=known.characters,'读取位置超过文件长度','FILE');
 let position=0,characters=0;
 if(known&&!term){
  for(const point of known.points){
   if(point.character>offset)break;
   position=point.byte;
   characters=point.character;
  }
 }
 const hash=known?undefined:createHash('sha256'),points:Point[]=[];
 const interval=Math.max(256*1024,Math.ceil(size/2048));
 const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
 const buffer=Buffer.allocUnsafe(Math.min(size,64*1024));
 const search=term?new LineSearch(term):undefined;
 let aligned=position,tail='',page='';
 while(position<size){
  const count=await read(buffer,position);
  requireThat(count>0&&position+count<=size,'读取期间项目文件已变化','CONFLICT');
  position+=count;
  let raw:string;
  try{raw=decoder.decode(buffer.subarray(0,count),{stream:position<size});}
  catch{throw new AppError('FILE',invalidText);}
  const text=aligned===0?raw.replace(/^\uFEFF/,''):raw;
  if(hash){
   requireThat(!/[\x00-\x08\x0e-\x1f]/.test(text),invalidText,'FILE');
   // Normalize whitespace in the filter only, so a long run cannot split a key assignment.
   validate?.(tail+text);
   const sample=(tail+text).replace(/\s{2,}/g,' ');
   checkText(sample,characters<64);
   tail=sample.slice(-512);
   hash.update(text);
   aligned+=Buffer.byteLength(raw);
   if(aligned-(points.at(-1)?.byte??0)>=interval)points.push({byte:aligned,character:characters+text.length});
  }else aligned=position;
  if(search)search.push(text,characters,position===size);
  else if(characters+text.length>offset&&page.length<=pageLength){
   const start=Math.max(0,offset-characters);
   if(!page.length)requireThat(!/[\uDC00-\uDFFF]/.test(text[start]),'读取位置在字符中间，请使用 nextOffset','FILE');
   page+=text.slice(start,start+pageLength+1-page.length);
  }
  characters+=text.length;
  if(known&&!search&&page.length>=pageLength)break;
 }
 const index=known??{points,characters,hash:hash!.digest('hex')};
 requireThat(offset<=index.characters,'读取位置超过文件长度','FILE');
 return {index,text:pageText(page),hits:search?.hits??[]};
}
