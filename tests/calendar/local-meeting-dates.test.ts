import {it,expect} from 'vitest';
import {DateTime} from 'luxon';
import {meetingStart,meetingEnd,meetingDefaults} from '../../src/shared/dates';

it('uses the selected civil date or the current minute, including across midnight',()=>{
 const now=DateTime.fromISO('2026-12-31T23:57:46',{zone:'Asia/Shanghai'});
 expect(meetingDefaults('2026-12-31',now)).toEqual({immediate:true,date:'2026-12-31',time:'23:57'});
 expect(meetingDefaults('2027-01-01',now)).toEqual({immediate:false,date:'2027-01-01',time:'09:00'});
 const start=meetingStart('2026-12-31','23:57','Asia/Shanghai')!;
 expect(meetingEnd(start,30,'Asia/Shanghai')).toBe('2027-01-01T00:27:00.000+08:00');
});
it('rejects nonexistent local times and preserves an existing offset in a repeated hour',()=>{
 const zone='America/New_York';
 expect(meetingStart('2027-03-14','02:30',zone)).toBeNull();
 expect(meetingStart('2027-02-29','12:30',zone)).toBeNull();
 expect(meetingStart('2027-11-07','01:30',zone,'2027-11-07T01:30:00-05:00')).toBe('2027-11-07T01:30:00.000-05:00');
 expect(meetingEnd(meetingStart('2027-03-14','01:50',zone)!,30,zone)).toBe('2027-03-14T03:20:00.000-04:00');
});
