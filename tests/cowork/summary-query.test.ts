import {expect, it} from 'vitest';
import {requestsProjectSummary} from '../../src/main/knowledge/summary-query';

it.each([
  '请帮我查一下这个项目的总结。',
  ' 给我看看当前项目的资料！ ',
  '调出最新的项目总结',
  '我想看下我的资料里的项目总结',
  '查看「我的资料」中的项目总结',
  '可以把这次的项目总结给我看看吗？',
  '项目总结里写了什么？',
  '你对这个项目的理解是什么？',
  '我想看看你对这个项目的理解',
  '你目前对这个项目的理解是什么？',
  '请问，你是如何理解这个项目的？',
  '你是怎么理解当前项目的？',
  '你对这个项目有什么理解？',
  '你对目前的项目是如何理解的？',
  '说说你对这个项目的理解',
  '你怎么看这个项目？',
  'Agent 对当前项目了解多少？',
  '你理解的这个项目是做什么的？',
  '复述一下我们项目的目标',
  '你能复述一下这个项目的目标吗？',
  '说说你理解的项目目标。',
  '这个项目的目标是什么？',
  '你认为这个项目的核心目标是什么？',
  'Please show me the latest project summary.',
  'Could you read the project materials?',
  'What is your understanding of this project?',
  'What’s your understanding of the project?',
  'How do you understand the current project?',
  'What do you know about this project?',
  'Restate the project goals.',
])('recognizes a direct project review request: %s', text => {
  expect(requestsProjectSummary(text)).toBe(true);
});

it.each([
  '', '项目总结', '这个项目用的什么框架？', '这个项目进度如何？', '看看项目文件',
  '项目资料放在哪？', '如何查看项目总结？', '查一下项目总结按钮为什么没了',
  '不要查看项目总结', '请别看项目资料', '你怎么看这个项目？不用看项目总结。',
  '帮我总结一下这个项目', '生成一份新的项目总结', '改写项目总结', '把项目总结存到我的资料',
  '看一下项目总结再改代码', '请实现“查看项目总结”功能', '查看项目总结.ts',
  '他说：查看项目总结', '“你对这个项目的理解是什么？”', '> 查看项目总结',
  '比如说，复述一下项目目标', '示例：\n查看项目总结', '`查看项目总结`',
  '查看其他项目的资料', '查一下所有项目总结', '看看知识树',
  'Do not read the project summary.', 'She said "show me the project summary".',
  'Show me the project summary component.', 'Write a project summary for me.',
  'How can I view the project summary?', 'Please read the project summary and update the code.',
])('does not grant access on a mention, quotation or other task: %s', text => {
  expect(requestsProjectSummary(text)).toBe(false);
});
