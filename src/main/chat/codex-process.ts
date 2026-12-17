import {execFile,type ChildProcessWithoutNullStreams} from 'node:child_process';
import fs from 'node:fs/promises';
import {constants as fsConstants} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {promisify} from 'node:util';
import {AppError,requireThat} from '../validation';
const cancelled = () => new AppError('CANCELLED','已停止');
const protocolError = () => new AppError('REMOTE','Codex 对话进程返回了无效的响应');
const isObject = (arg:unknown):arg is Record<string,any> => !!arg && typeof arg==='object' && !Array.isArray(arg);

const bundledCodexPaths=['/Applications/Codex.app/Contents/Resources/codex','/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex'];
function standaloneCodexPaths(){
  return [
    ...(process.env.PATH??'').split(path.delimiter).filter(dir=>path.isAbsolute(dir)).map(dir=>path.join(dir,'codex')),
    path.join(os.homedir(),'.local','bin','codex'),path.join(os.homedir(),'.volta','bin','codex'),'/opt/homebrew/bin/codex','/usr/local/bin/codex',
  ];
}
export async function executablePath() {
  const configured=process.env.WORKDAY_CODEX_CLI;
  if(configured){
    requireThat(path.isAbsolute(configured),'WORKDAY_CODEX_CLI 必须是 Codex CLI 的绝对路径');
    return configured;
  }
  for(const candidate of [...standaloneCodexPaths(),...bundledCodexPaths]){
    try{await fs.access(candidate,fsConstants.X_OK);return candidate;}catch{/* Try the next standard install location. */}
  }
  throw new AppError('UNAVAILABLE','未找到 Codex CLI，请安装 Codex CLI，或设置 WORKDAY_CODEX_CLI 的绝对路径');
}

const probe=promisify(execFile);
export type CliVersion={core:string[];prerelease:string[]};
export async function cliVersion(file:string,timeout=1200):Promise<CliVersion|undefined>{
  try{
    const {stdout}=await probe(file,['--version'],{timeout,killSignal:'SIGKILL',maxBuffer:4096,
      env:{...process.env,PATH:[path.dirname(file),process.env.PATH,'/opt/homebrew/bin','/usr/local/bin','/usr/bin','/bin'].filter(Boolean).join(path.delimiter)}});
    const match=/^codex(?:-cli)?\s+v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(stdout.trim());
    if(!match)return;
    const prerelease=match[4]?.split('.')??[];
    if(prerelease.some(id=>/^0\d+$/.test(id)))return;
    return {core:match.slice(1,4),prerelease};
  }catch{return undefined;}
}
export function compareVersion(a:CliVersion,b:CliVersion){
  const left=[...a.core,...a.prerelease],right=[...b.core,...b.prerelease];
  for(let i=0;i<Math.min(left.length,right.length);i++){
    const x=left[i],y=right[i];if(x===y)continue;
    const xNum=/^\d+$/.test(x),yNum=/^\d+$/.test(y);
    if(xNum!==yNum)return xNum?-1:1;
    if(xNum&&x.length!==y.length)return x.length-y.length;
    return x<y?-1:1;
  }
  if(!a.prerelease.length&&b.prerelease.length)return 1;
  if(!b.prerelease.length&&a.prerelease.length)return -1;
  return left.length-right.length;
}
async function candidate(file:string){
  try{
    await fs.access(file,fsConstants.X_OK);
    const real=await fs.realpath(file),info=await fs.stat(real);
    if(info.isFile())return {file,real,mtime:info.mtimeMs,size:info.size};
  }catch{/* Not installed here. */}
}
export const managedCodexPath=(directory:string)=>path.join(directory,'codex-cli','codex');
function workdayDirectory():string|undefined{
  return process.versions.electron ? require('electron').app.getPath('userData') : process.env.WORKDAY_DATA_DIR;
}
type Choice={file:string;version?:CliVersion};
let cachedChoice:{key:string;expires:number;choice:Promise<Choice>}|undefined;
/** Local accounts use the newest discoverable CLI so an older catalog cannot hide entitled models. */
async function selectCodex(bundlePaths:readonly string[]=[
  ...bundledCodexPaths,'/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex',
],directory=workdayDirectory()):Promise<Choice>{
  if(process.env.WORKDAY_CODEX_CLI)return {file:await executablePath()};
  const paths=directory?[managedCodexPath(directory),...bundlePaths]:bundlePaths;
  const bundles=(await Promise.all(paths.map(candidate))).filter(c=>c!==undefined);
  const byReal=new Map(bundles.map(c=>[c.real,c]));
  const options=[...byReal.values()];
  for(const file of new Set(standaloneCodexPaths())){
    const item=await candidate(file);
    if(item&&!byReal.has(item.real)){options.unshift(item);break;}
  }
  if(!options.length)throw new AppError('UNAVAILABLE','未找到 Codex CLI，请在「设置 → 模型」的本地模型源中安装。');
  if(options.length===1)return {file:options[0].file};
  const key=JSON.stringify(options);
  if(cachedChoice?.key===key&&cachedChoice.expires>Date.now())return cachedChoice.choice;
  const choice=Promise.all(options.map(c=>cliVersion(c.file))).then(versions=>{
    let best=0;
    for(let i=1;i<versions.length;i++){
      const next=versions[i],current=versions[best];
      if(next&&(!current||compareVersion(next,current)>0))best=i;
    }
    return {file:options[best].file,version:versions[best]};
  });
  cachedChoice={key,expires:Date.now()+60000,choice};
  return choice;
}

