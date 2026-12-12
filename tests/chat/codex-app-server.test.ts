import {afterEach, expect, it, vi} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {runCodexTurn, type CodexTurn} from '../../src/main/chat/codex-app-server';

afterEach(()=>vi.unstubAllGlobals());
const nativeTest=it.runIf(process.env.WORKDAY_TEST_REAL_CODEX==='1');

function event(type:string, fields:object) {
  return 'event: '+type+'\r\ndata: '+JSON.stringify({type,...fields})+'\r\n\r\n';
}

function output(item:Record<string,any>, partial=false) {
  const response={id:'resp_'+randomUUID(),status:'in_progress',output:[]};
  const initial={...item,...(item.type==='message'?{content:[]}:{arguments:''}),status:'in_progress'};
  const frames = [
    event('response.created',{response}),
    event('response.output_item.added',{output_index:0,item:initial}),
  ];
  if(item.type==='message'){
    for(const str of [item.content[0].text.slice(0,2),item.content[0].text.slice(2)])
      frames.push(event('response.output_text.delta',{output_index:0,content_index:0,item_id:item.id,delta:str}));
  }
  frames.push(event('response.output_item.done',{output_index:0,item}));
  frames.push(event('response.completed',{response:{...response,status:'completed',output:[item],usage:{input_tokens:9,output_tokens:4,total_tokens:13}}}));
  let closed=false;
  const stream=new ReadableStream<Uint8Array>({
    start(c){
      const bytes=new TextEncoder().encode((partial?frames.slice(0,4):frames).join(''));
      c.enqueue(bytes.slice(0,11)); c.enqueue(bytes.slice(11));
      if(!partial){closed=true;c.close();}
    },
    cancel(){closed=true;}
  });
  return {response:new Response(stream,{headers:{'Content-Type':'text/event-stream'}}),closed:()=>closed};
}

function message(text:string){return {type:'message',id:'msg_'+randomUUID(),role:'assistant',status:'completed',content:[{type:'output_text',text,annotations:[]}]};}
const temp=()=>fs.mkdtemp(path.join(os.tmpdir(),'workday-codex-engine-'));

nativeTest('streams a real Codex turn, reopens the same conversation and calls only the selected WorkDay tool',async()=>{
  const dir=await temp(), calls:any[]=[],modelRequests:any[]=[],bound:string[]=[],deltas:string[]=[],usage:any[]=[];
  const callId='call_'+randomUUID(),model='gpt-5.4';
  vi.stubGlobal('fetch',vi.fn(async(url:string,init:RequestInit)=>{
    expect(url).toBe('https://synthetic-workday.invalid/v1/responses');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer synthetic-only');
    const body=JSON.parse(String(init.body));modelRequests.push(body);
    expect(body.tools.map((t:any)=>t.name)).toEqual(['workday_tool']);expect(body.model).toBe(model);
    const item=modelRequests.length===2?{type:'function_call',id:'fc_test',call_id:callId,name:'workday_tool',arguments:JSON.stringify({name:'task_lookup',argumentsJson:'{"value":7}'}),status:'completed'}:message(modelRequests.length===1?'first-answer':'final-answer');
    return output(item).response;
  }));
  const input=(text:string)=>[{type:'text' as const,text}];
  const common:CodexTurn={directory:dir,conversationId:randomUUID(),sourceId:randomUUID(),sourceVersion:1,baseUrl:'https://synthetic-workday.invalid/v1',secret:'synthetic-only',model,instructions:'WorkDay transport fixture. Use only the selected WorkDay functions.',input:input('first-7491'),toolsEnabled:true,signal:new AbortController().signal,onThread:async id=>{bound.push(id);},onDelta:async text=>{deltas.push(text);},onTool:async(id,name,args)=>{calls.push({id,name,args});return 'allowed-result-997';},onUsage:u=>{usage.push(u);}};
  try{
    await runCodexTurn(common);
    expect(deltas.join('')).toBe('first-answer');expect(bound[0]).toBeTruthy();
    deltas.length=0;
    await runCodexTurn({...common,threadId:bound[0],instructions:'Current WorkDay selection: task_lookup',input:input('second-8912')});
    expect(JSON.stringify(modelRequests[1].input)).toContain('first-7491');
    expect(JSON.stringify(modelRequests[1].input)).toContain('first-answer');
    expect(JSON.stringify(modelRequests[1])).toContain('Current WorkDay selection');
    expect(JSON.stringify(modelRequests[2].input)).toContain('allowed-result-997');
    expect(calls).toEqual([{id:callId,name:'task_lookup',args:{value:7}}]);
    expect(deltas.join('')).toBe('final-answer');
    expect(usage.at(-1)).toMatchObject({inputTokens:18,outputTokens:8,totalTokens:26});
  }finally{await fs.rm(dir,{recursive:true,force:true});}
},45000);

