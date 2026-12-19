import {createHash} from 'node:crypto';
import {gunzipSync} from 'node:zlib';
import {PACKAGE_LIMITS, validateTree, type PackageTree} from '../plugin/components';
import {AppError, requireThat} from '../validation';

const BLOCK = 512;
const ROOT = 'skills-main/';
const utf8 = new TextDecoder('utf-8', {fatal:true, ignoreBOM:true});

function check(condition:unknown): asserts condition {
  requireThat(condition, '无效的 Skill 归档');
}

function field(bytes:Buffer) {
  const end = bytes.indexOf(0);
  if (end < 0) return utf8.decode(bytes);
  check(!bytes.subarray(end).some(Boolean));
  return utf8.decode(bytes.subarray(0, end));
}

function octal(bytes:Buffer) {
  const value = bytes.toString('latin1');
  check(/^[0-7]+[\0 ]*$/.test(value));
  return Number.parseInt(value, 8);
}

function headerFields(header:Buffer) {
  check(header.toString('latin1', 257, 263) === 'ustar\0' && header.toString('latin1', 263, 265) === '00');
  // USTAR treats the checksum field itself as eight spaces.
  const checksum = header.reduce((sum, b, i) => sum + (i >= 148 && i < 156 ? 32 : b), 0);
  check(checksum === octal(header.subarray(148, 156)));
  const name = field(header.subarray(0, 100));
  const prefix = field(header.subarray(345, 500));
  return {
    path: prefix ? prefix + '/' + name : name,
    kind: header.toString('latin1', 156, 157),
    size: octal(header.subarray(124, 136)),
    mode: octal(header.subarray(100, 108)),
  };
}

// Only accept GitHub's git-archive subset. USTAR prefixes cover the longer script paths.
// No extraction to disk, external commands, PAX path overrides, links or devices.
export function decodeSkillArchive(compressed:Buffer): {revision:string; tree:PackageTree} {
  requireThat(compressed.length <= 8 * 1024 * 1024, 'Skill 归档超过 8 MiB', 'LIMIT');
  let tar:Buffer;
  try { tar = gunzipSync(compressed, {maxOutputLength:16 * 1024 * 1024}); }
  catch { throw new AppError('INVALID', 'Skill 归档损坏或解压后超过 16 MiB'); }
  check(tar.length % BLOCK === 0);
  const tree:PackageTree = Object.create(null);
  const seen = new Set<string>(), directories = new Set<string>();
  let offset = 0, revision = '';
  while (offset < tar.length) {
    const header = tar.subarray(offset, offset + BLOCK);
    if (!header.some(Boolean)) break;
    const {path, kind, size, mode} = headerFields(header);
    const start = offset + BLOCK;
    offset = start + Math.ceil(size / BLOCK) * BLOCK;
    check(offset <= tar.length && !tar.subarray(start + size, offset).some(Boolean));
    const body = tar.subarray(start, start + size);

    if (!revision) {
      check(kind === 'g' && path === 'pax_global_header' && size === 52);
      const match = /^52 comment=([0-9a-f]{40})\n$/.exec(body.toString('latin1'));
      check(match);
      revision = match[1];
      continue;
    }
    const directory = kind === '5';
    check((directory || kind === '0') && mode <= 0o777 && path.startsWith(ROOT));
    if (directory) check(size === 0 && path.endsWith('/'));
    const ref = path.slice(ROOT.length, directory ? -1 : undefined);
    if (ref) {
      const parts = ref.split('/');
      check(parts.every(p => p && p !== '.' && p !== '..' && !/[\x00-\x1f\x7f\\:]/.test(p)));
      // git-archive emits each directory before its children with the same spelling.
      check(directories.has(parts.slice(0, -1).join('/')));
    } else check(directory && path === ROOT);
    const key = ref.normalize('NFC').toLowerCase();
    check(!seen.has(key) && seen.size < PACKAGE_LIMITS.files * 2);
    seen.add(key);
    if (directory) {
      directories.add(ref);
      continue;
    }
    check(!body.subarray(0, 64).toString('latin1').startsWith('version https://git-lfs.github.com/spec/v1'));
    tree[ref] = {
      encoding: 'base64', data: body.toString('base64'), mode: (mode & 0o111) ? 0o755 : 0o644,
      sha256: createHash('sha256').update(body).digest('hex'),
    };
  }
  check(Object.keys(tree).length > 0 && tar.length - offset >= 2 * BLOCK && !tar.subarray(offset).some(Boolean));
  validateTree(tree);
  return {revision, tree};
}
