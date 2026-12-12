import type {AgentCheckpoint, RuntimeTool} from './runtime-contracts';

const discoveryName = 'workday_mcp_discover';
export const discoveryTool: RuntimeTool = {
 name: discoveryName, effect: 'read',
 description: 'Search the already authorized MCP directory by capability name. Use an empty query to browse by page. Matches become callable in the next request.',
 parameters: {type:'object', properties:{query:{type:'string',maxLength:160},offset:{type:'integer',minimum:0}}, required:['query'],additionalProperties:false},
};
type Entry = {tool:RuntimeTool; capability:string};
const pageSize = 6;

/** One node's selection, after the host applied the author/reviewer filter. */
export function deferredTools(tools:RuntimeTool[], bindings:Record<string,{name:string}>) {
 const entries:Entry[] = tools.filter(tool=>Object.hasOwn(bindings,tool.name)).map(tool=>({tool,capability:bindings[tool.name].name}));
 if (entries.length <= pageSize) return;
 const nativeTools = [...tools.filter(tool=>!Object.hasOwn(bindings,tool.name)),discoveryTool];
 function search(args:Record<string,unknown>) {
  const query = String(args.query).trim().toLowerCase();
  const offset = typeof args.offset==='number' ? args.offset : 0;
  const matches = entries.filter(({capability,tool})=>capability.toLowerCase().includes(query)||tool.name===query);
  return JSON.stringify({matches:matches.slice(offset,offset+pageSize).map(({capability,tool})=>({capability,name:tool.name})),total:matches.length,nextOffset:offset+pageSize<matches.length?offset+pageSize:null});
 }
 function prepare(offered:RuntimeTool[], state:AgentCheckpoint) {
  if (!offered.some(tool=>tool.name===discoveryName)) return offered;
  const pending = new Set(state.pendingCalls?.map(call=>call.id));
  const receipt = [...state.receipts].reverse().find(r=>r.name===discoveryName&&r.status==='complete'&&!pending.has(r.callId));
  if (!receipt?.result) return offered;
  let parsed;
  try {parsed=JSON.parse(receipt.result);} catch {return offered;}
  const selected = new Set(Array.isArray(parsed?.matches)?parsed.matches.slice(0,pageSize).map((m:{name?:string}|null)=>m?.name):[]);
  return [...offered,...entries.filter(({tool})=>selected.has(tool.name)).map(({tool})=>tool)];
 }
 const index='Authorized MCP directory ('+entries.length+' tools). First page of names: '+JSON.stringify(entries.slice(0,pageSize).map(({capability})=>capability))+'. Search or browse with '+discoveryName+'.';
 return {nativeTools,search,prepare,index};
}