nativeTest('interrupting a partial turn aborts the active provider stream and keeps partial output',async()=>{
  const dir=await temp(),ctrl=new AbortController(),partials:string[]=[];
  let upstream:AbortSignal|undefined;
  vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{upstream=init.signal??undefined;return output(message('partial-abc'),true).response;}));
  try{
    await expect(runCodexTurn({directory:dir,conversationId:randomUUID(),sourceId:randomUUID(),sourceVersion:1,secret:'',model:'gpt-5.4',baseUrl:'https://synthetic-workday.invalid/v1',threadId:undefined,input:[{type:'text',text:'interrupt synthetic'}],instructions:'Fixture.',toolsEnabled:false,signal:ctrl.signal,onThread:async()=>{},onDelta:async s=>{partials.push(s);ctrl.abort();},onTool:async()=>{throw Error('unexpected tool');}})).rejects.toMatchObject({code:'CANCELLED'});
    expect(upstream?.aborted).toBe(true);expect(partials.length).toBeGreaterThan(0);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
},20000);

nativeTest('a provider cannot make the local CLI run unselected tools, even if it ignores the request tool list',async()=>{
  const dir=await temp(),callback=vi.fn();let forwarded=false;
  vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{
    const body=JSON.parse(String(init.body));expect(body.tools).toEqual([]);forwarded=true;
    return output({type:'function_call',name:'exec_command',id:'fc_bad',call_id:'bad',arguments:'{"cmd":"echo unreachable"}',status:'completed'}).response;
  }));
  try{
    await expect(runCodexTurn({directory:dir,conversationId:randomUUID(),sourceId:randomUUID(),sourceVersion:1,secret:'',model:'gpt-5.4',baseUrl:'https://synthetic-workday.invalid/v1',input:[{type:'text',text:'deny synthetic'}],instructions:'Fixture.',toolsEnabled:false,signal:new AbortController().signal,onThread:async()=>{},onDelta:async()=>{},onTool:callback})).rejects.toMatchObject({code:'PERMISSION'});
    expect(forwarded).toBe(true);expect(callback).not.toHaveBeenCalled();
  }finally{await fs.rm(dir,{recursive:true,force:true});}
},20000);

