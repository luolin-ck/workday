import {expect,it,vi} from 'vitest';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
const {openBlindPacket}=require('../../scripts/evaluation/cowork-blind-packet.cjs');

it('exports only blind fields, supplemental instructions and verified final artifact bytes',async()=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'workday-blind-'));
  try{
    const output=await openBlindPacket(dir),text='最终校样',sha256=createHash('sha256').update(text).digest('hex');
    const sample={arm:'baseline',prompt:'生成校样',quality:'核对正文',steps:[{action:'work.steer',text:'加入最新编号'}]};
    const work={id:'private-work-id',status:'completed',artifacts:[
      {id:'old',name:'report.md',sha256:'stale'},{id:'new',name:'report.md',sha256}
    ],runtime:{graph:{candidate:{artifacts:[{id:'new',sha256}]}}}};
    const ctx={store:{get:()=>work},service:{call:vi.fn(async()=>({text}))}};
    const id=await output.add(sample,ctx,{workId:work.id},{content:'交付完毕',metrics:{rounds:5}});
    const [file]=await fs.readdir(dir),packet=JSON.parse(await fs.readFile(path.join(dir,file),'utf8'));
    expect(id).toMatch(/^[a-f0-9-]{36}$/);
    expect(packet).toEqual({tickets:[{reviewId:id,prompt:'生成校样\n\n用户补充：加入最新编号',rubric:'核对正文',reply:'交付完毕',artifacts:[{name:'report.md',text}]}]});
    expect(ctx.service.call).toHaveBeenCalledOnce();
    expect(ctx.service.call).toHaveBeenCalledWith('work.artifact.read',{workId:work.id,artifactId:'new'});
    ctx.service.call.mockResolvedValue({text:'损坏'});
    await expect(output.add(sample,ctx,{workId:work.id},{content:'交付完毕'})).rejects.toThrow();
    expect(JSON.parse(await fs.readFile(path.join(dir,file),'utf8'))).toEqual(packet);
  }finally{await fs.rm(dir,{recursive:true,force:true});}
});
