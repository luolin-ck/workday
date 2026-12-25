import {createHash} from 'node:crypto';
import {createReadStream, createWriteStream} from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import {pipeline} from 'node:stream/promises';
import {createGunzip} from 'node:zlib';
import {z} from 'zod';

const maxPlan = 8 * 1024 * 1024;
const maxBytes = 1024 * 1024 * 1024;
const mode = z.number().int().min(0).max(0o777);
const relative = z.string().min(1).max(1024).refine(name =>
  !/[\\\x00-\x1f]/.test(name) && name.split('/').every(part=>part && part!=='.' && part!=='..' && !part.toLowerCase().endsWith('.asar')));
const name = relative.refine(value=>value==='Contents' || value.startsWith('Contents/'));
const directory = z.object({path:name,kind:z.literal('dir'),mode}).strict();
const link = z.object({path:name,kind:z.literal('link'),target:relative}).strict();
const file = z.object({path:name,kind:z.literal('file'),mode,size:z.number().int().min(0).max(maxBytes)});
const plan = z.array(z.discriminatedUnion('kind',[directory,link,file.extend({copy:z.boolean()}).strict()])).max(50000);
type Entry = z.infer<typeof directory> | z.infer<typeof link> | (z.infer<typeof file> & {sha256:string});

export async function fileHash(filename:string, signal?:AbortSignal) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(filename,{signal})) hash.update(bytes);
  return hash.digest('hex');
}

// Both the release builder and the updater hash the actual bundle, including
// directory permissions, link targets and files which are not covered by signing.
export async function bundleTree(root:string, signal?:AbortSignal) {
  const entries:Entry[]=[];
  async function visit(parent:string) {
    for(const child of (await fs.readdir(path.join(root,parent))).sort()) {
      signal?.throwIfAborted();
      const relative = path.join(parent,child);
      const full = path.join(root,relative);
      const stat = await fs.lstat(full);
      const mode = stat.mode & 0o777;
      if (stat.isSymbolicLink()) {
        entries.push({path:relative,kind:'link',target:await fs.readlink(full)});
      } else if (stat.isDirectory()) {
        entries.push({path:relative,kind:'dir',mode});
        await visit(relative);
      } else if (stat.isFile()) {
        entries.push({path:relative,kind:'file',mode,size:stat.size,sha256:await fileHash(full,signal)});
      } else throw Error('更新包包含特殊文件');
    }
  }
  await visit('');
  return entries;
}

export function treeDigest(tree:Entry[]) {
  return createHash('sha256').update(JSON.stringify(tree)).digest('hex');
}

async function readPlan(raw:string) {
  const handle = await fs.open(raw,'r');
  try {
    const size = (await handle.stat()).size;
    const length = Buffer.alloc(4);
    if ((await handle.read(length)).bytesRead!==4) throw Error('增量包不完整');
    const bytes = length.readUInt32BE();
    if (bytes>maxPlan || 4+bytes>size) throw Error('增量清单大小异常');
    const header = Buffer.alloc(bytes);
    if ((await handle.read(header)).bytesRead!==bytes) throw Error('增量清单不完整');
    const entries = plan.parse(JSON.parse(header.toString('utf8')));
    // Every parent must be a declared directory. Links are never used as parents.
    const dirs = new Set(['.']);
    const seen = new Set<string>();
    let total=0, expected=4+bytes;
    for (const entry of entries) {
      if (seen.has(entry.path) || !dirs.has(path.dirname(entry.path))) throw Error('增量包目录无效');
      seen.add(entry.path);
      if (entry.kind==='dir') dirs.add(entry.path);
      if (entry.kind==='file') {
        total+=entry.size;
        if (!entry.copy) expected+=entry.size;
      }
    }
    if (total>maxBytes || expected!==size) throw Error('增量包内容大小异常');
    return {entries,offset:4+bytes};
  } finally {await handle.close();}
}

// Rebuild from the target inventory, never by modifying the running app.
// Obsolete files disappear automatically. A skipped release can reuse the same
// delta only if every byte in the rebuilt bundle matches the full release.
export async function applyDelta(live:string, archive:string, work:string, expectedTree:string, signal?:AbortSignal) {
  const raw = path.join(work,'delta.raw');
  const staged = path.join(work,'WorkDay.app');
  let expanded = 0;
  await pipeline(createReadStream(archive), createGunzip(), async function* (source) {
    for await (const chunk of source) {
      expanded+=chunk.length;
      if (expanded>maxBytes+maxPlan+4) throw Error('增量包展开后过大');
      yield chunk;
    }
  }, createWriteStream(raw,{flags:'wx',mode:0o600}),{signal});
  const {entries,offset}=await readPlan(raw);
  let position=offset;
  await fs.mkdir(staged);
  await fs.chmod(staged,0o755);
  for (const entry of entries) {
    signal?.throwIfAborted();
    const target=path.join(staged,entry.path);
    if (entry.kind==='dir') {
      await fs.mkdir(target,{mode:0o700});
    } else if (entry.kind==='file') {
      if (entry.copy) {
        const original=path.join(live,entry.path);
        const info=await fs.lstat(original);
        if (!info.isFile() || info.size!==entry.size || await fs.realpath(original)!==original)
          throw Error('本地应用与增量包不匹配');
        await fs.copyFile(original,target,fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE);
      } else if (entry.size===0) {
        await fs.writeFile(target,'',{flag:'wx'});
      } else {
        await pipeline(createReadStream(raw,{start:position,end:position+entry.size-1}),
          createWriteStream(target,{flags:'wx',mode:0o600}),{signal});
        position+=entry.size;
      }
      await fs.chmod(target,entry.mode);
    }
  }
  for (const entry of entries) {
    if (entry.kind==='link') await fs.symlink(entry.target,path.join(staged,entry.path));
  }
  for (const entry of entries.reverse()) {
    if (entry.kind==='dir') await fs.chmod(path.join(staged,entry.path),entry.mode);
  }
  await fs.unlink(raw);
  if (treeDigest(await bundleTree(staged,signal))!==expectedTree) throw Error('重建结果与完整安装包不一致');
  return staged;
}
