import type {LookupAddress} from 'node:dns';
import {lookup} from 'node:dns/promises';
import type {IncomingMessage} from 'node:http';
import {get} from 'node:https';
import {BlockList,isIP} from 'node:net';
import {brotliDecompressSync,gunzipSync,inflateSync} from 'node:zlib';
import {hasPrivateMcpLink} from '../../shared/mcp-address';

const maxBytes=3*1024*1024;
const unsafeHost=/(?:^|\.)(?:localhost|local|home|internal|corp|lan|intranet|onion|arpa|test|invalid|mcp-gw\.dingtalk\.com)$/;
const credential=/(?:token|secret|credential|signature|apikey|accesskey(?:id)?|authkey|privatekey|password|passwd|sessionid|authorization|^(?:key|code|pass|sid|session|cookie|auth|sig))$/i;

class PublicReadError extends Error {}
export class PublicPageRestricted extends PublicReadError {}
const denied=()=>new PublicReadError('仅支持不含凭据的公开 HTTPS 网页');

export function publicUrl(value:string):string {
  if(value.length>4096||!/^https:\/\//i.test(value)||/[\s\\\x00-\x1f\x7f]/.test(value))throw denied();
  let url:URL;
  try { url=new URL(value); }catch{throw denied();}
  url.hash='';
  const host=url.hostname.replace(/\.$/,'');
  if(url.username||url.password||url.port||isIP(host)||host.length>253||!host.includes('.')||unsafeHost.test(host)||
    !host.split('.').every(label=>/^[\da-z](?:[\da-z-]{0,61}[\da-z])?$/.test(label))||
    hasPrivateMcpLink(url.href)||[...url.searchParams.keys()].some(k=>credential.test(k.replace(/[-_]/g,''))))throw denied();
  url.hostname=host;
  if(url.href.length>4096)throw denied();
  return url.href;
}

// Check all answers, including mapped and transition addresses. Only globally routed IPv6 unicast is eligible.
const special=new BlockList();
special.addAddress('168.63.129.16'); // Azure host services use this otherwise public-looking address.
for(const range of ['0.0.0.0/8','10.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16','172.16.0.0/12',
  '192.0.0.0/24','192.0.2.0/24','192.88.99.0/24','192.168.0.0/16','198.18.0.0/15','198.51.100.0/24',
  '203.0.113.0/24','224.0.0.0/3','2001::/23','2001:db8::/32','2002::/16','3fff::/20']){
  const [base,prefix]=range.split('/');
  special.addSubnet(base,Number(prefix),base.includes(':')?'ipv6':'ipv4');
}
function routable({address,family}:LookupAddress){
  if(!family||isIP(address)!==family)return false;
  return family===4?!special.check(address):/^[23][\da-f]{3}:/i.test(address)&&!special.check(address,'ipv6');
}

async function request(url:URL,signal:AbortSignal){
  signal.throwIfAborted();
  // Node's OS resolver cannot be cancelled. Let the caller stop waiting and never connect on late answers.
  const answers=await new Promise<LookupAddress[]>((resolve,reject)=>{
    const abort=()=>reject(signal.reason);
    signal.addEventListener('abort',abort,{once:true});
    lookup(url.hostname,{all:true}).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));
  });
  signal.throwIfAborted();
  if(!answers.length||!answers.every(routable))throw denied();
  const target=answers.find(a=>a.family===4)??answers[0];
  // Pin the connection to the validated IP while preserving the hostname for certificate checks and HTTP.
  return new Promise<IncomingMessage>((resolve,reject)=>{
    get({hostname:target.address,servername:url.hostname,path:url.pathname+url.search,agent:false,signal,
      rejectUnauthorized:true,headers:{Host:url.hostname,'User-Agent':'WorkDay/1.0','Accept-Language':'zh-CN,zh;q=0.9,en;q=0.7',
        Accept:'text/html, application/xhtml+xml, application/json, application/xml, text/plain, */*;q=0.5',
        'Accept-Encoding':'gzip, deflate, br'}},resolve).on('error',reject);
  });
}

async function read(response:IncomingMessage,url:string){
  const type=response.headers['content-type']??'';
  const contentType=type.split(';')[0].trim().toLowerCase();
  const encoding=response.headers['content-encoding']?.toLowerCase()??'identity';
  if(!/^(?:text\/(?:html|plain|markdown|xml|csv)|application\/(?:[\w.-]+\+)?(?:xml|json))$/.test(contentType)){
    throw new PublicReadError('网页返回的内容不是可读取的文字');
  }
  const chunks:Buffer[]=[];
  let size=0;
  for await(const chunk of response){
    size+=chunk.length;
    if(size>maxBytes)throw new PublicReadError('网页过大，请换用其他来源');
    chunks.push(chunk);
  }
  let data:Buffer=Buffer.concat(chunks);
  if(encoding!=='identity'){
    const decompress=encoding==='gzip'?gunzipSync:encoding==='br'?brotliDecompressSync:encoding==='deflate'?inflateSync:null;
    if(!decompress)throw new PublicReadError('暂不支持该网页的压缩格式');
    data=decompress(data,{maxOutputLength:maxBytes});
  }
  const charset=/charset\s*=\s*["']?([\w-]+)/i.exec(type)?.[1]??
    /<meta\s+[^>]*charset\s*=\s*["']?([\w-]+)/i.exec(data.subarray(0,4096).toString('latin1'))?.[1]??'utf-8';
  return {url,contentType,text:new TextDecoder(charset).decode(data)};
}

export async function fetchPublicText(value:string,signal:AbortSignal,mode:'browse'|'single-page'='browse'){
  const deadline=AbortSignal.any([signal,AbortSignal.timeout(15_000)]);
  try {
    let url=new URL(publicUrl(value));
    for(let hop=0;hop<=4;hop++){
      const response=await request(url,deadline);
      const stop=()=>response.destroy();
      deadline.addEventListener('abort',stop,{once:true});
      try {
        deadline.throwIfAborted();
        const status=response.statusCode??0;
        // A scheduled source grants access to exactly one public document, never a redirected URL or file.
        if(mode==='single-page'){
          const h=response.headers;
          const mime=h['content-type']?.split(';')[0].trim().toLowerCase();
          if(status!==200||h.refresh!==undefined||h['content-range']!==undefined||
             (h['content-disposition']&&!/^inline(?:;|$)/i.test(h['content-disposition']))||
             !mime||!['text/html','text/plain','text/markdown','application/xhtml+xml'].includes(mime))
            throw new PublicPageRestricted('无法读取指定的公开网页，请手动核对');
        }
        if([301,302,303,307,308].includes(status)&&response.headers.location){
          url=new URL(publicUrl(new URL(response.headers.location,url).href));
          continue;
        }
        if([401,403,429].includes(status))throw new PublicPageRestricted('网页需要登录或验证，请在浏览器中打开');
        if(status<200||status>=300)throw new PublicReadError('网页暂时无法访问');
        const page=await read(response,url.href);
        deadline.throwIfAborted();
        return page;
      }finally{deadline.removeEventListener('abort',stop);response.destroy();}
    }
    throw new PublicReadError('网页跳转次数过多');
  }catch(error){
    signal.throwIfAborted();
    if(deadline.aborted)throw new PublicReadError('网页读取超时');
    if(error instanceof PublicReadError)throw error;
    throw new PublicReadError('无法读取公开网页，请检查网络或换用其他来源');
  }
}
