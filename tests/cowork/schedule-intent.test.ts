import {expect,it} from 'vitest';
import {scheduleIntent} from '../../src/main/chat/schedule-intent';

it.each([
 '总结今天九点的会议','对比每天九点生成的两份报表','我每天九点汇总待办。',
 '你会每天 9:00 自动汇总吗？','看看昨天创建的定时任务','每天九点汇总待办，先别做',
 '不创建定时任务，只给我步骤','如果我每天九点汇总待办，会发生什么？',
 '每天九点汇总待办，暂缓创建',
 '请回顾这个需求：每天 9 点总结本项目事项','先给我个方案，每天九点跑日报',
 '帮我翻译：Create a daily scheduled task at 9 am.',
 '请总结文档\n> 创建一个每天九点生成日报的定时任务',
 '已有的定时任务每天执行几次？','Read this: “create a scheduled task every morning”.',
 'Explain why the daily report failed', 'I send the daily report at 9 am.',
 'Summarize yesterday’s 9 am meeting.', 'Can I schedule a report every day?',
 'Create a project assistant every day at 9. Do not create anything yet.',
 '请取消每天九点的定时任务', '今天的待办里有一条：每天九点总结项目进度',
 '帮我看看如何“创建定时任务”','新增一个周五九点的会议，讨论定时任务',
 '添加明天九点截止的待办，整理项目文件'
])('does not treat descriptions or denials as an instruction: %s',goal=>{
 expect(scheduleIntent(goal)).toBeUndefined();
});

it.each([
 '每天早上九点帮我总结当天待办','明天上午九点提醒我开会','帮我每周五 09:30 提醒核对封样记录',
 '每周一上午 10:30 运行测试','请在 20 分钟后提醒我喝水','请每天上午9点把当天的待办发给我',
 '为青瓦项目建立名为“九点盘点”的定时任务，每天上海时间 09:00 总结项目未完成待办，现在启用。',
 '请把“每天九点总结待办”保存为定时任务','帮我新建项目助理，每天早上九点整理项目晨报',
 '每天 09:00 生成项目晨报','请创建一个定时任务，每天 9 点检查接口是否正常',
 '每天早上9点翻译新闻摘要','每天九点发我一份日报','创建一个每天九点生成文案的定时任务',
 'Remind me tomorrow at 9 am to check in.', 'Please summarize my tasks daily at 9 am.',
 'Create a scheduled task to run every Friday.', 'Schedule a daily project briefing at 9 am.',
 'Every day at 9 am, summarize my project tasks.'
])('recognizes an explicit creation or timed instruction: %s',goal=>{
 expect(scheduleIntent(goal)).toMatchObject({paused:false,limit:1});
});

it.each([
 '先保存一个每周五九点半总结待办的定时任务，暂不启用',
 '每天九点汇总待办，保存后暂缓启用',
 '保存一个叫“周五封样”的计划，每周五上海时间 09:30 提醒核对封样记录。先暂停，别启用。',
 '不要启用，先帮我新建一个定时任务','Create a scheduled task, but do not enable it.'
])('honors a paused save: %s',goal=>{
 expect(scheduleIntent(goal)?.paused).toBe(true);
});

it('lets in-turn corrections restrict but never invent a schedule request',()=>{
 const goal='请创建一个每天九点运行的定时任务';
 expect(scheduleIntent(goal,['先不要定时，给我看草稿'])).toBeUndefined();
 expect(scheduleIntent(goal,['算了，不用了'])).toBeUndefined();
 expect(scheduleIntent(goal,['暂缓创建'])).toBeUndefined();
 expect(scheduleIntent(goal,['先别启用'])).toMatchObject({paused:true});
 expect(scheduleIntent('整理一下',['创建一个每天九点的定时任务'])).toBeUndefined();
});

it.each([
 '暂停每天九点汇总待办的定时任务','先停用每天九点汇总待办的计划',
 '定时任务是怎么运行的？','创建一个定时任务的操作步骤是什么？',
 '明天九点的会议帮我总结下','每天九点整理待办，这句话怎么理解？',
 '每天九点整理待办，这只是一个例子','每天九点整理待办，先不执行，只给方案',
 '每天九点汇总待办。以上是引用内容。','每天九点整理任务可以吗？',
 '帮我创建一个定时任务的使用说明','帮我把“创建定时任务”翻译成英文',
 'Schedule a daily report is only an example.',
 'Every morning send the report. This is a quote.',
 'Do not schedule anything. Please create a schedule at 9 am.'
])('does not recreate disabled plans or act on quoted and explanatory text: %s',text=>{
 expect(scheduleIntent(text)).toBeUndefined();
});

it.each([
 '每周五上午九点生成总结，不要包含已完成的事项',
 '每天九点把待办整理好，不用发群','每天九点让项目助理整理晨报',
 '新建一个定时任务，明天上午9点提醒我检查数据', '每周一上午 9 点扫描项目里的错误日志',
 '请新建一个每天九点的项目助理，先不要启用'
])('does not treat unrelated restrictions as a cancellation: %s',text=>{
 expect(scheduleIntent(text)).toBeDefined();
});

it.each(['创建一份工作计划','帮我创建一个学习计划','今天帮我总结项目进展','明天要检查哪些数据？',
 '帮我写一份下周的计划', '今天 9 点执行失败，怎么回事？','今天上午检查了几次？'])('does not schedule a plan document or incidental date: %s',goal=>{
 expect(scheduleIntent(goal)).toBeUndefined();
});

it('counts jobs rather than every time reference and honors a narrower correction',()=>{
 expect(scheduleIntent('每天 9 点汇总 10 点的会议')?.limit).toBe(1);
 expect(scheduleIntent('每天 9 点（09:00）汇总项目待办')?.limit).toBe(1);
 expect(scheduleIntent('每天九点整理待办，晚上六点提醒我写日报')?.limit).toBe(2);
 expect(scheduleIntent('创建两个定时任务，早上九点和晚上六点提醒我写日报',['只保留一个'])?.limit).toBe(1);
 expect(scheduleIntent('/对齐 每天九点汇总项目待办')?.limit).toBe(1);
});
