// URL paths are stored with MCP metadata and can reach backups. Support only
// known static routes. Check the original spelling before WHATWG normalization.
export const MCP_ADDRESS_NOTICE='MCP 地址不安全或路径不受支持。请使用固定 HTTPS 端点与独立密钥，HTTP 仅限本机回环。勿粘贴 Dify 专用地址。';
const fixed=/^https?:\/\/(?:[a-zA-Z0-9.-]+|\[[a-fA-F0-9:]+\])(?::[0-9]{1,5})?(?:\/(?:mcp|sse|api|v1|api\/mcp|v1\/mcp|mcp-server\/http)?)?\/?$/;
export function safeMcpAddress(value:string):boolean{
 if(typeof value!=='string'||value.length>1000||!fixed.test(value)||value.endsWith('//'))return false;
 try{
  const u=new URL(value);
  if(/(^|\.)dify\.ai\.?$/i.test(u.hostname))return false;
  return u.protocol==='https:'||['localhost','127.0.0.1','[::1]'].includes(u.hostname);
 }catch{return false}
}

// Only recognizable MCP links in prose. Do not interpret unrelated web links
// as connection settings. Full configuration fields always use the stricter test.
export function hasPrivateMcpLink(text:string):boolean{
 if(!/https?:/i.test(text))return false;
 const normalized=text.replace(/\\\//g,'/').replace(/%2f/ig,'/');
 for(const [value] of normalized.matchAll(/https?:\/\/[^\s"'<>，。；、）】]+/gi)){
  if(safeMcpAddress(value))continue;
  if(/\/mcp\/server\//i.test(value)||/\/mcp-server\/http(?:[/?#]|$)/i.test(value)||
    /^https?:\/\/[^/]+\/(?:(?:api\/|v1\/)?mcp|sse)(?:[/?#]|$)/i.test(value))return true;
 }
 return false;
}

export const containsHttpAddress=(value:string)=>/https?(?::|%3a)/i.test(value);

export function safeMcpFields(m:{url:string;transport:string;name:string;command:string;args:string[]}):boolean{
 if(!Array.isArray(m.args)||!['http','stdio'].includes(m.transport))return false;
 if(m.transport==='http'?(!safeMcpAddress(m.url)||!!m.command||!!m.args.length):!!m.url)return false;
 if(m.name!==m.url&&containsHttpAddress(m.name))return false;
 return !containsHttpAddress(m.command)&&!m.args.some(containsHttpAddress);
}
