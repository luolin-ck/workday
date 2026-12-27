import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {execFileSync,spawn} from 'node:child_process';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {openCua} from '../../src/main/desktop/cua';

const enabled=process.platform==='darwin'&&process.env.WORKDAY_CUA_SMOKE==='1';
describe.skipIf(!enabled)('Cua private worker on an isolated native Mac fixture',()=>{
 let root:string,exe:string,scrollExe:string,lease:string;
 async function buildSample(name:string,bundleId:string,source:string){
  const bundle=path.join(root,name+'.app');
  const executable=path.join(bundle,'Contents/MacOS/sample');
  await mkdir(path.dirname(executable),{recursive:true});
  await writeFile(path.join(bundle,'Contents/Info.plist'),JSON.stringify({
   CFBundleIdentifier:bundleId,CFBundleExecutable:'sample',
   CFBundleName:name,CFBundlePackageType:'APPL',CFBundleVersion:'1'
  }));
  execFileSync('/usr/bin/plutil',['-convert','xml1',path.join(bundle,'Contents/Info.plist')]);
  execFileSync('/usr/bin/swiftc',[source,'-o',executable]);
  execFileSync('/usr/bin/codesign',['-s','-',bundle]);
  return executable;
 }
 beforeAll(async()=>{
  root=await mkdtemp(path.join(tmpdir(),'workday-synthetic-app-'));
  exe=await buildSample('Page Sample','org.test.pagesample','scripts/fixtures/desktop-window.swift');
  scrollExe=await buildSample('Scroll Sample','org.test.scrollsample','scripts/fixtures/desktop-scroll.swift');
  lease=path.join(root,'lease');
  execFileSync('/usr/bin/swiftc',['native/desktop-window.swift','scripts/fixtures/desktop-lease.swift','-o',lease]);
 },60000);
 afterAll(async()=>{if(root)await rm(root,{recursive:true,force:true});});
 it('validates the signed sample, captures its single window and rejects it after exit',async()=>{
  const child=spawn(exe);
  const lines=createInterface({input:child.stdout});
  try{
   const [line]=await once(lines,'line',{signal:AbortSignal.timeout(5000)});
   const {pid,windowId}=JSON.parse(line);
   expect(pid).toBe(child.pid);
   await delay(350);
   const capture=spawn(lease,[String(pid),String(windowId)]);
   const replies=createInterface({input:capture.stdout});
   const read=async(command?:string)=>{
    if(command)capture.stdin.write(command+'\n');
    const [json]=await once(replies,'line',{signal:AbortSignal.timeout(5000)});
    return JSON.parse(json);
   };
   try{
    const hello=await read();
    expect(hello.error).toBeUndefined();
    expect(hello.target).toMatchObject({bundleId:'org.test.pagesample',pid,windowId,title:'WorkDay Test Packet'});
    expect(await read('validate')).toEqual({valid:true});
    const frame=await read('capture');
    expect(frame.image?.startsWith('data:image/png;base64,')).toBe(true);
    const png=Buffer.from(frame.image.split(',')[1],'base64');
    expect(png.subarray(1,4).toString()).toBe('PNG');
    expect(png.readUInt32BE(16)).toBeGreaterThanOrEqual(460);
    expect(png.readUInt32BE(16)).toBeLessThanOrEqual(1600);
    console.log('Single-window PNG size',png.readUInt32BE(16),png.readUInt32BE(20));
    child.stdin.end();
    await once(child,'exit',{signal:AbortSignal.timeout(1500)});
    expect(await read('validate')).toEqual({valid:false});
    expect(await read('capture')).toEqual({error:'capture'});
   }finally{
    capture.stdin.end();
    replies.close();
    if(capture.exitCode===null)await once(capture,'exit',{signal:AbortSignal.timeout(1500)}).catch(()=>capture.kill());
   }
  }finally{
   if(child.exitCode===null)child.kill();
   lines.close();
  }
 },20000);
 it('observes just the sample window and changes page 1 to 2 once with a background AXPress',async()=>{
  const child=spawn(exe);
  const lines=createInterface({input:child.stdout});
  const cancel=new AbortController();
  const signal=cancel.signal;
  try{
   const [line]=await once(lines,'line',{signal:AbortSignal.timeout(5000)});
   const {pid,windowId,page}=JSON.parse(line);
   expect(pid).toBe(child.pid);
   expect(page).toBe(1);
   expect(windowId).toBeGreaterThan(0);
   const target={pid,windowId,title:'WorkDay Test Packet',app:'sample',bundleId:'org.test.pagesample',instance:'fixture'};
   await delay(350);
   const d=await openCua(target,signal);
   try{
    const initial=await d.observe(signal);
    expect(initial.some(row=>row.label==='样本第 1 页')).toBe(true);
    expect(initial.some(row=>row.role.includes('Menu'))).toBe(false);
    const next=initial.find(row=>row.role==='AXButton'&&row.enabled&&row.label==='下一页');
    expect(next?.token).toBeTruthy();
    const reports:string[]=[];
    lines.on('line',row=>reports.push(row));
    await d.click(next!.token,signal);
    await expect(d.click(next!.token,signal)).rejects.toThrow();
    await delay(300);
    expect(reports.map(r=>JSON.parse(r).page)).toEqual([2]);
    console.log('AXPress with native page reports',page,...reports.map(r=>JSON.parse(r).page));
    const after=await d.observe(signal);
    expect(after.some(row=>row.label==='样本第 2 页')).toBe(true);
    cancel.abort();
    await expect(d.observe(signal)).rejects.toThrow();
   }finally{await d.close();}
  }finally{
   cancel.abort();
   child.stdin.end();
   lines.close();
   if(child.exitCode===null)await once(child,'exit',{signal:AbortSignal.timeout(1500)}).catch(()=>child.kill());
  }
 },15000);
 it('scrolls a signed fixture in the background and reads the resulting native scroll offset',async()=>{
  const child=spawn(scrollExe);
  const lines=createInterface({input:child.stdout});
  const cancel=new AbortController();
  const signal=cancel.signal;
  try{
   const [line]=await once(lines,'line',{signal:AbortSignal.timeout(5000)});
   const {pid,windowId,offset}=JSON.parse(line);
   expect(pid).toBe(child.pid);
   expect(offset).toBe(0);
   expect(windowId).toBeGreaterThan(0);
   const target={pid,windowId,title:'WorkDay Scroll Fixture',app:'sample',bundleId:'org.test.scrollsample',instance:'fixture'};
   await delay(350);
   const d=await openCua(target,signal);
   try{
    const before=await d.observe(signal);
    expect(before.some(row=>row.label==='测试偏移 0')).toBe(true);
    const offsets:number[]=[];
    lines.on('line',row=>offsets.push(JSON.parse(row).offset));
    await d.scroll('down',signal);
    await delay(650);
    const down=offsets.at(-1);
    expect(down).toBeGreaterThan(0);
    const after=await d.observe(signal);
    expect(after.some(row=>row.label==='测试偏移 '+down)).toBe(true);
    await d.scroll('up',signal);
    await delay(650);
    const up=offsets.at(-1);
    expect(up).toBeLessThan(down!);
    const final=await d.observe(signal);
    expect(final.some(row=>row.label==='测试偏移 '+up)).toBe(true);
    console.log('Verified synthetic AppKit scroll offsets',offset,down,up);
   }finally{await d.close();}
  }finally{
   cancel.abort();
   child.stdin.end();
   lines.close();
   if(child.exitCode===null)await once(child,'exit',{signal:AbortSignal.timeout(1500)}).catch(()=>child.kill());
  }
 },20000);
});
