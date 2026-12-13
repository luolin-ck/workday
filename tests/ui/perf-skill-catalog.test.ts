import {it,expect,vi} from 'vitest';
const runtime=vi.hoisted(()=>({state:{skills:[],plugins:[]},call:vi.fn(async()=>({skills:[]})),report:vi.fn()}));
vi.mock('react',()=>({useState:(value:unknown)=>[value,vi.fn()],useRef:(current:unknown)=>({current}),useEffect:(effect:()=>void)=>effect()}));
vi.mock('../../src/renderer/shared/ui',()=>({useApp:()=>runtime}));
import {useSkillCatalog} from '../../src/renderer/chat/useSkillCatalog';
it('coalesces the two simultaneous composer catalog reads, respecting project and subsequent refreshes',async()=>{
 useSkillCatalog('a');useSkillCatalog('a');useSkillCatalog('b');
 expect(runtime.call).toHaveBeenCalledTimes(2);
 await Promise.all(runtime.call.mock.results.map(result=>result.value));
 useSkillCatalog('a');
 expect(runtime.call).toHaveBeenCalledTimes(3);
});
