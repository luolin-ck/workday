import { expect, it } from 'vitest';
import { classifyReference } from '../../src/main/knowledge/reference-category';

it.each([
  ['产品周会纪要.md', '', '会议记录'],
  ['会议纪要', '本周讨论新版 API 接口文档。', '会议记录'],
  ['2026-04 Meeting_Notes.txt', '', '会议记录'],
  ['技术文档', '', '技术文档'],
  ['支付 ＡＰＩ 接口文档', '示例中使用发票报销数据。', '技术文档'],
  ['api-reference.md', '', '技术文档'],
  ['差旅发票报销', '', '财务资料'],
  ['本月报销单', '', '财务资料'],
  ['上周报销', '', '财务资料'],
  ['INVOICE-123.pdf', '', '财务资料'],
  ['附件', '## Meeting minutes\nDiscuss milestones.', '会议记录'],
  ['附件', '参会人员：开发组\n会议议程：第一版发布', '会议记录'],
  ['附件', '请求参数：page\n响应示例：[]', '技术文档'],
  ['附件', '纳税人识别号：示例\n价税合计：100.00', '财务资料'],
  ['Scan.txt', 'Travel expense report', '财务资料'],
  ['功能需求文档.md', '评审前请补齐技术方案。', '项目资料'],
  ['一期项目计划', '', '项目资料'],
  ['新项目方案', '', '项目资料'],
  ['软件需求规格说明书', '', '项目资料'],
  ['Project-Plan-v2.pdf', '', '项目资料'],
  ['附件', '项目目标：缩短流程。验收标准：步骤减半。', '项目资料'],
  ['研发周报', '发布新版本操作指南。', '工作报告'],
  ['销售月报.xlsx', '', '工作报告'],
  ['季度复盘报告', '', '工作报告'],
  ['附件', 'Monthly Report', '工作报告'],
  ['附件', '本周工作：梳理问题。下周计划：上线验证。', '工作报告'],
  ['客户端使用手册', '', '操作指南'],
  ['备份操作指南', '', '操作指南'],
  ['SOP-01.md', '', '操作指南'],
  ['设备操作规程', '', '操作指南'],
  ['附件', 'Standard Operating Procedure', '操作指南'],
  ['附件', '准备工作：关闭程序。操作步骤：重启设备。', '操作指南'],
])('classifies %s / %s as %s', (name, content, category) => {
  expect(classifyReference(name, content)).toBe(category);
});

it.each([
  ['', ''],
  ['随笔', '星期天去了博物馆。'],
  ['随机测试', '测试数据'],
  ['Rapid notes', 'Five minutes to spare.'],
  ['随笔', '下次开会记得带发票。'],
  ['附件', '请求参数 '.repeat(100)],
  ['会议纪要和技术文档', ''],
  ['附件', '周会纪要、发票报销'],
  ['(a+)+$', '[.*]'],
  ['项目', '请整理需求和计划'],
  ['报告', '本周完成工作'],
  ['操作', '使用前检查机器'],
  ['ESOP proposal', 'Weekly meeting'],
  ['提醒', '下周报名培训，下月报到。'],
  ['项目方案与操作指南', ''],
  ['附件', '项目计划和月报'],
])('leaves weak or conflicting evidence unclassified (%s)', (name, content) => {
  expect(classifyReference(name, content)).toBeNull();
});