export async function localCodexExecutablePath(bundlePaths?:readonly string[]){
  return (await selectCodex(bundlePaths)).file;
}

export async function detectLocalCodex(directory:string):Promise<Choice|undefined>{
  try{
    const selected=await selectCodex(undefined,directory);
    if(process.env.WORKDAY_CODEX_CLI&&!await candidate(selected.file))return;
    if(!('version' in selected))selected.version=await cliVersion(selected.file);
    return selected;
  }catch(error){
    if(error instanceof AppError&&error.code==='UNAVAILABLE')return;
    throw error;
  }
}

export type Frame = {id?:number|string; method?:string; params?:any; result?:any; error?:unknown};

export class CodexProcess {
  private seq=0;
  private lines:AsyncIterableIterator<string>;
  private closed:Promise<void>;
  private failure?:AppError;
  private killTimer?:NodeJS.Timeout;
  constructor(private child:ChildProcessWithoutNullStreams) {
    const rl=createInterface({input:child.stdout,crlfDelay:Infinity});
    this.lines=rl[Symbol.asyncIterator]();
    this.closed=new Promise(resolve=>child.once('close',()=>{rl.close();resolve();}));
    child.once('error',()=>this.fail(new AppError('UNAVAILABLE','无法启动 Codex CLI，请安装 Codex CLI，或将 WORKDAY_CODEX_CLI 指向其绝对路径')));
    child.stdin.on('error',()=>this.fail(new AppError('UNAVAILABLE','Codex 对话进程已断开，请重试')));
    // stderr may contain prompts or credentials. Drain it without recording it.
    child.stderr.resume();
    let bytes=0;
    child.stdout.on('data',(chunk:Buffer)=>{
      bytes+=chunk.length;
      if(bytes>128*1024*1024)this.fail(new AppError('LIMIT','Codex 对话事件量过大'));
    });
  }
  private fail(error:AppError) {this.failure??=error;this.child.kill('SIGKILL');}
  send(frame:Frame) {
    if(this.child.stdin.destroyed || this.child.stdin.writableEnded)return;
    this.child.stdin.write(JSON.stringify(frame)+'\n');
  }
  async read():Promise<Frame> {
    const {value,done}=await this.lines.next();
    if(this.failure)throw this.failure;
    if(done)throw new AppError('UNAVAILABLE','Codex 对话进程已退出，请检查 CLI 安装或重试');
    if(value.length>24*1024*1024)throw protocolError();
    let frame;try{frame=JSON.parse(value);}catch{throw protocolError();}
    if(!isObject(frame))throw protocolError();
    return frame;
  }
  async request(method:string,params:unknown,early?:Frame[]):Promise<any>{
    const id=++this.seq;
    this.send({id,method,params});
    const timer=setTimeout(()=>this.fail(new AppError('TIMEOUT','Codex 对话进程响应超时，请重试')),30000);
    try{
      for(;;){
        const frame=await this.read();
        if(!frame.method && frame.id===id){
          if(frame.error)throw new AppError('REMOTE',method==='thread/resume'?'Codex 无法恢复该会话，请新建对话或检查模型源':'Codex 无法执行 '+method+'，请检查 CLI 版本和模型源');
          return frame.result;
        }
        if(early && frame.method && (frame.method.startsWith('turn/') || frame.method.startsWith('item/') || frame.method.startsWith('rawResponse') || frame.method==='thread/compacted' || frame.method==='thread/tokenUsage/updated')){
          requireThat(early.length<256,'Codex 轮次启动事件过多','LIMIT');
          early.push(frame);
        }else if(frame.method && frame.id!=null)this.deny(frame.id);
      }
    }finally{clearTimeout(timer);}
  }
  deny(id:number|string) {this.send({id,error:{code:-32601,message:'This request is not available in WorkDay'}});}
  interrupt(threadId?:string,turnId?:string) {
    if(threadId && turnId)this.send({id:++this.seq,method:'turn/interrupt',params:{threadId,turnId}});
    this.killTimer??=setTimeout(()=>this.fail(cancelled()),2000);
  }
  async close() {
    if(!this.child.stdin.destroyed)this.child.stdin.end();
    this.killTimer??=setTimeout(()=>this.child.kill('SIGKILL'),2000);
    await this.closed;
    clearTimeout(this.killTimer);
  }
  terminate() {this.child.kill('SIGKILL');}
  timeout() {this.fail(new AppError('TIMEOUT','Codex 对话长时间未结束，请重试'));}
}
