import { Button, SegmentedControl, TextInput, Textarea } from '@mantine/core';
import { DateTime } from 'luxon';
import { useState } from 'react';
import { meetingDefaults, meetingEnd, meetingStart } from '../../shared/dates';
import type { LocalMeeting } from '../../shared/types';
import { Field, InputError, Modal, useApp } from '../shared/ui';

export function MeetingEditor({ date, meeting, onClose }: {
  date: string; meeting?: LocalMeeting; onClose: () => void;
}) {
  const { call, openDay } = useApp();
  const [initial] = useState(() => meetingDefaults(date));
  const [immediate, setImmediate] = useState(!meeting && initial.immediate);
  const [title, setTitle] = useState(meeting?.title ?? '');
  const [day, setDay] = useState(meeting ? DateTime.fromISO(meeting.start).toISODate()! : initial.date);
  const [time, setTime] = useState(meeting ? DateTime.fromISO(meeting.start).toFormat('HH:mm') : initial.time);
  const [duration, setDuration] = useState(meeting
    ? String(Math.max(1, Math.round((Date.parse(meeting.end) - Date.parse(meeting.start)) / 60000))) : '30');
  const [attendees, setAttendees] = useState(meeting?.attendees ?? '');
  const [location, setLocation] = useState(meeting?.location ?? '');
  const [notes, setNotes] = useState(meeting?.notes ?? '');
  const [deleting, setDeleting] = useState(false);

  if (meeting && deleting) return <Modal key="delete" title="删除会议？" confirmation submit="删除"
    onClose={() => setDeleting(false)} onSubmit={async () => {
      await call('meetings.delete', { id: meeting.id, expectedVersion: meeting.version });
      onClose();
    }}>
    <p>删除「{meeting.title}」后，已保存的转写和纪要仍可在会议记录中查看。</p>
  </Modal>;

  async function save() {
    const now = DateTime.local();
    const zone = now.zoneName;
    const start = immediate ? now.startOf('minute').toISO() : meetingStart(day, time, zone, meeting?.start);
    if (!start) throw new InputError('当地时间无效，请重新选择开始时间。');
    const end = meetingEnd(start, Number(duration), zone);
    if (!end) throw new InputError('请检查会议时长。');
    await call('meetings.save', {
      ...(meeting ? { id: meeting.id, expectedVersion: meeting.version } : {}),
      title, start, end, attendees, location, notes
    });
    openDay?.(DateTime.fromISO(start).toISODate()!);
  }

  return <Modal title={meeting ? '编辑会议' : '新增会议'} onClose={onClose} onSubmit={save}
    submit={meeting ? '保存' : immediate ? '发起会议' : '预约会议'}
    submitDisabled={!title.trim() || !duration || (!immediate && (!day || !time))}
    footerActions={meeting && <Button type="button" className="meeting-delete" mr="auto"
      onClick={() => setDeleting(true)}>删除会议</Button>}>
    {!meeting && <SegmentedControl fullWidth className="meeting-mode" aria-label="会议方式"
      value={immediate ? 'now' : 'later'} onChange={value => setImmediate(value === 'now')}
      data={[{value:'now',label:'立即开会'},{value:'later',label:'预约会议'}]} />}
    <Field label="会议主题">
      <TextInput data-autofocus required maxLength={200} placeholder="输入会议主题" value={title}
        onChange={event => setTitle(event.currentTarget.value)} />
    </Field>
    {!immediate && <div className="meeting-timing">
        <Field label="会议日期"><TextInput type="date" aria-label="会议日期" required value={day}
          onChange={event => setDay(event.currentTarget.value)} /></Field>
        <Field label="开始时间"><TextInput type="time" required value={time}
          onChange={event => setTime(event.currentTarget.value)} /></Field>
    </div>}
    <div className="meeting-timing meeting-place">
      <Field label="时长（分钟）"><TextInput type="number" min={1} max={10080} step={1} required value={duration}
        onChange={event => setDuration(event.currentTarget.value)} /></Field>
      <Field label="会议地点"><TextInput value={location} placeholder="会议室或会议链接" maxLength={300}
        onChange={event => setLocation(event.currentTarget.value)} /></Field>
    </div>
    <Field label="参会人"><TextInput value={attendees} placeholder="选填，仅记录姓名，不发送邀请" maxLength={500}
      onChange={event => setAttendees(event.currentTarget.value)} /></Field>
    <Field label="会议议程"><Textarea rows={2} value={notes} placeholder="选填" maxLength={2000}
      onChange={event => setNotes(event.currentTarget.value)} /></Field>
  </Modal>;
}
