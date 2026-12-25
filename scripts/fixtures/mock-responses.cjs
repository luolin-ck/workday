const {randomUUID} = require('node:crypto');

function contentText(item) {
  if (typeof item?.content==='string') return item.content;
  return (item?.content || []).filter(part=>part.type==='input_text').map(part=>part.text).join('\n');
}

function defaultReply(body, user, failures) {
  const input=Array.isArray(body.input)?body.input:[];
  const context=[body.instructions || '', ...input.filter(item=>item.role==='developer'||item.role==='system').map(contentText)].join('\n');
  if(context.includes('你是流程规划节点'))return {text:JSON.stringify({steps:['完成任务并交付']})};
  const lastUser=input.findLastIndex(item=>item.role==='user');
  const calls=new Map(input.filter(item=>item.type==='function_call').map(item=>[item.call_id,item.name]));
  const gotTool=input.slice(lastUser+1).some(item=>item.type==='function_call_output'&&calls.get(item.call_id)!=='workday_skill_read');
  if(user.includes('工具')&&!gotTool){
    const name=body.tools?.find(tool=>/^wd_[a-f0-9]{24}$/.test(tool.name))?.name??context.match(/"name":"(wd_[a-f0-9]{24})"/)?.[1];
    if(name&&body.tools?.some(tool=>tool.name===name))return {tool:{name,args:{topic:'WorkDay'}}};
    if(name&&body.tools?.some(tool=>tool.name==='workday_tool'))return {tool:{name:'workday_tool',args:{name,argumentsJson:JSON.stringify({topic:'WorkDay'})}}};
  }
  if(user.includes('失败一次')&&!failures.has(user)){
    // A truncated draft now auto-continues. This scenario needs a terminal
    // response.failed so manual retry can verify that a tool is not run twice.
    failures.add(user);return {text:'部分回复',finish:Promise.resolve(false)};
  }
  if(gotTool)return {text:'已读取授权工具结果。'};
  let text='这是本地模拟服务的回复：'+user;
  if (user.includes('草案')) {
    const date=context.match(/Selected date: (\d{4}-\d{2}-\d{2})/)?.[1] || new Date().toISOString().slice(0,10);
    const projectId=context.match(/Current projectId: (null|"[^"]+")\./)?.[1];
    text='以下为待确认的草案。\n```workday-actions\n'+JSON.stringify([{type:'create',title:'整理 WorkDay 开发计划',notes:'来自本地模拟服务',date,projectId:projectId?JSON.parse(projectId):null}])+'\n```';
  }
  return {text, delay:user.includes('慢') ? 100 : 2};
}

async function respond(req, res, requests, options, failures) {
  let raw=''; for await(const part of req) raw+=part;
  const body=JSON.parse(raw);
  requests.push({body,authorization:req.headers.authorization,url:req.url});
  return respondBody(body,res,requests,options,failures);
}

async function respondBody(body,res,requests=[],options={},failures=new Set()) {
  const user=typeof body.input==='string'?body.input:contentText((body.input || []).findLast(item=>item.role==='user'));
  // The host must actually execute and settle this read. This fixture answers
  // the real serialized loader-only request before the scenario's business turns.
  const entry=body.tools?.length===1&&body.tools[0].name==='workday_skill_read'?body.tools[0].parameters?.properties?.skillId?.enum?.[0]:null;
  const reply=entry?{tool:{name:'workday_skill_read',args:{skillId:entry,path:'SKILL.md'}}}:options.respond ? await options.respond({body,user,requests,res}) : defaultReply(body,user,failures);
  const id='resp_'+randomUUID(), itemId='item_'+randomUUID();
  const envelope={id,object:'response',created_at:Math.floor(Date.now()/1000),status:'in_progress',model:body.model,output:[]};
  const usage=Object.hasOwn(reply,'usage')?reply.usage:{input_tokens:10,output_tokens:4,total_tokens:14};
  const item=reply.customTool
    ? {type:'custom_tool_call',id:itemId,call_id:reply.customTool.id,name:reply.customTool.name,namespace:'functions',input:'',status:'in_progress'}
    : reply.tool
    ? {type:'function_call',id:itemId,call_id:reply.tool.id || 'call_'+randomUUID(),name:reply.tool.name,...(reply.tool.namespace?{namespace:reply.tool.namespace}:{}),arguments:'',status:'in_progress'}
    : {type:'message',id:itemId,role:'assistant',content:[],status:'in_progress'};
  const part={type:'output_text',text:reply.text || '',annotations:[]};
  const complete=reply.customTool ? {...item,status:'completed',input:reply.customTool.input} : reply.tool ? {...item,status:'completed',arguments:JSON.stringify(reply.tool.args)} : {...item,status:'completed',content:[part]};
  const finished={...envelope,status:'completed',output:[complete],usage};
  if (reply.error) {res.writeHead(reply.error); res.end(JSON.stringify({error:{message:reply.message??'synthetic gateway failure',...(reply.code?{code:reply.code}:{})}})); return;}
  if (reply.tool && reply.text) {
    // A model may publish a user-visible message and a function call in one turn.
    finished.output.unshift({type:'message',id:'msg_'+randomUUID(),role:'assistant',status:'completed',content:[part]});
    res.setHeader('Content-Type','application/json'); res.end(JSON.stringify(finished)); return;
  }
  if (!body.stream) {res.setHeader('Content-Type','application/json'); res.end(JSON.stringify(finished)); return;}
  res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'});
  let sequence=0;
  const event=(type,fields)=>res.write('event: '+type+'\ndata: '+JSON.stringify({type,sequence_number:sequence++,...fields})+'\n\n');
  const index={item_id:itemId,output_index:0,content_index:0};
  event('response.created',{response:envelope});
  event('response.output_item.added',{output_index:0,item});
  if(reply.customTool){
    event('response.custom_tool_call_input.done',{item_id:itemId,output_index:0,input:complete.input});
    event('response.output_item.done',{output_index:0,item:complete});
    event('response.completed',{response:finished});res.end();return;
  }
  if (reply.tool) {
    event('response.function_call_arguments.delta',{item_id:itemId,output_index:0,delta:complete.arguments});
    event('response.function_call_arguments.done',{item_id:itemId,output_index:0,arguments:complete.arguments});
    event('response.output_item.done',{output_index:0,item:complete});
    event('response.completed',{response:finished});
    res.end(); return;
  }
  event('response.content_part.added',{...index,part:{...part,text:''}});
  if (reply.firstDeltaDelay) {
    // The response is open, but reasoning has not produced any public output yet.
    await new Promise(resolve => {
      const done = () => { clearTimeout(timer); res.off('close', done); resolve(); };
      const timer = setTimeout(done, reply.firstDeltaDelay);
      res.once('close', done);
    });
    if (res.destroyed) return;
  }
  const chunks=Array.from(part.text);
  let offset=0;
  const timer=setInterval(async()=>{
    if (res.destroyed) {clearInterval(timer); return;}
    if (offset<chunks.length) {
      event('response.output_text.delta',{...index,delta:chunks[offset++]});
      return;
    }
    clearInterval(timer);
    if (reply.hold) return;
    if (reply.finish && !await reply.finish) {
      if(!res.destroyed){event('response.failed',{response:{...envelope,status:'failed',error:{message:'Synthetic response interrupted'}}});res.end();}
      return;
    }
    if (res.destroyed) return;
    if (reply.truncate) {res.end();return;}
    event('response.output_text.done',{...index,text:part.text});
    event('response.content_part.done',{...index,part});
    event('response.output_item.done',{output_index:0,item:complete});
    event('response.completed',{response:finished});
    res.end();
  },reply.delay ?? 2);
  res.on('close',()=>clearInterval(timer));
}
function workdayContext(body){
  if(typeof body.instructions==='string'&&body.instructions.includes('You are WorkDay'))return body.instructions;
  const texts=(body.input??[]).filter(m=>m.role==='developer'||m.role==='system').flatMap(m=>(m.content??[]).map(p=>p.text??''));
  return texts.filter(t=>t.includes('<workday>')).at(-1)??'';
}
function toolOutput(item){return typeof item.output==='string'?item.output:(item.output??[]).map(p=>p.text??'').join('');}
module.exports={respond,respondBody,contentText,workdayContext,toolOutput};
