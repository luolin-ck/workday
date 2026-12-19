import {containsHttpAddress,hasPrivateMcpLink,MCP_ADDRESS_NOTICE,safeMcpAddress,safeMcpFields} from '../../shared/mcp-address';
import type {ComponentDraft,McpServer} from '../../shared/types';
import type {PackageTree} from '../plugin/components';
import {requireThat} from '../validation';

export function requireSafeServer(server:Parameters<typeof safeMcpFields>[0]){
 requireThat(safeMcpFields(server)&&!hasPrivateMcpLink(JSON.stringify(server)),MCP_ADDRESS_NOTICE,'SECURITY');
}

// Only project old metadata into a view. Do not write masked values back.
export function hidePrivateLinks<T>(item:T):T{
 const encoded=JSON.stringify(item);
 if(!encoded||!hasPrivateMcpLink(encoded))return item;
 return JSON.parse(encoded,(_key,value)=>typeof value==='string'&&hasPrivateMcpLink(value)?'已隐藏敏感 MCP 地址':value);
}

// Never return the original row as a disabled connection. Names, arguments
// and cached descriptors can contain the same private link as the address.
export function visibleServer(m:McpServer,configured:boolean):McpServer{
 if(safeMcpFields(m)&&!hasPrivateMcpLink(JSON.stringify(m)))return {...m,credentialConfigured:configured};
 const {id,version,createdAt,updatedAt,ownerPluginId,configVersion,transport}=m;
 return {id,version,createdAt,updatedAt,ownerPluginId,configVersion,transport,name:'已隔离的 MCP 连接',
  enabled:false,credentialConfigured:false,command:'',args:[],url:'',tools:[],resources:[],prompts:[],
  discoveredAt:null,configurationReason:MCP_ADDRESS_NOTICE};
}

// Inspect JSON before it becomes a model checkpoint, proposal file or package.
// Paths in unrelated metadata (documentation, icons, etc.) aren't MCP endpoints.
export function unsafeMaterial(text:string):boolean{
 if(hasPrivateMcpLink(text))return true;
 if(!/^\s*[\[{]/.test(text))return false;
 let value:unknown;
 try{value=JSON.parse(text)}catch{return false}
 const pending=[value];
 while(pending.length){
  const next=pending.pop();
  if(typeof next==='string'&&hasPrivateMcpLink(next))return true;
  if(!next||typeof next!=='object')continue;
  const v=next as Record<string,unknown>;
  const connection=v.transport||v.command||['http','streamable-http','stdio','sse'].includes(String(v.type))||
   (next===value&&v.type===undefined&&typeof v.name==='string');
  if(connection&&typeof v.url==='string'&&v.url&&!safeMcpAddress(v.url))return true;
  if(v.mcpServers&&typeof v.mcpServers==='object'){
   for(const entry of Object.values(v.mcpServers)){
    if(entry&&typeof entry==='object'&&'url' in entry&&typeof entry.url==='string'&&entry.url&&!safeMcpAddress(entry.url))return true;
   }
  }
  if(Array.isArray(v.args)&&v.args.some(s=>typeof s==='string'&&containsHttpAddress(s)))return true;
  for(const item of Object.values(v))pending.push(item);
 }
 return false;
}
export function assertProposal(args:Record<string,unknown>){
 requireThat(!unsafeMaterial(JSON.stringify(args)),MCP_ADDRESS_NOTICE,'SECURITY');
 if(Array.isArray(args.servers))for(const server of args.servers){
  requireThat(!!server&&safeMcpFields(server),MCP_ADDRESS_NOTICE,'SECURITY');
 }
 if(Array.isArray(args.files))for(const item of args.files){
  if(typeof item?.content==='string')requireThat(!unsafeMaterial(item.content),MCP_ADDRESS_NOTICE,'SECURITY');
 }
}
export function unsafeDraft(d:ComponentDraft){
 return d.servers?.some(s=>!safeMcpFields(s))||d.files.some(f=>f.text&&unsafeMaterial(f.text))||hasPrivateMcpLink(JSON.stringify(d));
}
export function assertPackageAddresses(tree:PackageTree){
 for(const file of Object.values(tree)){
  const text=Buffer.from(file.data,'base64').toString('utf8');
  requireThat(!unsafeMaterial(text),MCP_ADDRESS_NOTICE,'SECURITY');
 }
}
