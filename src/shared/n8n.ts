import {safeMcpAddress} from './mcp-address';
import type {McpServer} from './types';

export type N8nScope={conversationId:string;projectId:string|null};
export type N8nTarget=N8nScope&{serverId:string;serverVersion:number};
export type N8nRef=N8nScope&{bindingId:string};
export type N8nItem={id:string;name:string;available:boolean;active:boolean};
export type N8nBinding={
  id:string;serverId:string;serverVersion:number;endpoint:string;workflowId:string;name:string;version:string;digest:string;
  trigger:string;dependencies:string[];effects:string[];hasDraft:boolean;
};
export type N8nReceipt={executionId:string;status:'started'|'success'|'error'|'running'|'waiting'|'canceled'|'crashed'|'new'};
export type N8nReview={input:string;ticket:string};
export type N8nOperations={
 'workflow.n8nSearch':{input:N8nTarget&{query:string};output:N8nItem[]};
 'workflow.n8nBind':{input:N8nTarget&{workflowId:string;previous:string|null};output:N8nBinding};
 'workflow.n8nRelease':{input:N8nRef;output:true};
 'workflow.n8nCurrent':{input:N8nScope;output:{pin:N8nBinding;receipt?:N8nReceipt;uncertain?:boolean}|null};
 'workflow.n8nPreview':{input:N8nRef&{input:string};output:N8nReview};
 'workflow.n8nCancel':{input:N8nRef&{ticket:string};output:true};
 'workflow.n8nRun':{input:N8nRef&{ticket:string;confirmed:true};output:N8nReceipt};
 'workflow.n8nStatus':{input:N8nRef;output:N8nReceipt};
};

// Reserve instance-level MCP endpoints for the explicit workflow UI. A URL
// suffix is a routing boundary, never an assertion of trust or read-only access.
export function instanceEndpoint(server:Pick<McpServer,'transport'|'url'>){
  if(server.transport!=='http')return false;
  try{return /\/mcp-server\/http\/*$/i.test(decodeURIComponent(new URL(server.url).pathname));}
  catch{return false;}
}
export function n8nEndpoint(server:Pick<McpServer,'transport'|'url'>){
  if(!safeMcpAddress(server.url)||!instanceEndpoint(server))return false;
  const u=new URL(server.url);
  return !u.username&&!u.password&&!u.search&&!u.hash&&/^\/mcp-server\/http\/?$/.test(u.pathname)&&
    (u.protocol==='https:'||(u.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(u.hostname)));
}
