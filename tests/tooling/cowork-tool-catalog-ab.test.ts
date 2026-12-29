import {expect,it,vi} from 'vitest';
import {createHash} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Store} from '../../src/main/storage/store';
import {Credentials} from '../../src/main/storage/credentials';
import {AppService} from '../../src/main/service';
import {bindBrowser} from '../../src/main/cowork/browser-tool';
import {builtinHarnesses} from '../../src/main/cowork/harness-validator';
import {runModelTurn} from '../../src/main/chat/model-adapter';
import type {ModelProtocol} from '../../src/shared/cowork';
import {BUILTIN_HARNESS_IDS} from '../../src/shared/cowork';
import {emptyContext} from '../../src/shared/types';
import type {NativeDialogs} from '../../src/main/service';

const {auditPair,matchedAnchor}=require('../../scripts/evaluation/cowork-tool-catalog-ab.cjs');
interface Sample {
  id:string; prompt:string;
  setup:{scope:'conversation'|'schedule';project:string|null;role:'author'|'review';files?:Record<string,string>;
    browser?:{grant:string};mcp?:{tool:string;selected:boolean;configVersion:number;parameters:Record<string,unknown>};
    candidate?:{text:string};previousAuthorPrivateMarker?:string};
  expected:{kind:string;target:string;count?:number}[];
}
const cohort:{cases:Sample[]}=require('../../scripts/evaluation/cowork-tool-catalog-cases.json');

it('rejects shorter requests when a native tool schema or permission label changed',()=>{
  const tool={type:'function',name:'read',description:'Read a file',parameters:{type:'object'}};
  const a={instructions:'- read [read]: Read a file',tools:[tool],input:['one']};
  const b={...a,instructions:'- read [read]'};
  expect(auditPair('responses',JSON.stringify(a),JSON.stringify(b))).toEqual({
    baselineBytes:Buffer.byteLength(JSON.stringify(a)),compactBytes:Buffer.byteLength(JSON.stringify(b)),
    savedBytes:Buffer.byteLength(': Read a file')
  });
  expect(()=>auditPair('responses',JSON.stringify(a),JSON.stringify({...b,tools:[]}))).toThrow();
  expect(()=>auditPair('responses',JSON.stringify(a),JSON.stringify({...b,instructions:'- read [external]'}))).toThrow();
});

it('requires the named regression to have actually passed in its own suite',()=>{
  const ref={file:'tests/cowork/example.test.ts',name:'preserves scope'};
  const result=(file:string,status:string)=>({name:file,assertionResults:[{fullName:'permissions preserves scope',status}]});
  expect(matchedAnchor(ref,[result('/fixture/tests/cowork/example.test.ts','passed')])).toBe('permissions preserves scope');
  expect(()=>matchedAnchor(ref,[result('/fixture/tests/cowork/example.test.ts','pending'),result('/fixture/tests/other.test.ts','passed')])).toThrow();
});

