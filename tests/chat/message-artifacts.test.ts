import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { WorkArtifact } from '../../src/shared/cowork';
import type { MediaArtifact, Message } from '../../src/shared/types';
import { MessageActions } from '../../src/renderer/chat/ChatMessageContent';
import { ReplyFlow } from '../../src/renderer/chat/TurnActivity';
import { WorkDayProvider } from '../../src/renderer/shared/component-theme';
import { RuntimeContext, type Runtime } from '../../src/renderer/shared/ui';

const source: MediaArtifact = {id:'source',jobId:'job',name:'source.png',relativePath:'image-jobs/job/source.png',mime:'image/png',width:256,height:256,bytes:100,frameCount:1,sha256:'b'.repeat(64)};
const gif: MediaArtifact = {...source,id:'gif',name:'animation.gif',relativePath:'image-jobs/job/animation.gif',mime:'image/gif',frameCount:24};
const message: Message = {id:'message',conversationId:'c',requestId:'r',role:'assistant',status:'complete',content:'动图已生成。',createdAt:'2026-12-07T09:00:00Z',imageJobId:'job',media:[source,gif]};
const document: WorkArtifact = {id:'report',workId:'work',name:'报告.html',revision:2,mime:'text/html',relativePath:'report.html',bytes:100,sha256:'a'.repeat(64),createdAt:message.createdAt,validation:{status:'valid',checks:[],errors:[]}};

it('names each revision when a reply has two files with the same name', () => {
  const first = {...document,id:'first',revision:1};
  const html = render(createElement(MessageActions,{message,model:'',artifacts:[first,document]}));
  for (const revision of [1,2]) expect(html).toContain('aria-label="预览 报告.html · v'+revision+'"');
});
function render(child: ReturnType<typeof createElement>) {
  const call=vi.fn(), openBrowser=vi.fn();
  const runtime={call,report:vi.fn(),openBrowser} as unknown as Runtime;
  const html=renderToStaticMarkup(createElement(WorkDayProvider,{appearance:'mono',children:createElement(RuntimeContext.Provider,{value:runtime},child)}));
  expect(call).not.toHaveBeenCalled();
  expect(openBrowser).not.toHaveBeenCalled();
  return html;
}

it('places visible media slots and the actual file name above the message toolbar', () => {
  const html=render(createElement(MessageActions,{message,model:'',artifacts:[document]}));
  const [outputs,toolbar]=html.split('class="message-actions"');
  expect(outputs).toContain('class="message-artifacts"');
  expect(outputs).toContain('aria-label="预览 帧表 source.png"');
  expect(outputs).toContain('aria-label="预览 动图 animation.gif"');
  expect(outputs).toContain('>报告.html<');
  expect(outputs).toContain('正在读取图片');
  expect(outputs.match(/class="[^"]*\bmessage-artifact\s/g)).toHaveLength(3);
  expect(toolbar).toContain('aria-label="复制消息"');
  expect(toolbar).not.toContain('message-artifact');
  expect(html).not.toMatch(/>预览<\/button>|>打开文件<\/button>/);
  expect(render(createElement(MessageActions,{message:{...message,media:[source]},model:''}))).toContain('aria-label="预览 图片 source.png"');
});

it('removes duplicate delivered Markdown images from ordered reply text while retaining inert external and unrelated references', () => {
  const text='已完成！\n\n![已交付](image-jobs/job/animation.gif)\n\n![另一个来源](https://example.org/animation.gif)\n\n![其他作业](image-jobs/other/animation.gif)';
  const html=render(createElement(ReplyFlow,{message:{...message,content:text,parts:[{type:'text',text}]}}));
  expect(html).toContain('已完成！');
  expect(html).not.toContain('已交付');
  expect(html).toContain('[图片：另一个来源]');
  expect(html).toContain('[图片：其他作业]');
  expect(html).not.toContain('<img');
});
