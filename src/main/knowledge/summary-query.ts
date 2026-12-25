// Match the whole request. A document title inside an example, a quotation,
// a negative instruction or a different task does not grant access.
const whole = (pattern: string) => new RegExp('^' + pattern + '$', 'u');
const project = '(?:这个|本|该|当前的?|目前的?|我们的?)?项目';
const edition = '(?:最新|上次|这次|已有|之前)的?';
const document = `(?:我的资料[里中]的?)?(?:${edition})?${project}的?(?:${edition})?(?:总结|资料)`;
const read = '(?:查看|查阅|查询|查查|查|看看|看|调出|打开|读读|读取|读|展示|列出)(?:一下|下)?';
const agent = '(?:你|agent)(?:目前|现在)?';
const describe = '(?:说说|讲讲|谈谈|说一下|讲一下)';
const goal = `${project}的?(?:主要|核心)?目标`;
const chinese = [
  whole(`${read}${document}`),
  whole(`把${document}(?:给我)?${read}`),
  whole(`${document}[里中]?(?:写了什么|说了什么|有哪些内容|的内容是什么)`),
  whole(`${agent}(?:是)?(?:如何|怎么)(?:理解|看待|看)${project}的?`),
  whole(`${agent}对${project}(?:了解多少|怎么看|有什么理解|是?(?:如何|怎么)理解的)`),
  whole(`(?:${describe}|${read}|了解|知道)?${agent}对${project}的理解(?:是什么|是怎样的)?`),
  whole(`${agent}理解的${project}(?:是什么|是做什么的|是干什么的)`),
  whole(`(?:(?:复述|重述|回顾)(?:一下|下|一遍)?|${describe})(?:${agent}理解的)?${goal}`),
  whole(`(?:${agent}(?:理解的|认为))?${goal}是什么`),
];

const english = [
  /^(?:show me|read|view|open|look up) (?:the |this |our )?(?:latest |current )?project (?:summary|summaries|materials)$/,
  /^(?:what(?: is|['’]s) your understanding of|how do you understand|what do you know about) (?:this|our|the|the current) project$/,
  /^(?:restate|repeat|recap) (?:the|this|our) project(?:'s)? (?:goals?|objectives?)$/,
];

export function requestsProjectSummary(text: string): boolean {
  const line = text.normalize('NFKC').trim().toLowerCase().replace(/[.!?。]+$/u, '').trim();
  if (/[\r\n]/u.test(line)) return false;
  if (/\p{Script=Han}/u.test(line)) {
    const request = line.replace(/\s+/gu, '').replace(/「我的资料」/gu, '我的资料')
      .replace(/^(?:请问,?|麻烦|请|你可以|你能|可以|能否|能不能)?(?:给我|帮我|让我|我想)?/u, '')
      .replace(/(?:可以吗|吗|(?<!什)么|呢|吧)$/u, '');
    return chinese.some(pattern => pattern.test(request));
  }
  const request = line.replace(/\s+/gu, ' ').replace(/^(?:(?:can|could|would) you )?(?:please )?/u, '');
  return english.some(pattern => pattern.test(request));
}