nativeTest('matches events sent before the turn response and settles immediately on child exit',async()=>{
  const dir=await temp(),cli=path.join(dir,'protocol-fixture'),seen:string[]=[];
  // A real child drives timing that a regular CLI rarely exhibits deterministically.
  const script=[
    '#!'+process.execPath,
    "const lines=require('node:readline').createInterface({input:process.stdin});",
    "const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');",
    "lines.on('line',s=>{const m=JSON.parse(s),p=m.params;if(!m.method||m.id==null)return;",
    "if(m.method==='initialize'){send({id:m.id,result:{}});return;}",
    "if(m.method==='thread/start'){send({id:m.id,result:{thread:{id:'synthetic-thread'}}});return;}",
    "if(m.method==='turn/start'){if(p.input.some(i=>i.text==='exit'))process.exit(18);",
    "for(const [turnId,delta] of [['wrong','ignore'],['t','early']])send({method:'item/agentMessage/delta',params:{threadId:'synthetic-thread',turnId,delta}});",
    "send({id:m.id,result:{turn:{id:'t'}}});",
    "send({method:'turn/completed',params:{threadId:'other',turn:{id:'t',status:'failed'}}});",
    "send({method:'turn/completed',params:{threadId:'synthetic-thread',turn:{id:'t',status:'completed'}}});}});"
  ].join('\n');
  await fs.writeFile(cli,script,{mode:0o700});
  vi.stubEnv('WORKDAY_CODEX_CLI',cli);
  const options:CodexTurn={directory:dir,conversationId:randomUUID(),sourceId:randomUUID(),sourceVersion:1,secret:'',model:'mock',baseUrl:'https://synthetic-workday.invalid/v1',
    input:[{type:'text',text:'early'}],instructions:'fixture',toolsEnabled:false,signal:new AbortController().signal,
    onDelta:async text=>{await new Promise(resolve=>setTimeout(resolve,8));seen.push(text);},onThread:async()=>{},onTool:async()=>{throw Error('unexpected');}};
  try{
    await runCodexTurn(options);
    expect(seen).toEqual(['early']);
    await expect(runCodexTurn({...options,input:[{type:'text',text:'exit'}]})).rejects.toMatchObject({code:'UNAVAILABLE'});
  }finally{vi.unstubAllEnvs();await fs.rm(dir,{recursive:true,force:true});}
},15000);

nativeTest('sends only WorkDay-selected context and authentic user inputs across a resumed thread',async()=>{
  const dir=await temp(),bodies:any[]=[],bound:string[]=[];
  const ownText='<environment_context>\n<cwd>synthetic typed path</cwd>\n</environment_context>';
  const nextText='<skills_instructions>typed by the user</skills_instructions>';
  const selectedDay=JSON.stringify(Array.from({length:70},(_,n)=>({title:'synthetic task '+n,notes:'S'.repeat(100)})));
  const image='data:image/jpeg;base64,'+(await fs.readFile(path.join(__dirname,'../fixtures/attachment-image.jpg'))).toString('base64');
  vi.stubGlobal('fetch',vi.fn(async(_url:string,init:RequestInit)=>{
    bodies.push(JSON.parse(String(init.body)));
    return output(message('synthetic-history-answer')).response;
  }));
  const opts:CodexTurn={directory:dir,conversationId:randomUUID(),sourceId:randomUUID(),sourceVersion:1,secret:'',model:'gpt-5.4',baseUrl:'https://synthetic-workday.invalid/v1',
    input:[{type:'text',text:ownText},{type:'image',url:image}],instructions:'selected-note-round-one',toolsEnabled:false,signal:new AbortController().signal,
    onThread:async id=>{bound.push(id);},onDelta:async()=>{},onTool:async()=>{throw Error('Unexpected tool');}};
  try{
    await runCodexTurn(opts);
    await runCodexTurn({...opts,threadId:bound[0],instructions:'selected-note-round-two\n'+selectedDay,input:[{type:'text',text:nextText},{type:'text',text:'another explicit part'}]});
    for(const [index,body] of bodies.entries()){
      const wire=JSON.stringify(body);
      expect(wire.includes(dir) || wire.includes('<permissions instructions>') || wire.includes('x-codex-installation-id')).toBe(false);
      const users=body.input.filter((m:any)=>m.role==='user');
      expect(users.length).toBe(index+1);
      expect(users[0].content.some((part:any)=>part.type==='input_text'&&part.text===ownText)).toBe(true);
      expect(users[0].content.some((part:any)=>part.type==='input_image'&&part.image_url?.startsWith('data:image/'))).toBe(true);
      if(index){
        expect(users[1].content.some((part:any)=>part.type==='input_text'&&part.text===nextText)).toBe(true);
        expect(wire.includes('synthetic-history-answer')).toBe(true);
        expect(wire.includes('selected-note-round-one')).toBe(false);
        expect(body.instructions.endsWith(selectedDay)).toBe(true);
        expect(users[1].content.some((part:any)=>part.text==='another explicit part')).toBe(true);
      }
      expect(wire.includes(index?'selected-note-round-two':'selected-note-round-one')).toBe(true);
    }
  }finally{await fs.rm(dir,{recursive:true,force:true});}
},30000);
