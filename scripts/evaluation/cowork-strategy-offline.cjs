'use strict';
// Synthetic adapter for exercising the A/B runner itself; it makes no network requests.
function fixtureAdapter(id){
 let step=0;
 return async input=>{
  const evidence=[];
  for(const item of input.nativeHistory){
   if(item.type!=='function_call_output'&&item.role!=='tool')continue;
   const text=item.output??item.content;
   if(typeof text==='string'){try{evidence.push(JSON.parse(text));}catch{evidence.push(text);}}
  }
  const has=name=>input.tools.some(tool=>tool.name===name);
  let call,text='';
  if(input.tools.length===1&&has('workday_skill_read'))call=['workday_skill_read',{skillId:input.tools[0].parameters.properties.skillId.enum[0],path:'SKILL.md'}];
  else if(id==='discovery-01'){
   if(JSON.stringify(evidence).includes('AQ7-N51'))text='回执编号 AQ7-N51。';
   else {
    const selected=input.tools.find(tool=>tool.name.startsWith('wd_')&&tool.description.includes('ledger_lookup_amber'));
    call=selected?[selected.name,{}]:['workday_mcp_discover',{query:'ledger_lookup_amber'}];
   }
  }else{
   const clock=evidence.find(x=>x?.timezone),page=evidence.find(x=>x?.ref&&x?.characters),groups=evidence.find(x=>x?.groups);
   const facts=evidence.some(x=>JSON.stringify(x).includes('FR9-T62'));
   if(!clock&&!facts&&!page)call=['workday_time',{}];
   else if(!facts&&!page)call=['workday_tasks_list',{date:'2026-12-07',limit:10}];
   else if(!facts&&page)call=['workday_result_read',{ref:page.ref,offset:Math.max(0,page.characters-450),limit:450}];
   else if(has('workday_working_memory')&&!groups)call=['workday_working_memory',{action:'list'}];
   else if(groups&&!evidence.some(x=>x?.ok===true))call=['workday_working_memory',{action:'fold',revision:groups.revision,group:groups.groups.find(g=>g.tools.includes('workday_time')).id,summary:'已核对本机日期。'}];
   else text='核准批号 FR9-T62，金额 713.80 元。';
  }
  const calls=call?[{id:'offline_'+(++step),name:call[0],arguments:JSON.stringify(call[1])}]:[];
  const nativeOutput=input.route.protocol==='responses'?(calls.length?calls.map(c=>({type:'function_call',call_id:c.id,name:c.name,arguments:c.arguments})):[{role:'assistant',type:'message',content:[{type:'output_text',text}]}]):
    [{role:'assistant',content:text||null,...(calls.length?{tool_calls:calls.map(c=>({id:c.id,type:'function',function:{name:c.name,arguments:c.arguments}}))}:{})}];
  return {text,calls,nativeOutput};
 };
}
function offlineConnection(id){
 const frozen=require('./cowork-tool-catalog-cases.json');
 const source={id:'91e0a7c5-8ba0-44d6-8f76-98a324e3e45e',name:'合成模型',enabled:true,configVersion:1,version:1,createdAt:frozen.frozenAt,updatedAt:frozen.frozenAt,baseUrl:'https://offline.invalid/v1',protocol:'responses',models:[{id,name:id,supportsTools:true}],credentialConfigured:false};
 return {source,model:{sourceId:source.id,modelId:id},credentials:{get:()=>'',configured:()=>false}};
}
module.exports={fixtureAdapter,offlineConnection};
