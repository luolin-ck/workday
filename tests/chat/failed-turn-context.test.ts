import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {expect,it} from 'vitest';
import {AppError} from '../../src/main/validation';
import type {ModelTurnInput} from '../../src/main/cowork/runtime-contracts';
import {emptyContext,type ModelRef} from '../../src/shared/types';
import {fixture,done} from '../fixtures/chat-service';

const marker='WorkDay verified prior turn';
const diagnostic='PRIVATE_DIAGNOSTIC_AND_UNVERIFIED_TOOL_NAME';
async function failedImage(){
 const f=await fixture();
 const source=await f.service.call('sources.save',{protocol:'codex-cli',name:'Local fixture',baseUrl:'',models:[]});
 const model={sourceId:source.id,modelId:'codex-default'};
 f.pick([path.resolve('tests/fixtures/attachment-image.jpg')]);
 const owner={projectId:null,conversationId:f.chat.id,draftKey:randomUUID()};
 const attachmentRefs=await f.service.call('context.attachments.pick',{owner});
 f.response(()=>{throw new AppError('CLI_TOOL_NOT_OFFERED',diagnostic);});
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,model,text:'Read the selected image',context:{...emptyContext(),attachmentRefs},owner});
 await done(f,sent,'failed');
 const send=(text:string,destination:ModelRef=model)=>f.service.call('chat.send',{conversationId:f.chat.id,model:destination,text,context:emptyContext()});
 return {f,model,sent,send};
}

it('retains the original image across in-request correction; passes verified failure facts, without prior image bytes, to two same-source follow-ups',async()=>{
 const {f,send}=await failedImage();
 expect(f.host.nativeTurns).toHaveLength(4);
 expect(f.host.nativeTurns[2].toolRecovery).toBe(true);
 expect(f.host.nativeTurns[3]).toMatchObject({toolRecovery:true,tools:[]});
 const image=f.host.nativeTurns[0].nativeHistory.flatMap(m=>Array.isArray(m.content)?m.content:[]).find(p=>p.type==='image_url')?.image_url?.url;
 expect(image).toMatch(/^data:image\//);
 for(const turn of f.host.nativeTurns.slice(1))expect(JSON.stringify(turn.nativeHistory)).toContain(image);
 f.response(t=>t.onDelta('Synthetic follow-up'));
 for(const [n,text] of ['Why did that fail?','Were there any tool results?','Another request'].entries()){
  const start=f.host.nativeTurns.length;await done(f,await send(text));
  const turns=f.host.nativeTurns.slice(start);expect(turns).toHaveLength(1);
  const {instructions,nativeHistory}=turns[0];
  if(n<2){
   expect(instructions).toContain(marker);
   expect(instructions).toContain('"failure":"CLI_TOOL_NOT_OFFERED"');
   expect(instructions).toContain('"modelCalls":4');
   expect(instructions).toContain('"userImageCount":1');
   expect(instructions).toContain('重试此轮');
   expect(instructions).toContain('"recordedToolCalls":0');
   expect(instructions).toContain('"completedToolReceipts":0');
   expect(instructions).toContain('"userTurnsAgo":'+(n+1));
  }else expect(instructions).not.toContain(marker);
  expect(JSON.stringify([instructions,nativeHistory])).not.toContain(image);
  expect(JSON.stringify([instructions,nativeHistory])).not.toMatch(/PRIVATE_DIAGNOSTIC|attachment-image\.jpg/);
 }
});

it('keeps the original image on explicit checkpoint retry and clears the failure after success',async()=>{
 const {f,sent,send}=await failedImage();
 const start=f.host.nativeTurns.length;
 f.response(t=>t.onDelta('Retried successfully'));
 await done(f,await f.service.call('chat.retry',{conversationId:f.chat.id,userMessageId:sent.userMessageId}));
 expect(JSON.stringify(f.host.nativeTurns.slice(start).map(t=>t.nativeHistory))).toMatch(/data:image\//);
 await done(f,await send('What happened?'));
 expect(f.host.nativeTurns.at(-1)!.instructions).not.toContain(marker);
});

it('does not transfer failure details or image metadata with explicit cross-source chat text or when returning from another source',async()=>{
 const {f,send,model}=await failedImage();
 f.response(t=>t.onDelta('Fixture answer'));
 const sent=await f.service.call('chat.send',{conversationId:f.chat.id,model:f.model,text:'New source',context:emptyContext(),
  historyTransfer:{sourceId:model.sourceId,sourceVersion:1,destinationVersion:1}});
 await done(f,sent);
 const check=(turn:Pick<ModelTurnInput,'nativeHistory'|'instructions'>)=>expect(JSON.stringify([turn.nativeHistory,turn.instructions])).not.toMatch(/WorkDay verified prior turn|PRIVATE_DIAGNOSTIC|data:image\/|attachment-image\.jpg/);
 check(f.host.nativeTurns.at(-1)!);
 await done(f,await send('Original source again'));check(f.host.nativeTurns.at(-1)!);
});

it('keeps a real earlier tool receipt distinct from the rejected batch',async()=>{
 const f=await fixture();
 const source=await f.service.call('sources.save',{protocol:'codex-cli',name:'Local fixture',baseUrl:'',models:[]});
 const model={sourceId:source.id,modelId:'codex-default'};
 let first=true;
 f.response(async turn=>{
  if(first){first=false;await turn.onTool('time-receipt','workday_time',{});}
  throw new AppError('CLI_TOOL_NOT_OFFERED',diagnostic);
 });
 const send=(text:string)=>f.service.call('chat.send',{conversationId:f.chat.id,model,text,context:emptyContext()});
 await done(f,await send('Check what was executed'),'failed');
 f.response(t=>t.onDelta('Fixture reply'));await done(f,await send('Did anything run?'));
 expect(f.host.nativeTurns.at(-1)!.instructions).toContain('"recordedToolCalls":1,"completedToolReceipts":1');
});
