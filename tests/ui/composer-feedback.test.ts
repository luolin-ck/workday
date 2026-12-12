import {afterEach,expect,it,vi} from 'vitest';
import {emptyContext} from '../../src/shared/types';
import {createFeedbackStore} from '../../src/renderer/shared/feedback';

// Exercise the actual hook callbacks with retained refs and explicit lifecycle
// cleanup. Window/portal behavior is covered by the isolated Electron smoke.
const harness=vi.hoisted(()=>({slots:[] as any[],index:0,effects:[] as (()=>void)[],runtime:{} as any}));
vi.mock('react',async importOriginal=>({...await importOriginal<any>(),
 useRef:(value:any)=>{const i=harness.index++;return harness.slots[i]??(harness.slots[i]={current:value});},
 useState:(value:any)=>{const i=harness.index++;if(!(i in harness.slots))harness.slots[i]=typeof value==='function'?value():value;return [harness.slots[i],(next:any)=>{harness.slots[i]=typeof next==='function'?next(harness.slots[i]):next;}];},
 useEffect:(setup:()=>any,deps:any[])=>{const i=harness.index++,old=harness.slots[i];if(!old||deps.some((v,n)=>v!==old.deps[n])){harness.slots[i]={deps,cleanup:old?.cleanup};harness.effects.push(()=>{old?.cleanup?.();harness.slots[i].cleanup=setup();});}},
 useLayoutEffect:()=>{},useId:()=> 'fixture-id'
}));
vi.mock('../../src/renderer/shared/ui',()=>({useApp:()=>harness.runtime,Hint:()=>null}));
vi.mock('../../src/renderer/shared/icons',()=>({Icon:()=>null}));
vi.mock('@mantine/core',()=>({ActionIcon:()=>null}));
import {useComposerAttachments} from '../../src/renderer/chat/ComposerAttachments';
import {useComposerSuggestions} from '../../src/renderer/chat/ComposerSuggestions';

function render<T>(callback:()=>T){harness.index=0;const result=callback();for(const effect of harness.effects.splice(0))effect();return result;}
function unmount(){for(const slot of harness.slots)slot?.cleanup?.();}
afterEach(()=>{unmount();harness.slots=[];harness.effects=[];vi.useRealTimers();vi.unstubAllGlobals();});
const owner={projectId:null,conversationId:null,draftKey:'00000000-0000-4000-8000-000000000001'};

it('offers @ knowledge references in ordinary chat and hides them in component management',()=>{
 vi.stubGlobal('document',{addEventListener:vi.fn(),removeEventListener:vi.fn()});
 vi.stubGlobal('requestAnimationFrame',vi.fn());
 let management=true;
 const change=vi.fn(),input={value:'@',selectionStart:1,selectionEnd:1},ref={id:'note',version:2};
 harness.runtime={call:vi.fn(async()=>({skills:[]})),report:vi.fn(),state:{conversations:[],skills:[],plugins:[],knowledge:[{...ref,name:'Note',projectId:null,category:'测试约定',content:'Memory'}]}};
 const hook=()=>useComposerSuggestions({input:input.value,onInput:vi.fn(),inputRef:{current:input as any},anchorRef:{current:null},owner,scope:'test',disabled:false,management,context:emptyContext(),onContext:change,onCommand:vi.fn(),onPlugin:vi.fn()});
 render(hook).detect(input as any);
 const choose=()=>render(hook).onKeyDown({key:'Enter',nativeEvent:{},preventDefault:vi.fn()} as any);
 choose();expect(change).not.toHaveBeenCalled();
 management=false;input.value='@测试约定';input.selectionStart=input.selectionEnd=input.value.length;
 render(hook).detect(input as any);choose();expect(change).toHaveBeenCalledWith({...emptyContext(),knowledgeRefs:[ref]});
});

it.each(['upload','remove'] as const)('retains a delayed %s failure in A after switching to B',async operation=>{
 const feedback=createFeedbackStore(),changes=vi.fn();let reject!:(error:Error)=>void;
 const call=vi.fn(()=>new Promise((_,no)=>{reject=no;}));let scope='A';
 const hook=()=>{harness.runtime={call,report:feedback.reporter(scope)};return useComposerAttachments({owner,scope,value:emptyContext(),onChange:changes,onBusyChange:vi.fn(),disabled:false});};
 const a=render(hook);if(operation==='upload')a.upload();else a.remove('fixture');
 scope='B';render(hook);reject(new Error(operation+' fixture failed'));await Promise.resolve();await Promise.resolve();
 expect(feedback.get('A')).toBe(operation+' fixture failed');expect(feedback.get('B')).toBe('');expect(changes).not.toHaveBeenCalled();
});
it('keeps an active attachment error inline and reports an unmounted operation to its owner',async()=>{
 const feedback=createFeedbackStore();let reject!:(error:Error)=>void;
 harness.runtime={call:()=>new Promise((_,no)=>{reject=no;}),report:feedback.reporter('A')};
 const hook=()=>useComposerAttachments({owner,scope:'A',value:emptyContext(),onChange:vi.fn(),onBusyChange:vi.fn(),disabled:false});
 render(hook).upload();reject(new Error('inline'));await Promise.resolve();await Promise.resolve();
 expect(render(hook).error).toBe('inline');expect(feedback.get('A')).toBe('');
 render(hook).upload();unmount();reject(new Error('after unmount'));await Promise.resolve();await Promise.resolve();
 expect(feedback.get('A')).toBe('after unmount');
});
it('retains selected-reference rejection for A after switching and never applies the stale selection',async()=>{
 vi.stubGlobal('document',{addEventListener:vi.fn(),removeEventListener:vi.fn()});
 vi.useFakeTimers();const feedback=createFeedbackStore(),change=vi.fn();let scope='A',reject!:(error:Error)=>void;
 const reference={id:'ref',title:'Referenced chat',version:1,digest:'digest',projectName:'None'};
 const conversations=vi.fn().mockResolvedValueOnce([reference]).mockImplementationOnce(()=>new Promise((_,no)=>{reject=no;}));
 const call=(op:string)=>op==='skills.catalog'?Promise.resolve({skills:[]}):conversations();
 const input={value:'@',selectionStart:1,selectionEnd:1};
 const hook=()=>{harness.runtime={call,report:feedback.reporter(scope),state:{conversations:[{...reference,archived:false,activeRequestId:null}],skills:[],plugins:[],knowledge:[]}};return useComposerSuggestions({input:'@',onInput:change,inputRef:{current:input as any},anchorRef:{current:null},owner,scope,disabled:false,context:emptyContext(),onContext:change,onCommand:vi.fn(),onPlugin:vi.fn()});};
 let suggestions=render(hook);suggestions.detect(input as any);render(hook);await vi.advanceTimersByTimeAsync(125);suggestions=render(hook);
 suggestions.onKeyDown({key:'Enter',nativeEvent:{},preventDefault:vi.fn()} as any);expect(conversations).toHaveBeenCalledTimes(2);
 scope='B';render(hook);reject(new Error('reference fixture failed'));await Promise.resolve();await Promise.resolve();
 expect(feedback.get('A')).toBe('reference fixture failed');expect(feedback.get('B')).toBe('');expect(change).not.toHaveBeenCalled();
});
