import {expect,it,vi} from 'vitest';
import {bindBrowser} from '../../src/main/cowork/browser-tool';

const url='https://example.org/work#chart';
const scope={conversationId:'c',projectId:null,requestId:'r'};
const signal=new AbortController().signal;
it('offers a one-time permission request only for an exact link supplied in this message',async()=>{
 const host={grant:()=>null,release:vi.fn(),execute:vi.fn(),readLink:vi.fn(async()=>({text:'Visible fixture'}))};
 expect(bindBrowser(host,scope,'No link here')).toBeUndefined();
 const turn=bindBrowser(host,scope,'Read '+url+' please');
 expect(turn?.tool.name).toBe('workday_read_link');
 await expect(turn!.execute('foreign',{url:'https://example.org/other'},signal)).rejects.toThrow();
 expect(host.readLink).not.toHaveBeenCalled();
 await expect(turn!.execute('one',{url},signal)).resolves.toContain('Visible fixture');
 expect(host.readLink).toHaveBeenCalledTimes(1);
 await expect(turn!.execute('duplicate',{url},signal)).rejects.toThrow();
 expect(host.execute).not.toHaveBeenCalled();
});
it('keeps refusal for this turn without requesting again or granting browser control',async()=>{
 const host={grant:()=>null,release:vi.fn(),execute:vi.fn(),readLink:vi.fn(async()=>{throw Error('已拒绝');})};
 const turn=bindBrowser(host,scope,url);
 expect(turn).toBeDefined();
 await expect(turn!.execute('one',{url},signal)).rejects.toThrow('已拒绝');
 await expect(turn!.execute('two',{url},signal)).rejects.toThrow();
 expect(host.readLink).toHaveBeenCalledTimes(1);
 expect(host.execute).not.toHaveBeenCalled();
});

it('preserves entire non-ASCII paths and balanced parentheses when binding a link',()=>{
 const host={grant:()=>null,release:vi.fn(),execute:vi.fn(),readLink:vi.fn()};
 const raw='https://example.org/文档/(v1)?部分=二';
 const turn=bindBrowser(host,scope,'核对 [这份文档]('+raw+')');
 expect(turn?.tool.parameters.properties).toMatchObject({url:{enum:[new URL(raw).href]}});
});
