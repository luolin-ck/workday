import {describe,expect,it} from 'vitest';
import {fakeImage,page,setup} from './attended-fixture';

// Synthetic evidence only. These tests exercise the real application host and
// permission checks, not the user's Mac, live AX, Vision or an external model.
describe('simulated report window',()=>{
 it.each(Array.from({length:20},(_,i)=>i))('maps the report date to its source in crop %i',async i=>{
  const f=setup('navigate');
  const width=[800,960,1200,1440,1600][i%5],height=600+(i%4)*120;
  const crop={x:12*i,y:5*i,width:width-16*i,height:height-10*i};
  const date='2026-12-'+String(i+1).padStart(2,'0');
  const heading='发布日期 '+date;
  const line={text:heading,x:18+i,y:40+2*i,width:125+i,height:20};
  f.platform.ask.mockImplementation(async p=>p.image?
    {allow:true,image:fakeImage,frame:{width,height,crop}}:{allow:true,mode:'navigate'});
  f.selected.readText.mockResolvedValue([{...line,text:'合同编号',y:4},line]);
  f.driver.observe.mockResolvedValueOnce(page()).mockResolvedValueOnce(page())
    .mockResolvedValue([...page(2),{role:'AXStaticText',label:heading,token:''}]);
  try{
   const {result,image}=await f.host.execute(f.context,{action:'readText'});
   expect(image).toBeUndefined();
   const source=(result.lines as typeof line[]).find(row=>row.text.startsWith('发布日期'))!;
   expect(source.text).toBe(heading);
   const {text,...bounds}=source;
   await f.host.execute(f.context,{action:'guide',frame:String(result.frame),...bounds});
   expect(f.selected.mark).toHaveBeenCalledExactlyOnceWith({
    x:(crop.x+line.x)/width,y:(crop.y+line.y)/height,width:line.width/width,height:line.height/height
   },expect.any(AbortSignal));
   await f.observe();
   const shot=await f.host.execute(f.context,{action:'screenshot'});
   await f.host.execute(f.context,{action:'locate',frame:String(shot.result.frame),label:'下一页',
    x:Math.floor(.35*width)-crop.x,y:Math.floor(.44*height)-crop.y});
   expect(f.driver.click).toHaveBeenCalledExactlyOnceWith('page1',expect.any(AbortSignal));
   const checked=await f.observe();
   expect(checked.controls[0].label).toBe('第2页');
   expect(checked.controls.at(-1)?.label).toBe(text);
  }finally{f.host.release(f.context.requestId);}
 });
});

describe('simulated Preview search field',()=>{
 const words=['表格章节','计划 A/B','项目（讨论稿）','设计说明 📎','第六章 á','试验报告 3.14'];
 const blocked=['\n回车','\r\n换行','\t切换焦点','\u2028分行','\u001b按键','\u202e隐藏'];
 it.each(Array.from({length:30},(_,i)=>i))('verifies the exact Chinese query and blocks unsafe variant %i',async i=>{
  const f=setup('navigate');
  const text=words[i%words.length]+String(i);
  const {searchRef}=await f.observe();
  let field='';
  f.selected.insertSearch.mockImplementationOnce(async(id,value,signal)=>{
   if(field||id!=='native-secret-token'||signal.aborted)return 'refused';
   field=value;
   return field===text?'verified':'unknown';
  });
  const command={action:'search' as const,ref:searchRef!,text};
  const {result}=await f.host.execute(f.context,command);
  expect(result).toEqual({status:'verified'});
  expect(field).toBe(text);
  expect(f.platform.ask.mock.calls.at(-1)?.[0]).toMatchObject({kind:'search',action:text});
  await expect(f.host.execute(f.context,command)).rejects.toThrow();
  expect(f.selected.insertSearch).toHaveBeenCalledOnce();
  expect(f.driver.click).not.toHaveBeenCalled();
  const g=setup('navigate');
  const {searchRef:next}=await g.observe();
  await expect(g.host.execute(g.context,{action:'search',ref:next!,text:text+blocked[i%blocked.length]}))
    .rejects.toMatchObject({code:'PERMISSION'});
  expect(g.selected.insertSearch).not.toHaveBeenCalled();
 });
});
