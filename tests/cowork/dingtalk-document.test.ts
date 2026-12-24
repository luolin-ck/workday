import {mkdtemp, mkdir, rm, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {afterEach, beforeEach, expect, it, vi} from 'vitest';
import {canonicalDingTalkDocumentUrl, dingTalkDocumentUrls, readDingTalkDocument} from '../../src/main/cowork/dingtalk-document';

const url='https://alidocs.dingtalk.com/i/nodes/test123';
let temp:string;
let script:string;
beforeEach(async()=>{
  temp=await mkdtemp(path.join(os.tmpdir(),'workday-ding-'));
  vi.stubEnv('CODEX_HOME',temp);
  script=path.join(temp,'skills/dingtalk-doc-rw/scripts/dingtalk_doc.mjs');
  await mkdir(path.dirname(script),{recursive:true});
});
afterEach(async()=>{ vi.unstubAllEnvs(); await rm(temp,{recursive:true,force:true}); });

it('recognizes pasted links in Chinese prose and rejects lookalike hosts and credentials',()=>{
  expect(dingTalkDocumentUrls(`看下${url}?cid=123。再看[这篇](${url})`)).toEqual([url]);
  for(const input of [`${url.replace('.com','.com.example')}`,url.replace('https://','http://'),url.replace('https://','https://me@')]) expect(()=>canonicalDingTalkDocumentUrl(input)).toThrow();
});
it('runs only the installed read command, returns the title and pages the Markdown',async()=>{
  await writeFile(script,`if(JSON.stringify(process.argv.slice(2))!==JSON.stringify(['read','--url','${url}']))process.exit(5);console.log(JSON.stringify({success:true,title:'文档',markdown:'正文'.repeat(5000)}))`);
  const first=await readDingTalkDocument(`${url}?utm_source=im`);
  expect(first.title).toBe('文档'); expect(first.nextCursor).toBe(first.content.length);
  const second=await readDingTalkDocument(url,first.nextCursor!);
  expect(first.content+second.content).toBe('正文'.repeat(5000)); expect(second.nextCursor).toBeNull();
});
it('reports missing authorization without forwarding gateway diagnostics',async()=>{
  await writeFile(script,`console.error('No DingTalk MCP servers configured. key=private-test-value');process.exit(1)`);
  await expect(readDingTalkDocument(url)).rejects.toThrow('授权');
  await expect(readDingTalkDocument(url)).rejects.not.toThrow('private-test-value');
});

it('reads only blocks at the canonical URL and pages their structure without the gateway envelope',async()=>{
  await writeFile(script,`
    if(JSON.stringify(process.argv.slice(2))!==JSON.stringify(['read-blocks','--url','${url}']))process.exit(5);
    const blocks=[{blockType:'paragraph',paragraph:{text:'正文'.repeat(5000)}}];
    console.log(JSON.stringify({success:true,title:'文档',blocks,debug:'private-test-value'}));
  `);
  const first=await readDingTalkDocument(url+'?from=im',0,undefined,'blocks');
  expect(first).toMatchObject({url,title:'文档',nextCursor:8000});
  const second=await readDingTalkDocument(url,first.nextCursor!,undefined,'blocks');
  expect(second.nextCursor).toBeNull();
  expect(JSON.parse(first.content+second.content)).toEqual([{blockType:'paragraph',paragraph:{text:'正文'.repeat(5000)}}]);
});

it('accepts bare and data-wrapped block lists',async()=>{
  const blocks=[{blockType:'paragraph',paragraph:{text:'第一项'}}];
  for(const result of [blocks,{data:blocks},{data:{blocks}}]){
    await writeFile(script,`console.log(JSON.stringify(${JSON.stringify(result)}))`);
    const page=await readDingTalkDocument(url,0,undefined,'blocks');
    expect(JSON.parse(page.content)).toEqual(blocks);
  }
});

it('rejects unknown commands and does not disclose block errors or malformed responses',async()=>{
  await writeFile(script,`console.log(JSON.stringify({success:true,markdown:'unexpected'}))`);
  await expect(readDingTalkDocument(url,0,undefined,'delete-block' as never)).rejects.toThrow('读取格式');
  for(const result of [{success:false,blocks:[{text:'private-test-value'}]},{errorMessage:'private-test-value'}]){
    await writeFile(script,`console.log(JSON.stringify(${JSON.stringify(result)}))`);
    await expect(readDingTalkDocument(url,0,undefined,'blocks')).rejects.toThrow(/^钉钉未返回文档块$/);
  }
  await writeFile(script,`console.error('forbidden.accessDenied private-test-value');process.exit(1)`);
  await expect(readDingTalkDocument(url,0,undefined,'blocks')).rejects.toThrow(/^钉钉拒绝读取，请检查组织授权及文档查看权限$/);
});
