import {expect,it,vi} from 'vitest';
const {blocks,probeInput,runBlock,summary,usageCost}=require('../../scripts/evaluation/cowork-cache-probe.cjs');
const models=['A','B'],snapshot={instructions:'test tool catalog',tools:[]};
const conn={source:{id:'source',configVersion:1,protocol:'responses',baseUrl:'https://fixture.invalid'},model:{modelId:'A'},credentials:{get:()=>''}};
const tariff={input:8,cachedInput:0.4,output:40,cacheWrite:10,maxCacheWrite:20,shortContext:272000};
it('balances fresh vs primed measurement order across all twelve randomized blocks',()=>{
 const schedule=blocks(models,3,20261207);
 expect(schedule).toHaveLength(12);expect(schedule.filter((s:any)=>s.order[0]==='fresh')).toHaveLength(6);
 expect(blocks(models,3,20261207)).toEqual(schedule);
 expect(new Set(schedule.map((s:any)=>JSON.stringify([s.model,s.arm,s.trial]))).size).toBe(12);
});
it('reuses only the primed prefix, holds materials fixed and changes the warmup suffix',()=>{
 const block=blocks(models,3,20261207)[0],a=probeInput(block,'warmup','run-one',snapshot,conn),b=probeInput(block,'primed','run-one',snapshot,conn),c=probeInput(block,'fresh','run-one',snapshot,conn);
 expect(a.input.instructions).toEqual(b.input.instructions);expect(a.prefixHash).toBe(b.prefixHash);
 expect(c.prefixHash).not.toBe(a.prefixHash);expect(c.materialHash).toBe(a.materialHash);
 expect(b.input.messages).toEqual(c.input.messages);expect(a.input.messages).not.toEqual(b.input.messages);
 expect(a.input.instructions.length).toBeGreaterThan(5000);expect(probeInput(block,'fresh','run-two',snapshot,conn).prefixHash).not.toBe(c.prefixHash);
});
it('records misses and unreported cache separately and keeps failed warmup attempts',async()=>{
 const runner=vi.fn().mockRejectedValueOnce(Error('fixture fail')).mockResolvedValue({text:'WD-CACHE-B',calls:[],usage:{inputTokens:2000,outputTokens:10}});
 const rows:any[]=[],block={model:'A',arm:'baseline',trial:0,order:['fresh','primed']};
 await runBlock(block,'run-test',snapshot,conn,tariff,runner,(r:any)=>rows.push(r));
 expect(runner).toHaveBeenCalledTimes(3);expect(rows.map(r=>r.condition)).toEqual(['warmup','fresh','primed']);
 expect(rows[2]).toMatchObject({primingConfirmed:false,observedCache:'unknown'});
 expect(rows[0].usage).toBe(null);expect(rows[0].error).not.toContain('fixture fail');
 const report=summary(rows);expect(report[0].pairedLatencyMs.pairs).toBe(0);
 expect(usageCost({inputTokens:2000,outputTokens:10,cachedInputTokens:0,cacheWriteTokens:0},tariff)).toEqual({minimumUSD:.0164,maximumUSD:.0164,exact:true});
});
