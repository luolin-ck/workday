import {execFile,execFileSync} from 'node:child_process';
import {once} from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';
import {expect,it,vi} from 'vitest';
import {runLocalCodexTurn} from '../../src/main/chat/local-codex';
import type {ModelTurnInput} from '../../src/main/cowork/runtime-contracts';

it.runIf(process.env.WORKDAY_TEST_REAL_CODEX==='1')('sends compatible reasoning effort and service tier for the selected CLI model',async()=>{
 const executable=process.env.WORKDAY_CODEX_CLI??path.join(os.homedir(),'.local/bin/codex');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-cli-model-selection-'));
 const mock=require('../../scripts/fixtures/mock-model.cjs').createMockServer({respond:()=>({text:'OK'})});
 try {
  mock.server.listen(0,'127.0.0.1');await once(mock.server,'listening');
  vi.stubEnv('WORKDAY_CODEX_CLI',executable);vi.stubEnv('HOME',dir);vi.stubEnv('CODEX_HOME',dir);
  vi.stubEnv('HTTP_PROXY','http://127.0.0.1:9');vi.stubEnv('HTTPS_PROXY','http://127.0.0.1:9');vi.stubEnv('NO_PROXY','127.0.0.1');
  const bundled=JSON.parse(execFileSync(executable,['debug','models','--bundled'],{cwd:dir,encoding:'utf8',maxBuffer:8_000_000})).models;
  const source=bundled[0],efforts=['low','medium','high','xhigh','max'];
  const model=(slug:string,levels:string[],priority:boolean)=>({...source,slug,display_name:slug,visibility:'list',supported_in_api:true,
   default_reasoning_level:'medium',supported_reasoning_levels:levels.map(effort=>({effort,description:effort})),
   service_tiers:priority?[{id:'priority',name:'Fast',description:'Fast'}]:[],additional_speed_tiers:priority?['fast']:[]});
  const models=[model('gpt-6.2-astra',[...efforts,'ultra'],true),model('gpt-5.6-luna',efforts,true),model('gpt-5.4-mini',efforts,false)];
  const catalog=path.join(dir,'models.json');
  await fs.writeFile(catalog,JSON.stringify({models}));
  await fs.writeFile(path.join(dir,'config.toml'),[
   'model="gpt-6.2-astra"','model_reasoning_effort="ultra"','service_tier="priority"','model_provider="fixture"',
   'model_catalog_json='+JSON.stringify(catalog),'[model_providers.fixture]','name="Fixture"',
   'base_url="http://127.0.0.1:'+mock.server.address().port+'/v1"','wire_api="responses"','supports_websockets=false',
   'request_max_retries=0','stream_max_retries=0'
  ].join('\n'));
  function wireSettings(){
   const {model,reasoning,service_tier}=mock.requests.at(-1).body;
   return {model,effort:reasoning?.effort,tier:service_tier};
  }
  const direct=promisify(execFile)(executable,['exec','--ephemeral','--skip-git-repo-check','--sandbox','read-only','Reply OK.'],{cwd:dir,timeout:15000});
  direct.child.stdin?.end();
  await direct;
  const cliDefault=wireSettings();
  async function send(modelId:string,reasoningEffort?:ModelTurnInput['reasoningEffort']){
   const result=await runLocalCodexTurn({route:{sourceId:'fixture',sourceVersion:1,modelId,protocol:'codex-cli'},baseUrl:'',secret:'',
    messages:[{role:'user',content:[{type:'text',text:'Reply OK.'}]}],nativeHistory:[],tools:[],instructions:'Reply OK.',reasoningEffort,signal:AbortSignal.timeout(15000)});
   expect(result.text).toBe('OK');
   return wireSettings();
  }
  const inherited=await send('codex-default'),switched=await send('gpt-5.6-luna'),explicit=await send('gpt-5.6-luna','high'),withoutTier=await send('gpt-5.4-mini');
  console.info('Isolated CLI wire settings', {cliDefault,inherited,switched,explicit,withoutTier});
  expect(inherited).toEqual(cliDefault);
  expect(inherited.model).toBe('gpt-6.2-astra');
  expect(inherited.tier).toBe('priority');
  expect(switched).toEqual({model:'gpt-5.6-luna',effort:'max',tier:'priority'});
  expect(explicit).toEqual({model:'gpt-5.6-luna',effort:'high',tier:'priority'});
  expect(withoutTier).toEqual({model:'gpt-5.4-mini',effort:'max',tier:undefined});
 } finally {
  vi.unstubAllEnvs();
  mock.server.closeAllConnections();await new Promise<void>(resolve=>mock.server.close(()=>resolve()));
  await fs.rm(dir,{recursive:true,force:true});
 }
},60000);
