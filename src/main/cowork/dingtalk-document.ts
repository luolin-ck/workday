import {execFile} from 'node:child_process';
import {access} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {promisify} from 'node:util';

const runFile=promisify(execFile);
const pageSize=8000;

export function canonicalDingTalkDocumentUrl(value:string):string {
  const url=new URL(value);
  if(url.origin!=='https://alidocs.dingtalk.com'||url.username||url.password||!/^\/i\/nodes\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) {
    throw new Error('请提供钉钉文档的 HTTPS 节点链接');
  }
  return url.origin+url.pathname.replace(/\/$/,'');
}

export function dingTalkDocumentUrls(text:string):string[] {
  const urls=new Set<string>();
  for(const [token] of text.matchAll(/https?:\/\/[^\s\p{Script=Han}，。；、！？：【】（）《》<>"'`\]\[()]+/giu)) {
    try { urls.add(canonicalDingTalkDocumentUrl(token.replace(/[.,;:!?]+$/,''))); }
    catch { /* Other web links in chat do not select this tool. */ }
  }
  return [...urls];
}

export async function readDingTalkDocument(value:string,cursor=0,signal?:AbortSignal,mode:'markdown'|'blocks'='markdown') {
  const url=canonicalDingTalkDocumentUrl(value);
  if(!Number.isSafeInteger(cursor)||cursor<0) throw new Error('钉钉文档读取位置无效');
  if(mode!=='markdown'&&mode!=='blocks') throw new Error('钉钉文档读取格式无效');
  signal?.throwIfAborted();
  const codexHome=process.env.CODEX_HOME||path.join(os.homedir(),'.codex');
  const script=path.join(codexHome,'skills','dingtalk-doc-rw','scripts','dingtalk_doc.mjs');
  try { await access(script); }
  catch { throw new Error('请在 Codex 安装 dingtalk-doc-rw 技能，再读取钉钉文档'); }
  let stdout:string;
  try {
    const command=mode==='blocks'?'read-blocks':'read';
    ({stdout}=await runFile(process.execPath,[script,command,'--url',url],{
      signal,encoding:'utf8',timeout:45_000,maxBuffer:16*1024*1024,
      env:{...process.env,ELECTRON_RUN_AS_NODE:'1'},
    }));
  } catch(error) {
    signal?.throwIfAborted();
    // Gateway diagnostics may include credentials. Expose only fixed messages.
    const diagnostic=String((error as {stderr?:string}).stderr??'');
    if(/No DingTalk MCP servers configured/i.test(diagnostic)) throw new Error('请先在 Codex 的 dingtalk-doc-rw 技能中配置钉钉组织授权');
    if(/accessDenied|forbidden|permission|权限|无权/i.test(diagnostic)) throw new Error('钉钉拒绝读取，请检查组织授权及文档查看权限');
    throw new Error('钉钉文档读取失败，请检查网络、组织授权及文档权限后重试');
  }
  let result;
  try { result=JSON.parse(stdout); }
  catch { throw new Error('钉钉文档读取工具返回了无效响应'); }
  let text:string;
  if(mode==='blocks'){
    // Preserve the document structure, never the surrounding gateway response.
    const data=result?.data??result;
    const blocks=Array.isArray(data)?data:result?.blocks??data?.blocks;
    if(result?.success===false||data?.success===false||!Array.isArray(blocks)) throw new Error('钉钉未返回文档块');
    text=JSON.stringify(blocks);
  }else{
    if(result?.success===false||typeof result?.markdown!=='string') throw new Error('钉钉未返回文档正文');
    text=result.markdown;
  }
  const content=text.slice(cursor,cursor+pageSize);
  const end=cursor+content.length;
  return {url,title:typeof result.title==='string'?result.title:'',content,nextCursor:end<text.length?end:null};
}