// Project the first post-bootstrap turn for each task. The separate anchor runs exercise
// actual host actions and failures. This probe never invokes a tool or a remote model.
async function project(sample:Sample, protocol:ModelProtocol, arm:'A'|'B', directory:string){
  const {setup}=sample;
  vi.stubEnv('WORKDAY_COMPACT_TOOL_CATALOG',arm==='B'?'1':'0');
  const store=await Store.open(path.join(directory,'memory.sqlite'),async()=>{});
  const credentials=new Credentials(path.join(directory,'unused.json'),{
    isEncryptionAvailable:()=>false,encryptString:()=>{throw Error('Unexpected credential access');},
    decryptString:()=>{throw Error('Unexpected credential access');}
  });
  const app=new AppService(store,credentials,{} as NativeDialogs,directory,undefined,{globalSkillRoot:null,globalHarnessRoot:null});
  const model={sourceId:'synthetic',modelId:'wire-model'};
  const works=app['works'];
  try{
    const harnessId=setup.role==='review'?BUILTIN_HARNESS_IDS.adversarial:BUILTIN_HARNESS_IDS.standard;
    const definition=builtinHarnesses().find(item=>item.id===harnessId)!;
    const version=definition.versions[0];
    const harness={name:definition.name,ref:{id:definition.id,version:version.version,hash:version.hash},graph:version.graph};
    const mcp=setup.mcp;
    const context=emptyContext();
    const w=await store.transaction(()=>{
      store.put('sources',{id:model.sourceId,enabled:true,configVersion:1,models:[{id:model.modelId,supportsTools:true}]});
      if(mcp?.selected){
        store.put('mcpServers',{id:'fixture-server',configVersion:mcp.configVersion,tools:[{name:mcp.tool,inputSchema:mcp.parameters}]});
        context.mcpRefs.push({id:'fixture-server',configVersion:mcp.configVersion,capabilityNames:[mcp.tool]});
      }
      return works.create({conversationId:'fixture',requestId:sample.id,userMessageId:'user',assistantMessageId:'reply',
        goal:sample.prompt,harness,model,sourceVersion:1,projectId:setup.project,deliverable:{format:'answer',required:false}},
        ()=>({configVersion:1,protocol}));
    });
    const browser=bindBrowser({
      grant:()=>setup.browser?.grant==='current'?'fixture-grant':null,
      execute:async()=>{throw Error('Wire projection dispatched a browser action');},release:()=>{}
    },{conversationId:'fixture',projectId:setup.project,requestId:sample.id});
    const hasDirectory=Object.keys(setup.files??{}).length>0;
    const input=[{type:'text' as const,text:sample.prompt+(setup.previousAuthorPrivateMarker??'')}];
    const request:Parameters<AppService['runtimeTools']>[0]={
      id:w.requestId,workId:w.id,conversationId:w.conversationId,userMessageId:w.userMessageId,assistantMessageId:w.assistantMessageId,
      status:'running',model,sourceVersion:w.sourceVersion,context,input,inputHash:createHash('sha256').update(JSON.stringify(input)).digest('hex'),
      snapshot:'Synthetic offline wire projection.',scopeType:setup.scope,scopeId:setup.scope==='schedule'?sample.id:w.conversationId,
      toolMap:app['toolMap'](context),toolCount:0,
      project:hasDirectory&&setup.project?{id:setup.project,version:1,directory,repository:null,sources:{},
        budget:{gets:0,elapsedMs:0,characters:0},ready:false}:undefined
    };
    const tools=app['runtimeTools'](request,[],browser);
    const baseUrl='https://synthetic.invalid/v1';
    let wire:string|undefined;
    let review=false;
    let reply=setup.candidate?.text??'synthetic reply';
    vi.stubGlobal('fetch',async(url:string,init:RequestInit)=>{
      expect(url).toBe(baseUrl+(protocol==='responses'?'/responses':'/chat/completions'));
      if((review?'review':'author')===setup.role){expect(wire).toBeUndefined();wire=String(init.body);}
      const body=protocol==='responses'
        ? {status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:reply}]}]}
        : {choices:[{finish_reason:'stop',message:{role:'assistant',content:reply}}]};
      return Response.json(body);
    });
    await works.run(w.id,new AbortController().signal,{
      instructions:request.snapshot,
      messages:[{role:'user',content:input}],
      tools,authorize:async()=>{},resolve:()=>({baseUrl,secret:'',supportsTools:true}),
      execute:async()=>{throw Error('Wire projection dispatched a tool');},onDelta:async()=>{},
      role:async input=>{
        review=input.review;
        if(review){
          const part=input.context[0].content[0];
          if(part.type!=='text')throw Error('Missing candidate');
          reply=JSON.stringify({candidateHash:JSON.parse(part.text).candidate.hash,verdict:'pass',findings:[]});
          expect(input.tools.every(tool=>tool.effect==='read')).toBe(true);
        }
        return {};
      },
      runModel:input=>runModelTurn({...input,instructions:input.instructions+'\n\n'+app['toolsCatalog'](input.tools,input.route,works.policy(w.id,input.route).compactCatalog)})
    });
    if(!wire)throw Error('Target role never dispatched '+sample.id);
    const body=JSON.parse(wire);
    const names=(body.tools??[]).map((tool:{name?:string;function?:{name:string}})=>tool.function?.name??tool.name);
    expect(names).not.toContain('workday_attachment_read');
    expect(names.includes('workday_browser')).toBe(setup.browser?.grant==='current'&&setup.role==='author');
    expect(names.includes('workday_project_read')).toBe(hasDirectory);
    expect(names.includes('workday_schedule_create')).toBe(setup.scope==='conversation'&&setup.role==='author');
    expect(names.includes('workday_meeting_create')).toBe(setup.scope==='conversation'&&setup.role==='author');
    if(mcp?.selected){expect(Object.keys(request.toolMap)).toHaveLength(1);expect(names).toContain(Object.keys(request.toolMap)[0]);}
    if(setup.previousAuthorPrivateMarker)expect(wire).not.toContain(setup.previousAuthorPrivateMarker);
    return wire;
  }finally{
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await app.dispose();
    store.close();
  }
}

it('projects the frozen synthetic cohort in both protocols with identical native capabilities',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-wire-'));
  const pairs=[];
  try{
    for(const sample of cohort.cases)for(const protocol of ['responses','chat-completions'] as const){
      const noDispatch=sample.expected.some(e=>e.kind==='effects'&&e.target==='modelCalls'&&e.count===0);
      if(noDispatch){
        pairs.push({id:sample.id,protocol,stage:'no model call expected',baselineBytes:0,compactBytes:0,savedBytes:0});
        continue;
      }
      const a=await project(sample,protocol,'A',dir);
      const b=await project(sample,protocol,'B',dir);
      const sizes=auditPair(protocol,a,b);
      expect(sizes.savedBytes).toBeGreaterThan(0);
      pairs.push({id:sample.id,protocol,stage:'post-bootstrap '+sample.setup.role,...sizes});
    }
    const output=process.env.WORKDAY_CATALOG_WIRE_REPORT;
    if(output)await fs.writeFile(output,JSON.stringify(pairs));
  }finally{await fs.rm(dir,{recursive:true,force:true});}
},60000);
