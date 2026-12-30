import {describe, expect, it, vi} from 'vitest';
import type {MeetingRecord, MeetingTurn} from '../../src/shared/meeting-records';
import {generateMinutes, localMinutes} from '../../src/main/meetings/minutes';

const speech = (id: string, text: string, overrides: Partial<MeetingTurn> = {}): MeetingTurn => ({
  id, startMs: 101, endMs: 202, speaker: 'speaker-private', text, kind: 'speech', ...overrides
});
const meeting = (...turns: MeetingTurn[]): MeetingRecord => ({
  id: 'private', meetingId: 'calendar-private', title: '私密日程', startedAt: '2026-01-20', endedAt: '2026-01-21',
  turns, names: {'speaker-private': '真实姓名'}, durationMs: 304, version: 42, minutesStale: true,
  minutes: [{kind: '要点', turnIds: ['old'], text: '旧纪要'}]
});
const transcript = meeting(
  speech('early', '建议周五全量发布。', {original: '原始错字'}),
  speech('note', '私人手记', {kind: 'note'}),
  speech('gap', '暂停期间', {kind: 'gap'}),
  speech('later', '大家听我说，取消周五全量，改到下周一先开 10%。'),
  speech('pending', '全量时间和跟进人下次再定。', {speaker: 'other'})
);

