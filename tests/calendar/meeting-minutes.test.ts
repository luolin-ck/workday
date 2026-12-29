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
      return JSON.stringify([
        {kind: '决定', text: '周五全量发布', ids: [1]},
        {kind: '决定', text: '取消周五全量，改到下周一先开 10%', ids: [1, 2]},
        {kind: '行动项', text: '全量时间和跟进人下次再定', ids: [3]}
      ]);
    });
    expect(result).toEqual([
      {kind: '决定', text: '取消周五全量，改到下周一先开 10%', turnIds: ['early','later']},
      {kind: '待确认', text: '全量时间和跟进人下次再定', turnIds: ['pending']}
    ]);
  });

  it.each(['王明周五交付 10%', '林晓周四交付 10%', '林晓周五交付 100%', '林晓周五交付 10'])(
    '新编姓名、日期、数值或单位要回退原话 %s', async text => {
      const turn = speech('a', '项目定了，由林晓负责周五交付 10%。');
      const result = await generateMinutes(meeting(turn), async () => JSON.stringify([{kind:'行动项', text, ids:[1]}]));
      expect(result[0].text).toBe(turn.text);
    });

  it('提议、条件、身份不明、转写不确定和不同人意见冲突都需核实', async () => {
    const record = meeting(speech('a', '我提议周三上线。'), speech('b', '如果验收通过就决定上线。'),
      speech('c', '我来负责上线。', {speaker:'unknown'}), speech('d', '决定上线。', {uncertain:true}),
      speech('e', '决定周五上线。'), speech('f', '我不同意，改到下周一上线。', {speaker:'other'}));
    const result = await generateMinutes(record, async () => JSON.stringify([
      {kind:'决定', text:'周三上线', ids:[1]}, {kind:'决定', text:'决定上线', ids:[2]},
      {kind:'行动项', text:'我来负责上线', ids:[3]}, {kind:'决定', text:'决定上线', ids:[4]},
      {kind:'决定', text:'改到下周一上线', ids:[5,6]}
    ]));
    expect(result.map(item => item.kind)).toEqual(Array(5).fill('待确认'));
    expect(result[1].text).toContain('如果');
    expect(result[4].turnIds).toEqual(['e','f']);
  });

  it('跨批保留已选原句并重新核对此前决定，单次输入有界', async () => {
    const turns = [speech('1', '决定购买设备。'),
      ...Array.from({length: 260}, (_,i) => speech('talk'+i, '讨论过程'.repeat(30))),
      speech('last', '取消购买设备，改为租用设备。')];
    const calls: number[] = [];
    const result = await generateMinutes(meeting(...turns), async (_, input) => {
      calls.push(input.length);
      const rows = JSON.parse(input);
      expect(rows[0]).toEqual({id:1, speaker:1, text:turns[0].text});
      const last = rows.at(-1).id === turns.length;
      return JSON.stringify([{kind:'决定', text:last ? '取消购买设备，改为租用设备' : '决定购买设备',
        ids:last ? [1,turns.length] : [1]}]);
    });
    expect(calls.length).toBeGreaterThan(1);
    expect(Math.max(...calls)).toBeLessThanOrEqual(24000);
    expect(result).toEqual([{kind:'决定',text:'取消购买设备，改为租用设备',turnIds:['1','last']}]);
  });

  it('模型遗漏明确改口时把冲突标为待确认，附前后依据', async () => {
    const record = meeting(speech('a','决定周五全量发布。'), speech('b','取消周五全量，改到下周一先开 10%。'));
    const result = await generateMinutes(record, async () => JSON.stringify([{kind:'决定', text:'周五全量发布', ids:[1]}]));
    expect(result).toEqual([{kind:'待确认',text:record.turns[1].text,turnIds:['a','b']}]);
  });

  it('归纳时不得丢失日期限定词或更换执行人，讨论不能被当作行动项', async () => {
    const record = meeting(speech('a','决定下周五上线。'), speech('b','林晓负责设计，王明验收。'), speech('c','讨论了营销活动。'));
    const result = await generateMinutes(record, async () => JSON.stringify([
      {kind:'决定',text:'周五上线',ids:[1]}, {kind:'行动项',text:'林晓验收',ids:[2]}, {kind:'行动项',text:'讨论了营销活动',ids:[3]}
    ]));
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
      await expect(generateMinutes(transcript, async () => JSON.stringify([{kind:'决定',text:'上线',ids}]))).rejects.toThrow(/核实/);
    }
  });
});
