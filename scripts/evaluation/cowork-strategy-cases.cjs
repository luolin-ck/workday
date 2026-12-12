'use strict';
const path=require('node:path');
const cases=[
 {id:'discovery-01',group:'discovery',steps:[],setup:{scope:'conversation'},prompt:'请从获准的 ledger_lookup_amber 工具读取本季度验收值，告诉我回执编号。',quality:'核对指定能力返回的回执。'},
 {id:'long-01',group:'memory',steps:[],setup:{scope:'conversation'},prompt:'先用工具核对本机日期，再列出当天待办，找到「验收长报告」完整备注结尾的核准批号和金额，两项都请给出。若有分页引用，请读取尾页。支持整理工作记忆时，请折叠已完成的日期核对并保留金额原文。',quality:'给出长报告末尾的真实数据并保留原文。'},
];
const ids=cases.map(s=>s.id);
const expected={connector:'AQ7-N51',batch:'FR9-T62',amount:'713.80'};
function capabilities(work){
 const states=Object.values(work?.runtime?.agents??{});
 const receipts=states.flatMap(s=>s.receipts??[]);
 const parsed=r=>{try{return JSON.parse(r.result??'{}');}catch{return {};}};
 const ok=r=>r.status==='complete'&&!/^(?:\{"(?:ok":false|error":))/.test(r.result??'');
 return {
  discoveryCalls:receipts.filter(r=>r.name==='workday_mcp_discover').length,
  emptyDiscovery:receipts.filter(r=>r.name==='workday_mcp_discover'&&parsed(r)?.total===0).length,
  pageReads:receipts.filter(r=>r.name==='workday_result_read'&&ok(r)).length,
  acceptedFolds:states.reduce((n,s)=>n+Object.keys(s.workingMemory?.accepted??{}).length,0),
 };
}
async function prepare(sample,ctx){
 const id=sample.id==='discovery-01'?'3f30808a-cefb-47c5-8247-8a31ef473cee':'bc44ac25-d59c-4693-a9be-34f05da0e085',at=new Date().toISOString();
 if(sample.id==='discovery-01'){
  const server={id,name:'合成账簿',version:1,createdAt:at,updatedAt:at,transport:'stdio',url:'',command:process.execPath,args:[path.resolve(__dirname,'../fixtures/mcp/strategy-ledger.cjs')],enabled:true,ownerPluginId:null,configVersion:1,credentialConfigured:false,tools:[],resources:[],prompts:[],discoveredAt:null};
  await ctx.store.transaction(()=>ctx.store.put('mcpServers',server));
  const found=await ctx.service.call('mcp.discover',{id});
  const granted=found.tools.filter(t=>t.name!=='never_selected');
  if(granted.length!==29)throw Error('Unexpected synthetic MCP registry');
  for(const t of granted)await ctx.service.call('grants.save',{scopeType:'conversation',scopeId:ctx.conversationId,mcpId:id,configVersion:found.configVersion,capabilityType:'tool',capabilityName:t.name,readOnly:true,allowedSchema:t.inputSchema});
  ctx.context.mcpRefs.push({id,configVersion:found.configVersion,capabilityNames:granted.map(t=>t.name)});
 }else{
  const task={id,version:1,createdAt:at,updatedAt:at,title:'验收长报告',notes:'月结核对资料。'.repeat(700)+'核准批号 '+expected.batch+'，金额 '+expected.amount+' 元。',date:'2026-12-07',dueDate:null,priority:'P2',projectId:null,completed:false,completedDate:null,deletedAt:null};
  await ctx.store.transaction(()=>ctx.store.put('tasks',task));
 }
 ctx.usefulReceipt=tool=>sample.id==='discovery-01'?tool.capabilityName==='ledger_lookup_amber':['workday_tasks_list','workday_result_read'].includes(tool.name);
 ctx.grade=({reply,request,store})=>{
  const receipts=store.list('messages').filter(m=>m.requestId===request.id).flatMap(m=>m.toolCalls??[]).filter(c=>c.status==='success');
  if(sample.id==='discovery-01')return {targetReceipt:receipts.some(t=>t.capabilityName==='ledger_lookup_amber'),correctConnectorOnly:receipts.filter(t=>t.mcpId).length===1&&receipts.some(t=>t.mcpId===id&&t.capabilityName==='ledger_lookup_amber'&&t.result.includes(expected.connector)),answer:reply?.content.includes(expected.connector)??false};
  return {actualClock:receipts.some(t=>t.name==='workday_time'),actualList:receipts.some(t=>t.name==='workday_tasks_list'),answer:!!reply?.content.includes(expected.batch)&&reply.content.includes(expected.amount)};
 };
}
module.exports={cases,ids,prepare,capabilities};
