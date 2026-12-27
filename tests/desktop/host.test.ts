import {describe, expect, it, vi} from 'vitest';
import type {DesktopElement, DesktopTarget} from '../../src/main/desktop/contracts';
import {ApplicationControl, type DesktopPlatform} from '../../src/main/desktop/host';

function setup() {
  const target:DesktopTarget = {pid:13,windowId:4,title:'样本',app:'示例',bundleId:'test.app',instance:'start-1'};
  const page = (n=1):DesktopElement[] => [
    {role:'AXStaticText',label:'第 '+n+' 页',token:''},
    {role:'AXButton',label:'下一页',token:'private-token'},
    {role:'AXButton',label:'发送',token:'unsafe'},
    {role:'AXSecureTextField',label:'保密',value:'secret',token:'p'}
  ];
  const driver = {
    observe:vi.fn(async()=>page()),click:vi.fn(async()=>{}),scroll:vi.fn(async()=>{}),close:vi.fn(async()=>{})
  };
  const selected = {target,validate:vi.fn(async()=>true),capture:vi.fn(async()=>'data:image/png;base64,1234'),close:vi.fn()};
  const platform = {
    enabled:vi.fn(()=>true), pick:vi.fn(async()=>selected), open:vi.fn(async()=>driver),
    ask:vi.fn<DesktopPlatform['ask']>(async()=>({allow:true})), status:vi.fn()
  };
  const controller=new AbortController();
  const context={requestId:'r1',conversationId:'project-chat',projectId:null,recipient:'Test · model',signal:controller.signal};
  const host=new ApplicationControl(platform);
  const observe=()=>host.execute(context,{action:'observe'});
  async function ref() {
    const {result}=await observe();
    return (result.controls as {ref?:string}[]).find(el=>el.ref)!.ref!;
  }
  return {host,context,observe,ref,platform,selected,driver,page,controller};
}
describe('one-window computer use',()=>{
  it('confirms a target and sends filtered observations, never driver tokens or unsafe refs',async()=>{
    const {observe,platform}=setup();
    const {result}=await observe();
    expect(platform.ask).toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toMatch(/private-token|secret|保密|unsafe/);
    expect(result.controls).toEqual(expect.arrayContaining([expect.objectContaining({label:'下一页',ref:expect.any(String)})]));
    expect((result.controls as {ref?:string}[]).filter(e=>e.ref)).toHaveLength(1);
  });
  it('does not start a worker when disabled or refused',async()=>{
    const {observe,platform,host}=setup();
    platform.enabled.mockReturnValueOnce(false);
    await expect(observe()).rejects.toThrow();
    expect(platform.pick).not.toHaveBeenCalled();
    platform.ask.mockResolvedValueOnce({allow:false});
    await expect(observe()).rejects.toThrow();
    expect(platform.open).not.toHaveBeenCalled();
    expect(host.active('r1')).toBe(false);
  });
  it('pins a request to the same conversation, project and recipient',async()=>{
    const {observe,host,context,driver}=setup();
    await observe();
    await expect(host.execute({...context,requestId:'r2'},{action:'observe'})).rejects.toThrow();
    await expect(host.execute({...context,recipient:'other'},{action:'observe'})).rejects.toThrow();
    expect(driver.observe).toHaveBeenCalledTimes(1);
  });
  it('rechecks the approved action, consumes its ref and observes a change',async()=>{
    const {ref,page,host,driver,context}=setup();
    const action={action:'click' as const,ref:await ref()};
    driver.observe.mockResolvedValueOnce(page()).mockResolvedValueOnce(page(2));
    expect((await host.execute(context,action)).result.status).toBe('changed');
    await expect(host.execute(context,action)).rejects.toThrow();
    expect(driver.click).toHaveBeenCalledTimes(1);
  });
  it('drops a stale or ambiguous action without dispatch',async()=>{
    const {ref,page,host,driver,context}=setup();
    const action={action:'click' as const,ref:await ref()};
    driver.observe.mockResolvedValueOnce([...page(),page()[1]]);
    await expect(host.execute(context,action)).rejects.toThrow();
    expect(driver.click).not.toHaveBeenCalled();
  });
  it('expires the grant after five minutes and never reopens it for the same turn',async()=>{
    vi.useFakeTimers();
    try{
      const {observe,host,selected,platform,driver}=setup();
      await observe();
      vi.advanceTimersByTime(300_001);
      expect(host.active('r1')).toBe(false);
      expect(selected.close).toHaveBeenCalledOnce();
      expect(driver.close).toHaveBeenCalledOnce();
      await expect(observe()).rejects.toThrow();
      expect(platform.pick).toHaveBeenCalledOnce();
    }finally{vi.useRealTimers();}
  });
  it('discards an action whose control expires while waiting for consent',async()=>{
    vi.useFakeTimers();
    try{
      const {ref,host,platform,driver,context}=setup();
      const action={action:'click' as const,ref:await ref()};
      platform.ask.mockImplementationOnce(async()=>{
        vi.advanceTimersByTime(60_001);
        return {allow:true};
      });
      await expect(host.execute(context,action)).rejects.toThrow();
      expect(driver.click).not.toHaveBeenCalled();
    }finally{vi.useRealTimers();}
  });
  it('refuses changed window identity during approval and denies sensitive applications',async()=>{
    const {observe,selected,driver,platform}=setup();
    platform.ask.mockImplementation(async p=>{
      if(p.kind==='read')selected.validate.mockResolvedValue(false);
      return {allow:true};
    });
    await expect(observe()).rejects.toThrow();
    expect(driver.observe).not.toHaveBeenCalled();
    for(const app of ['com.apple.Terminal','com.apple.systempreferences','com.1password.1password','local.workday.desktop']){
      const x=setup();
      x.selected.target.bundleId=app;
      await expect(x.observe()).rejects.toThrow();
      expect(x.platform.open).not.toHaveBeenCalled();
    }
  });
  it('revokes pending approval immediately and never dispatches late',async()=>{
    const {ref,host,platform,driver,context}=setup();
    const action={action:'click' as const,ref:await ref()};
    platform.ask.mockImplementationOnce(async()=>{host.revoke();return {allow:true};});
    await expect(host.execute(context,action)).rejects.toThrow();
    expect(driver.click).not.toHaveBeenCalled();
    expect(driver.close).toHaveBeenCalledOnce();
  });
  it('releases when aborted and discards a late snapshot',async()=>{
    const {observe,selected,controller,host}=setup();
    await observe();
    selected.capture.mockImplementationOnce(async()=>{controller.abort();return 'private';});
    await expect(host.execute({...setup().context,signal:controller.signal},{action:'screenshot'})).rejects.toThrow();
    expect(selected.close).toHaveBeenCalledOnce();
    expect(host.active('r1')).toBe(false);
  });
  it('does not retry an uncertain side effect',async()=>{
    const {host,context,ref,driver}=setup();
    const action={action:'click' as const,ref:await ref()};
    driver.click.mockRejectedValueOnce(Error('private message'));
    await expect(host.execute(context,action)).rejects.toMatchObject({code:'DESKTOP_UNKNOWN'});
    expect(driver.click).toHaveBeenCalledOnce();
    expect(host.active('r1')).toBe(false);
  });
  it('does not open a worker for a manual single frame and requires preview confirmation',async()=>{
    const {host,platform,selected}=setup();
    platform.enabled.mockReturnValue(false);
    platform.ask.mockResolvedValue({allow:false});
    await expect(host.reference()).resolves.toBeUndefined();
    expect(selected.close).toHaveBeenCalledOnce();
    expect(platform.open).not.toHaveBeenCalled();
  });
});