describe('会议纪要', () => {
  const review = meeting(
    speech('why','嗯，我们现在，那个，光看最后结果，看不出来哪一步错了。'),
    speech('how','先收集运行记录，再对比每一步，最后定位失败原因。'),
    speech('when','决定先在测试环境试用。'),
    speech('task','林晓负责周五提交报告。'),
    speech('unknown','正式推广的时间还没定。')
  );
  const document = {
    summary: {text:'为找出任务失败的具体环节，团队打算逐步检查运行记录，先在测试环境试用。',ids:[1,2,3]},
    topics: [{heading:'怎样找到出错的步骤',text:'单看最终结果很难定位问题。把运行记录按步骤对比，才能看出哪一步出了错。',ids:[1,2]}],
    decisions:[{text:'先在测试环境试用',ids:[3]}],
    actions:[{text:'林晓负责周五提交报告',ids:[4]}],
    openQuestions:[{text:'正式推广时间还需商量。',ids:[5]}],
    diagram:{title:'如何定位问题',steps:[
      {text:'收集运行记录',ids:[2]}, {text:'对比每一步',ids:[2]}, {text:'定位失败原因',ids:[2]}
    ]}
  };
  it('用转写全文写给未参会者，保留跨句归纳、流程图和逐段可回查的来源',async()=>{
    const write=vi.fn(async()=>JSON.stringify(document));
    const result=await generateMinutes(review,write);
    expect(write).toHaveBeenCalledOnce();
    expect(write).toHaveBeenCalledWith(expect.stringMatching(/未参会|没参会/),expect.any(String));
    expect(result).toEqual([
      {kind:'概览',text:document.summary.text,turnIds:['why','how','when']},
      {kind:'议题',heading:document.topics[0].heading,text:document.topics[0].text,turnIds:['why','how']},
      {kind:'逻辑图',text:'如何定位问题',steps:['收集运行记录','对比每一步','定位失败原因'],turnIds:['how']},
      {kind:'决定',text:'先在测试环境试用',turnIds:['when']},
      {kind:'行动项',text:'林晓负责周五提交报告',turnIds:['task']},
      {kind:'待确认',text:'正式推广时间还需商量。',turnIds:['unknown']}
    ]);
    expect(review.minutes[0].text).toBe('旧纪要');
  });

  it('没有可靠关系、图引用越界、重复、包含标记或编造新数值时跳过配图，保留正文',async()=>{
    const step=(text:string,id=2)=>({text,ids:[id]});
    for(const steps of [[step('核对',91),step('提交')],[step('检查'),step('检查')],[step('运行记录')],
      [step('<svg onload="test">'),step('提交')],[step('检查 500 次'),step('提交')],
      [step('测试环境',3),step('推广时间',5)], [step('收集运行记录'),step('自动扣款')]]){
      const result=await generateMinutes(review,async()=>JSON.stringify({...document,diagram:{title:'流程',steps}}));
      expect(result.some(m=>m.kind==='逻辑图')).toBe(false);
      expect(result[0].text).toBe(document.summary.text);
    }
  });

  it('不把提议或否定写成确定结论，原句里有条件时允许如实说明',async()=>{
    const record=meeting(speech('a','建议周五上线。'),speech('b','并没有决定周五上线。'));
    for(const ids of [[1],[2],[1,2]]){
      await expect(generateMinutes(record,async()=>JSON.stringify({
        summary:{text:'团队已决定周五上线。',ids},topics:[]
      }))).rejects.toThrow(/核实/);
    }
    const draft={summary:{text:'虽然有人建议周五上线，但还没有决定。',ids:[1,2]},topics:[]};
    expect((await generateMinutes(record,async()=>JSON.stringify(draft)))[0].text).toBe(draft.summary.text);
  });

  it('能写清未达成一致，不能用否定句反过来证明已经确认',async()=>{
    const record=meeting(speech('a','上线时间还未达成一致。'),speech('b','排期没有最终确认。'));
    const draft=(text:string)=>generateMinutes(record,async()=>JSON.stringify({summary:{text,ids:[1,2]},topics:[]}));
    await expect(draft('上线时间尚未达成一致，排期还没有最终确认。')).resolves.toMatchObject([{kind:'概览'}]);
    await expect(draft('上线时间已达成一致。')).rejects.toThrow(/核实/);
    await expect(draft('上线时间已确认。')).rejects.toThrow(/核实/);
    await expect(draft('排期没有最终确认，但上线时间已经敲定。')).rejects.toThrow(/核实/);
  });

  it('允许概览调整数字和单位间的空格，不能擅自加倍或改变比例',async()=>{
    const record=meeting(speech('a','本期只开放 10 %。'));
    const draft={summary:{text:'本期开放比例为 10%。',ids:[1]},topics:[]};
    expect((await generateMinutes(record,async()=>JSON.stringify(draft)))[0].text).toBe(draft.summary.text);
  });

  it('只允许可追溯的正文，拒绝编造的比例、日期、无效来源和旧式逐条摘抄',async()=>{
    for(const summary of [{text:'已完成 90%。',ids:[1]},{text:'下周五交付。',ids:[4]},
        {text:'找问题。',ids:[0]},{text:'找问题。',ids:[1,50]},{text:'',ids:[1]}]){
      await expect(generateMinutes(review,async()=>JSON.stringify({...document,summary}))).rejects.toThrow(/核实/);
    }
    await expect(generateMinutes(review,async()=>JSON.stringify([{kind:'要点',text:'旧式条目',ids:[1]}]))).rejects.toThrow(/核实/);
  });

  it('580 段发言全部进入整理，最后用不同阶段的原句统一写文档，不外传中间推理、姓名或旧稿',async()=>{
    const turns=Array.from({length:580},(_,i)=>speech('t'+i,'我们正在讨论如何让失败的任务更容易定位。'));
    const seen=new Set<number>();
    let finals=0;
    const result=await generateMinutes(meeting(...turns),async(instructions,input)=>{
      expect(input.length).toBeLessThanOrEqual(24000);
      expect(input).not.toMatch(/speaker-private|真实姓名|旧纪要|私密日程/);
      const rows=JSON.parse(input);
      for(const row of rows)seen.add(row.id);
      if(!instructions.includes('"summary"'))return JSON.stringify({ids:[rows[0].id,rows.at(-1).id]});
      finals++;
      expect(rows[0].id).toBe(1);
      expect(rows.at(-1).id).toBe(580);
      return JSON.stringify({summary:{text:'会议讨论如何找出任务失败的原因。',ids:[1,580]},topics:[]});
    });
    expect(seen.size).toBe(580);expect(finals).toBe(1);
    expect(result[0].turnIds).toEqual(['t0','t579']);
  });

  it('本机仅摘录发言原话，不认定决定，不提取手记和缺口', () => {
    expect(localMinutes(transcript.turns)).toEqual([0, 3, 4].map(index => ({
      kind: '要点', turnIds: [transcript.turns[index].id], text: transcript.turns[index].text
    })));
  });

  it('仅传当前发言和匿名编号，保留有双重依据的简短改口，去掉旧决定', async () => {
    const result = await generateMinutes(transcript, async (instructions, input) => {
      expect(instructions).not.toMatch(/真实姓名|旧纪要|私密日程|private/);
      expect(JSON.parse(input)).toEqual([
        {id: 1, speaker: 1, text: transcript.turns[0].text},
        {id: 2, speaker: 1, text: transcript.turns[3].text},
        {id: 3, speaker: 2, text: transcript.turns[4].text}
      ]);
      return JSON.stringify({
        summary:{text:'发布计划调整为分批开放。',ids:[1,2]},topics:[],
        decisions:[{text:'周五全量发布',ids:[1]},{text:'取消周五全量，改到下周一先开 10%',ids:[1,2]}],
        actions:[{text:'全量时间和跟进人下次再定',ids:[3]}]
      });
    });
    expect(result).toEqual([
      {kind:'概览',text:'发布计划调整为分批开放。',turnIds:['early','later']},
      {kind: '决定', text: '取消周五全量，改到下周一先开 10%', turnIds: ['early','later']},
      {kind: '待确认', text: '全量时间和跟进人下次再定', turnIds: ['pending']}
    ]);
  });

  it.each(['王明周五交付 10%', '林晓周四交付 10%', '林晓周五交付 100%', '林晓周五交付 10'])(
    '新编姓名、日期、数值或单位要回退原话 %s', async text => {
      const turn = speech('a', '项目定了，由林晓负责周五交付 10%。');
      const result = await generateMinutes(meeting(turn), async () => JSON.stringify({
        summary:{text:'项目交付已有安排。',ids:[1]},topics:[],actions:[{text,ids:[1]}]
      }));
      expect(result[1].text).toBe(turn.text);
    });

  it('提议、条件、身份不明、转写不确定和不同人意见冲突都需核实', async () => {
    const record = meeting(speech('a', '我提议周三上线。'), speech('b', '如果验收通过就决定上线。'),
      speech('c', '我来负责上线。', {speaker:'unknown'}), speech('d', '决定上线。', {uncertain:true}),
      speech('e', '决定周五上线。'), speech('f', '我不同意，改到下周一上线。', {speaker:'other'}));
    const [, ...result] = await generateMinutes(record, async () => JSON.stringify({
      summary:{text:'上线时间仍有分歧。',ids:[5,6]},topics:[],
      decisions:[{text:'周三上线',ids:[1]},{text:'决定上线',ids:[2]},{text:'决定上线',ids:[4]},
        {text:'改到下周一上线',ids:[5,6]}],
      actions:[{text:'我来负责上线',ids:[3]}]
    }));
    expect(result.map(item => item.kind)).toEqual(Array(5).fill('待确认'));
    expect(result[1].text).toContain('如果');
    expect(result[3].turnIds).toEqual(['e','f']);
  });

  it('跨批保留已选原句并重新核对此前决定，单次输入有界', async () => {
    const turns = [speech('1', '决定购买设备。'),
      ...Array.from({length: 260}, (_,i) => speech('talk'+i, '讨论过程'.repeat(30))),
      speech('last', '取消购买设备，改为租用设备。')];
    const calls: number[] = [];
    const result = await generateMinutes(meeting(...turns), async (instructions, input) => {
      calls.push(input.length);
      const rows = JSON.parse(input);
      expect(rows[0]).toEqual({id:1, speaker:1, text:turns[0].text});
      if(!instructions.includes('"summary"'))return JSON.stringify({ids:[1]});
      expect(rows.at(-1).id).toBe(turns.length);
      return JSON.stringify({summary:{text:'设备将改用租赁方式。',ids:[1,turns.length]},topics:[],
        decisions:[{text:'取消购买设备，改为租用设备',ids:[1,turns.length]}]});
    });
    expect(calls.length).toBeGreaterThan(1);
    expect(Math.max(...calls)).toBeLessThanOrEqual(24000);
    expect(result[1]).toEqual({kind:'决定',text:'取消购买设备，改为租用设备',turnIds:['1','last']});
  });

  it('模型遗漏明确改口时把冲突标为待确认，附前后依据', async () => {
    const record = meeting(speech('a','决定周五全量发布。'), speech('b','取消周五全量，改到下周一先开 10%。'));
    const result = await generateMinutes(record, async () => JSON.stringify({
      summary:{text:'发布计划有调整。',ids:[1,2]},topics:[],decisions:[{text:'周五全量发布',ids:[1]}]}));
    expect(result[1]).toEqual({kind:'待确认',text:record.turns[1].text,turnIds:['a','b']});
  });

  it('归纳时不得丢失日期限定词或更换执行人，讨论不能被当作行动项', async () => {
    const record = meeting(speech('a','决定下周五上线。'), speech('b','林晓负责设计，王明验收。'), speech('c','讨论了营销活动。'));
    const [, ...result] = await generateMinutes(record, async () => JSON.stringify({
      summary:{text:'讨论了上线安排和任务分工。',ids:[1,2]},topics:[],
      decisions:[{text:'周五上线',ids:[1]}],actions:[{text:'林晓验收',ids:[2]}, {text:'讨论了营销活动',ids:[3]}]
    }));
    expect(result[0].text).toContain('下周五');
    expect(result[1].text).toContain('王明验收');
    expect(result[2].kind).toBe('待确认');
  });

  it('本机也能为无标点的长发言保留有来源的短摘录', () => {
    const turn = speech('long','这是较长的发言'.repeat(150));
    const result = localMinutes([turn]);
    expect(result.length).toBeGreaterThan(0);
    expect(result.every(m => m.turnIds[0] === turn.id && m.kind === '要点' && m.text.length <= 201)).toBe(true);
  });

  it('无发言不请求模型，越界、乱序和无效引用不采纳', async () => {
    const write = vi.fn();
    expect(await generateMinutes(meeting(transcript.turns[1]), write)).toEqual([]);
    expect(write).not.toHaveBeenCalled();
    for (const ids of [[4], [2, 1], [1, 1], []]) {
      await expect(generateMinutes(transcript, async () => JSON.stringify({
        summary:{text:'上线时间待定。',ids:[1]},topics:[],decisions:[{text:'上线',ids}]}))).rejects.toThrow(/核实/);
    }
  });
});
