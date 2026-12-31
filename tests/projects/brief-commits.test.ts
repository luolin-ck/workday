import {expect,it,vi} from 'vitest';
import {GitHub} from '../../src/main/projects/github';
const ref={provider:'github' as const,name:'test',owner:'user',repositoryId:9,connectionId:'fixture',defaultBranch:'main'};
const sha=(i:number)=>i.toString(16).padStart(40,'0');
const commit=(i:number)=>({sha:sha(i),commit:{message:'测试修改'+i+'\nprivate body',committer:{date:'2026-12-30T12:00:00Z'}}});
function setup(){
 const gh=new GitHub('synthetic');const request=vi.fn(async(route:string)=>{
  if(route.endsWith('/commits/main'))return sha(35);
  if(route.includes('?'))return route.includes('page=2')?[commit(5),commit(4)]:Array.from({length:30},(_,i)=>commit(35-i));
  return {id:9,name:'test',owner:{login:'user'},default_branch:'main',private:false,description:null};
 });
 Object.assign(gh,{request});return {gh,request};
}
it('pins the branch, paginates until the previous commit and excludes the old boundary',async()=>{
 const {gh,request}=setup();
 const result=await gh.briefCommits(ref,sha(5),'2026-12-30T00:00:00Z',new AbortController().signal);
 expect(result.items).toHaveLength(30);expect(result.head).toBe(sha(35));expect(result.gap).toBe(false);
 expect(JSON.stringify(result)).not.toContain('private body');
 expect(request.mock.calls.some(([url])=>url.includes('sha='+sha(35))&&url.includes('&page=2'))).toBe(true);
});
it('marks missing history, avoids redundant calls and respects cancellation',async()=>{
 const {gh,request}=setup();
 expect((await gh.briefCommits(ref,sha(1),'2026-12-30T00:00:00Z',new AbortController().signal)).gap).toBe(true);
 request.mockClear();
 expect((await gh.briefCommits(ref,sha(35),'2026-12-30T00:00:00Z',new AbortController().signal)).items).toHaveLength(0);
 expect(request).toHaveBeenCalledTimes(2);
 await expect(gh.briefCommits(ref,undefined,'2026-12-30T00:00:00Z',AbortSignal.abort())).rejects.toThrow();
});
