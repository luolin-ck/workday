import { ActionIcon, Button, UnstyledButton } from '@mantine/core';
import type { FileDraft } from '../../shared/types';
import { Icon } from '../shared/icons';
import { Hint, useAction, useApp } from '../shared/ui';
import { FileLabel } from './MessageArtifacts';

const statusLabels = {
  pending:'待确认', applying:'应用待核对', applied:'已应用', discarded:'已放弃', unavailable:'不可应用',
};

export function FileDraftPreview({draft, readOnly}: {draft: FileDraft; readOnly: boolean}) {
  const {call, report, openBrowser} = useApp();
  const {busy, run} = useAction();
  const {file, status, id, version} = draft;
  const split = file.path.lastIndexOf('/');
  const name = file.path.slice(split + 1);
  const directory = split < 0 ? '' : file.path.slice(0, split);
  const origin = file.before === null ? ['新建文件', directory].filter(Boolean).join(' · ') : directory || '项目根目录';
  const editable = !readOnly && (status === 'pending' || status === 'applying');
  const preview = readOnly ? undefined : openBrowser;
  const params = {id, expectedVersion:version};
  const label = <FileLabel icon="file-diff" label={name} interactive={false}
    detail={editable ? statusLabels[status] + ' · ' + origin : origin}/>;
  return <section className="file-draft" aria-label="文件修改提案">
    <div className="file-draft-row">
      <Hint label={preview ? '查看修改前后内容 · ' + file.path : file.path}>
        {preview ? <UnstyledButton type="button" className="message-file-card file-draft-target"
          aria-label={'查看修改前后内容 ' + file.path}
          onClick={() => preview({kind:'fileDraft', draftId:id, version})}>{label}</UnstyledButton>
          : <div className="message-file-card file-draft-target" tabIndex={0}>{label}</div>}
      </Hint>
      {editable ? <div className="file-draft-actions">
        <Button type="button" variant="subtle" disabled={busy}
          onClick={() => void run(() => call('drafts.discard', params))}>放弃</Button>
        <Button type="button" className="primary" disabled={busy} onClick={() => void run(async () => {
          await call('drafts.apply', params);
          report('文件修改已应用到项目文件夹。');
        })}>{status === 'applying' ? '核对并重试' : '应用到文件夹'}</Button>
      </div> : <span className="file-draft-status">
        {status === 'applied' && <Icon name="check" size="sm"/>}
        {statusLabels[status]}
      </span>}
      {status === 'applied' && preview && <Hint label="预览文件">
        <ActionIcon type="button" aria-label="预览文件" size="var(--size-messageAction)"
          onClick={() => preview({kind:'link', url:file.path})}><Icon name="eye" size="md"/></ActionIcon>
      </Hint>}
    </div>
    {!preview && <div className="file-draft-preview">
      <details open><summary>{file.before === null ? '原文件（新建）' : '原文'}</summary><pre>{file.before ?? '文件尚不存在'}</pre></details>
      <details open><summary>新文</summary><pre>{file.after}</pre></details>
    </div>}
    {draft.error && <p className="file-draft-error">{draft.error}</p>}
  </section>;
}
