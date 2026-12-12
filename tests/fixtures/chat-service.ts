import {it,expect,afterEach,vi} from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import {Store,atomicWrite} from '../../src/main/storage/store';
import {Credentials} from '../../src/main/storage/credentials';
import {AppService} from '../../src/main/service';
import {emptyContext} from '../../src/shared/types';
import type {ModelTurnRunner} from '../../src/main/cowork/runtime-contracts';
import {createTurnFixture} from './codex-turn';
import {settledRequest} from './request-completion';
const cleanup:(()=>Promise<unknown>)[]=[];
afterEach(async()=>{vi.unstubAllGlobals();vi.restoreAllMocks();for(const fn of cleanup.splice(0).reverse())await fn();});
const identity=()=>({id:randomUUID(),version:1,createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});
async function fixture(runModel?:ModelTurnRunner){await fs.mkdir('test-data',{recursive:true});const dir=await fs.mkdtemp(path.resolve('test-data/chat-context-'));const store=await Store.open(path.join(dir,'workday.sqlite'));const credentials=new Credentials(path.join(dir,'credentials.json'),{isEncryptionAvailable:()=>true,encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()});await credentials.init();let picked:string[]=[];let backupPath:string|null=null;const host=createTurnFixture();host.reply(turn=>turn.onDelta("COMPLETED_SYNTHETIC_REPLY"));const service=new AppService(store,credentials,{openProject:async()=>null,openText:async()=>null,openSkill:async()=>null,openPlugin:async()=>null,openAttachments:async()=>picked,saveBackup:async()=>backupPath,openBackup:async()=>backupPath,openExternal:async()=>{},openDirectory:async()=>{}} as any,dir,runModel??host.run,{globalSkillRoot:null,globalHarnessRoot:null});cleanup.push(async()=>{await service.dispose();store.close();await fs.rm(dir,{recursive:true,force:true});});const s=await service.call('sources.save',{name:'Synthetic',baseUrl:'https://model.invalid/v1',models:[{id:'plain',name:'plain',supportsTools:false}]}),model={sourceId:s.id,modelId:'plain'};const chat=await service.call('conversations.create',{projectId:null,date:null,model});return {dir,store,service,model,chat,host,get bodies():any[]{return host.turns.map(({instructions,input,threadId,model,toolsEnabled})=>({instructions,input,threadId,model,toolsEnabled}));},pick:(paths:string[])=>picked=paths,backup:(p:string|null)=>backupPath=p,response:host.reply};}
async function done(f:Awaited<ReturnType<typeof fixture>>,result:{requestId:string},status='complete'){
 const request=await settledRequest(f.service,result.requestId);
 expect(request.status).toBe(status);
}
async function reference(f:Awaited<ReturnType<typeof fixture>>){const source=await f.service.call('conversations.create',{title:'Reference',projectId:null,date:null,model:f.model});const sent=await f.service.call('chat.send',{conversationId:source.id,text:'REFERENCE_USER_TEXT',model:f.model,context:emptyContext()});await done(f,sent);return f.store.get<any>('conversations',source.id);}

export {fixture,done,reference,identity};
