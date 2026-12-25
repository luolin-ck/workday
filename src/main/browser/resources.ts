import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { session } from 'electron';
import type { BrowserScope, BrowserTab, BrowserTarget } from '../../shared/browser';
import type { Conversation, Project, Message, FileDraft } from '../../shared/types';
import type { AppService } from '../service';
import { requireThat, AppError } from '../validation';
import { draftComparison, assetMime, preview } from './files';
import { identifyFile, type LocalFile } from '../local-file';
import { diskResponse, pageNumber, previewFile } from './disk-preview';
import { projectFile, rangeResponse } from './policy';
import { sentFile } from './attachments';

export const scheme = 'workday-preview';
export function checkScope(service: AppService, scope: BrowserScope) {
  const project = scope.projectId ? service.store.get<Project>('projects', scope.projectId) : null;
  requireThat(!scope.projectId || (project && !project.archived), '项目不可用');
  const conversation = service.store.get<Conversation>('conversations', scope.conversationId ?? scope.draftKey);
  requireThat(!scope.conversationId || conversation, '对话不存在');
  requireThat(
    !conversation || (!conversation.archived && conversation.projectId === scope.projectId),
    '对话归属已变化',
  );
  return project?.directory ?? null;
}
export async function localFile(file: string, assets = false) {
  return {
    name: path.basename(file),
    label: file,
    disk: await identifyFile(file),
    root: assets ? path.dirname(file) : undefined,
  };
}
export async function resource(service: AppService, scope: BrowserScope, target: BrowserTarget): Promise<LocalSource> {
  const directory = checkScope(service, scope);
  if (target.kind === 'link') {
    let file: string;
    try {
      file = await projectFile(directory, target.url);
    } catch {
      throw new AppError('PREVIEW', '无法直接读取此路径，请用右栏的打开文件按钮选择原文件');
    }
    return {
      ...(await localFile(file, true)),
      fragment: target.url.includes('#') ? '#' + target.url.split('#').slice(1).join('#') : '',
    };
  }
  requireThat(scope.conversationId, '请先打开所属对话');
  if (target.kind === 'taskDraft') {
    const diff=service.taskDraftComparison(target.draftId,target.version,scope.conversationId,scope.projectId);
    return {name:'待办草案.html',bytes:draftComparison('待办草案',diff.before,diff.after),draft:true};
  }
  if (target.kind === 'fileDraft') {
    const draft=service.store.get<FileDraft>('drafts',target.draftId);
    requireThat(draft?.kind==='file'&&draft.projectId===scope.projectId&&draft.conversationId===scope.conversationId,'文件草案不属于当前对话','PERMISSION');
    requireThat(draft.version===target.version,'草案已更新，请重新打开','CONFLICT');
    return {name:path.basename(draft.file.path)+' · 修改.html',bytes:draftComparison(draft.file.path,draft.file.before,draft.file.after),draft:true};
  }
  if (target.kind === 'artifact') {
    const work = await service.call('work.get', { id: target.workId });
    const artifact = work.artifacts.find((a) => a.id === target.artifactId);
    requireThat(
      work.conversationId === scope.conversationId && work.projectId === scope.projectId && artifact,
      '产物不属于当前对话',
    );
    const data = await service.call('work.artifact.read', { workId: work.id, artifactId: artifact.id });
    return {
      name: artifact.name, bytes: Buffer.from(data.text), fragment: target.fragment,
      output: { workId: work.id, artifactId: artifact.id },
    };
  }
  const message = service.store.get<Message>('messages', target.messageId);
  requireThat(message && message.conversationId === scope.conversationId, '消息不属于当前对话');
  if (target.kind === 'media') {
    const media = message.media?.[target.index];
    requireThat(media, '找不到这张图片');
    const data = await service.call('media.read', { messageId: message.id, artifactId: media.id });
    return { name: media.name, bytes: Buffer.from(data.dataUrl.split(',')[1], 'base64'), output: { messageId: message.id, artifactId: media.id } };
  }
  const request=service.store.get<NonNullable<Parameters<typeof sentFile>[2]>>('requests', message.requestId);
  // Validate message ownership and the original input hash before consulting the local source.
  const snapshot=await sentFile(service.directory, message, request, target.index);
  return (request && service.localAttachments?.preview(request,target.index)) ?? snapshot;
}
export type LocalSource = { name: string; label?: string; root?: string; fragment?: string; output?: BrowserTab['output']; draft?: boolean }
  & ({bytes: Buffer; disk?:never} | {disk:LocalFile; bytes?:never});
const resources = new Map<string, { path: string; name:string; data: Awaited<ReturnType<typeof previewFile>>; root?: string; closed:AbortController }>();
const configured = new WeakSet<Electron.Session>();
export function isolatedSession(partition: string, local = false) {
  const s = session.fromPartition(partition, { cache: false });
  if (!configured.has(s)) {
    configured.add(s);
    s.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    s.setPermissionCheckHandler(() => false);
    s.setDevicePermissionHandler(() => false);
    s.on('will-download', (event) => event.preventDefault());
    if (local) {
      // No remote requests from active HTML previews. Normal websites have a separate session.
      s.webRequest.onBeforeRequest((d, cb) =>
        cb({
          cancel:
            !d.url.startsWith(scheme + '://') && !/^(?:chrome-extension|chrome|data|blob|about):/.test(d.url),
        }),
      );
      s.protocol.handle(scheme, async (request) => {
        try {
          const u = new URL(request.url),
            entry = resources.get(u.hostname);
          if (!entry || !['HEAD', 'GET'].includes(request.method)) return new Response(null, { status: 404 });
          let data = entry.data;
          if (u.pathname !== entry.path) {
            const mime = assetMime[path.extname(u.pathname).toLowerCase()];
            if (!entry.root || !mime || mime === 'application/pdf') return new Response(null, { status: 404 });
            const file = await projectFile(entry.root, u.pathname.slice(1));
            data = { mime, disk: await identifyFile(file) };
          }
          const res = 'disk' in data
            ? await diskResponse(data,entry.name,request,entry.closed.signal)
            : rangeResponse(data.bytes, data.mime, request.headers.get('range'));
          if (data.mime !== 'application/pdf')
            res.headers.set(
              'Content-Security-Policy',
              "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
            );
          return request.method === 'HEAD'
            ? new Response(null, { status: res.status, headers: res.headers })
            : res;
        } catch {
          return new Response(null, { status: 404 });
        }
      });
    }
  }
  return s;
}
export async function registerFile(source: LocalSource) {
  const host = randomUUID(),
    pathname = '/' + encodeURIComponent(source.name),
    data = source.disk ? await previewFile(source.name,source.disk) : await preview(source.name, source.bytes);
  const url = scheme + '://' + host + pathname;
  const closed = new AbortController();
  resources.set(host, { path: pathname, name:source.name, data, root: source.root, closed });
  return {
    url: url + (source.fragment ?? ''),
    allows(destination:string) {
      const base=destination.split('#')[0];
      return base===url || ('pages' in data && !!data.pages && base.startsWith(url+'?') &&
        !!pageNumber(base.slice(url.length),data.pages));
    },
    title: source.name,
    internal: !!source.output || !!source.draft,
    output: source.output,
    label: source.label ?? source.name,
    dispose: () => { resources.delete(host); closed.abort(); },
  };
}
