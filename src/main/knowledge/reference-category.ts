// Each signal counts once, regardless of how often a template repeats a field.
const categories = [
  {
    label: '会议记录',
    phrases: ['会议纪要', '会议记录', '周会纪要', '例会纪要', '会议总结', 'meeting minutes', 'minutes of meeting', 'meeting notes'],
    signals: ['参会人员', '参会人名单', '会议议程', '会议时间', '会议地点', 'attendees', 'agenda', 'action items'],
  },
  {
    label: '技术文档',
    phrases: ['技术文档', '技术方案', '接口文档', '接口说明', 'api文档', 'api 文档', 'api docs', 'api documentation', 'api reference', 'technical specification'],
    signals: ['请求参数', '响应示例', '响应参数', '返回值', '错误码', 'request parameters', 'response body', 'endpoint'],
  },
  {
    label: '财务资料',
    phrases: ['发票报销', '报销单', '增值税发票', '财务报表', 'expense report', 'expense reimbursement', 'tax invoice'],
    titles: ['发票', '报销', 'invoice', 'invoices', 'reimbursement'],
    signals: ['发票号码', '纳税人识别号', '价税合计', '报销金额', 'invoice number', 'amount due', 'subtotal'],
  },
  {
    label: '项目资料',
    phrases: ['需求文档', '项目计划', '项目方案', '需求规格', 'project plan', 'project proposal', 'requirements document', 'requirements specification'],
    signals: ['项目目标', '项目范围', '验收标准', '项目里程碑', 'project scope', 'project objectives', 'acceptance criteria'],
  },
  {
    label: '工作报告',
    // “本月报销” and “下周报名” don't describe reports.
    pattern: /[周月]报(?![销名到])/,
    phrases: ['复盘报告', 'weekly report', 'monthly report', 'retrospective report'],
    signals: ['本周工作', '下周计划', '本月工作', '下月计划', 'weekly accomplishments', 'next week plans'],
  },
  {
    label: '操作指南',
    phrases: ['使用手册', '操作指南', '操作规程', 'sop', 'user manual', 'user guide', 'standard operating procedure'],
    signals: ['准备工作', '操作步骤', '操作须知', 'prerequisites', 'setup instructions', 'step by step'],
  },
];

function matches(text: string, title: boolean) {
  const normalized = text.normalize('NFKC').toLowerCase();
  // Match whole English words, including in filenames with mixed separators.
  const words = ' ' + normalized.replace(/[^a-z]+/g, ' ') + ' ';
  const contains = (term: string) => /^[a-z ]+$/.test(term)
    ? words.includes(' ' + term + ' ') : normalized.includes(term);
  return categories.filter(rule => rule.pattern?.test(normalized) || rule.phrases.some(contains)
    || (title && rule.titles?.some(contains))
    || rule.signals.filter(contains).length >= 2);
}

export function classifyReference(name: string, content: string): string | null {
  // An explicit title outweighs references in the body. Ties stay unclassified.
  const titles = matches(name, true);
  const candidates = titles.length ? titles : matches(content, false);
  return candidates.length === 1 ? candidates[0].label : null;
}
