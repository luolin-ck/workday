import { ActionIcon, Button, Checkbox, SegmentedControl } from '@mantine/core';
import { useRef, useState } from 'react';
import { Icon } from '../shared/icons';
import { Modal, useApp } from '../shared/ui';
import { examples, guideActions, guidePreference, guideStep, type GuideTrack } from './usage-guide';
import './usage-guide.css';

export function UsageGuide({ onClose, onStart }: { onClose: () => void; onStart: (track: GuideTrack) => void }) {
  const { state } = useApp();
  const [track, setTrack] = useState<GuideTrack>('chat');
  const [auto, setAuto] = useState(() => {
    try { return localStorage.getItem(guidePreference) !== 'off'; }
    catch { return null; }
  });
  const start = useRef(false);
  const chat = track === 'chat';
  const next = guideStep(state, track);
  const steps = [
    { id: 'source', title: '连接 OpenAI 官方 API',
      text: '在「设置 → 模型」点 ＋，选「OpenAI 官方 API」。点「创建 API Key」，在官网生成密钥，粘贴回 API Key 栏并保存。' },
    { id: 'model', title: chat ? '添加对话模型' : '添加生图模型',
      text: chat ? '在刚保存的模型源中点「添加对话模型」，选择账号可用的文本模型。找不到时再点「获取模型」。'
        : '点「添加生图模型」，选择账号可用的 gpt-image 系列模型。列表里没有时，先点「获取模型」。' },
    { id: 'default', title: chat ? '发起第一段对话' : '生成第一张图',
      text: chat ? '在「设置 → 模型 → 默认模型」选择新聊天使用的模型。回到首页输入问题，按回车发送。'
        : '在「设置 → 模型 → 默认模型」选择生图模型。回到首页输入「生成一张…」，按回车发送。' },
  ];
  return <Modal title={`使用指南 · WorkDay ${state.appVersion}`} wide closeLabel="关闭" submit={guideActions[next]}
    onSubmit={async () => { start.current = true; }}
    onClose={() => { onClose(); if (start.current) onStart(track); }}>
    <div className="usage-guide">
      <SegmentedControl fullWidth aria-label="选择体验" value={track} onChange={v => setTrack(v === 'image' ? 'image' : 'chat')}
        data={[{value:'chat', label:<span><Icon name="messages-square" size="sm" />开始对话</span>},
          {value:'image', label:<span><Icon name="image" size="sm" />生成图片</span>}]} />
      <ol>
        {steps.map(({id,title,text}, index) => <li key={id} aria-current={id === next ? 'step' : undefined}>
          <span aria-hidden="true">{index + 1}</span>
          <div><h3>{title}</h3><p>{text}</p></div>
        </li>)}
      </ol>
      <p className="guide-example"><Icon name="sparkles" size="md" />{examples[track]}</p>
      <p className="muted">官方 API 按用量计费，密钥只填在模型源里。{chat ? '也可选「本地 Codex CLI」沿用本机登录。' : '「本地 Codex CLI」仅支持添加对话模型。'}</p>
      <Checkbox size="xs" disabled={auto === null} checked={auto === true}
        label={auto === null ? '无法保存自动提示偏好，可从设置重看' : '更新后自动显示新版使用指南'}
        onChange={event => {
          const enabled = event.currentTarget.checked;
          try { localStorage.setItem(guidePreference, enabled ? 'on' : 'off'); setAuto(enabled); }
          catch { setAuto(null); }
        }} />
    </div>
  </Modal>;
}

export function GuideHint({ track, tab, onNext, onClose }: {
  track: GuideTrack; tab: string; onNext: () => void; onClose: () => void;
}) {
  const { state } = useApp();
  const next = guideStep(state, track);
  const chat = track === 'chat';
  const text = {
    source: '添加「OpenAI 官方 API」模型源，填入 API Key 并保存。',
    model: chat ? '在模型源的「添加对话模型」中选择文本模型。' : '点「添加生图模型」，选择 gpt-image 系列模型。列表里没有时先点「获取模型」。',
    default: chat ? '在「模型 → 默认模型」选择新聊天使用的模型。' : '在「模型 → 默认模型」选择生图模型。',
    try: '已选好默认模型。示例只会填入空白输入框，由你发送。',
  }[next];
  const here = (next === 'model' && tab === 'models') || (next === 'default' && tab === 'defaults');
  return <aside className="guide-hint" aria-label="使用指南下一步">
    <Icon name={chat ? 'messages-square' : 'image'} size="md" />
    <span role="status">{text}</span>
    {!here && <Button type="button" size="compact-sm" variant="subtle" onClick={onNext}>{guideActions[next]}</Button>}
    <ActionIcon aria-label="结束引导" type="button" variant="subtle" onClick={onClose}><Icon name="x" size="sm" /></ActionIcon>
  </aside>;
}
