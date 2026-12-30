import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {Menu,UnstyledButton} from '@mantine/core';
import type { MenubarBridge, MenubarLocal, MenubarSnapshot, MenubarTask, MenubarTaskUpdate } from '../../shared/menubar';
import type { HolidayMark, WeatherLocation, WeatherResult } from '../../shared/types';
import { useWindowAppearance, WorkDayProvider } from '../shared/component-theme';
import { defaultAppearance, parseAppearanceRecord } from '../shared/appearance';
import { createAppearanceStorage } from '../shared/appearance-storage';
import { Icon } from '../shared/icons';
import { localDate } from '../shared/ui';
import { WorkDayMark } from '../shared/workday-mark';
import { MenuRecordButton, MenuRecordingBar, useMenuRecording, type MenuRecording } from '../meetings/MenuRecording';
import { calendarAnnotation, lunarDate, monthDays } from './calendar';
import { useMenuListFade } from './menubar-scroll';
import { describeWeather, readWeatherPreference, validWeatherResult, WEATHER_KEY } from '../weather/weather-preference';
import './menubar.css';

type MenuWeather = {date:string;location:WeatherLocation|null;result:WeatherResult|null;loading:boolean;error:string};

type ViewProps = {
  recording?: MenuRecording;
  snapshot: MenubarSnapshot | null;
  now: Date;
  loading: boolean;
  error: string;
  selectedDate: string;
  weather?: MenuWeather|null;
  holidayMarks?: readonly HolidayMark[];
  onSelect: (date: string | null) => void;
  onRetry: () => void;
  onOpen: () => void;
  onNewMeeting: (date:string) => void;
  onAdd: MenubarBridge['addTask'];
  onUpdate: MenubarBridge['updateTask'];
};

function MeetingTime({value, timeZone, end = false}: {value: string; timeZone: string; end?: boolean}) {
  const label = new Date(value).toLocaleTimeString('zh-CN', {timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
  const [hour, minute] = label.split(':');
  return <time className={end ? 'menubar-time menubar-end-time' : 'menubar-time'} dateTime={value}
    aria-label={`${end ? '结束' : '开始'}时间 ${label}`} title={label}>
    <span aria-hidden="true">{hour}</span><sup aria-hidden="true">{minute}</sup>
  </time>;
}

function QuickAdd({onAdd,onNewMeeting,selectedDate,today}: Pick<ViewProps,'onAdd'|'onNewMeeting'|'selectedDate'> & {today:string}) {
  const [expanded,setExpanded]=useState(false),[title,setTitle]=useState(''),[saving,setSaving]=useState(false),[error,setError]=useState('');
  const input=useRef<HTMLInputElement>(null),pending=useRef(false),composing=useRef(false);
  useLayoutEffect(()=>{if(expanded&&!document.hidden)input.current?.focus();},[expanded]);
  async function save() {
    if(pending.current||composing.current)return;
    if(!title.trim()){setError('事项标题不能为空');return;}
    if(title.length>300){setError('事项标题最多 300 字');return;}
    pending.current=true;setSaving(true);setError('');
    try{
      const result=await onAdd(title);
      if(result.ok)setTitle('');else setError(result.error.message);
    }catch{setError('无法保存事项，请重试');}
    finally{pending.current=false;setSaving(false);if(!document.hidden)requestAnimationFrame(()=>input.current?.focus());}
  }
  const dateHint=selectedDate===today?undefined:'menubar-add-date';
  const plus=<Icon name="plus" size="md" />;
  const taskLabel='新增待办';
  return <footer className="menubar-footer">
    {expanded ? <form className="menubar-quickadd" onSubmit={event=>{event.preventDefault();void save();}}>
      <div className="menubar-quickadd-line">
        {plus}
        <input ref={input} aria-label="事项标题" placeholder={taskLabel} value={title} maxLength={300} disabled={saving} aria-invalid={!!error} aria-describedby={error?'menubar-save-error':dateHint}
          onChange={event=>{setTitle(event.target.value);setError('');}}
          onCompositionStart={()=>{composing.current=true;}} onCompositionEnd={()=>{composing.current=false;}}
          onKeyDown={event=>{
            if(!composing.current&&!event.nativeEvent.isComposing&&event.keyCode!==229)return;
            if(event.key==='Enter')event.preventDefault();
            if(event.key==='Escape')event.stopPropagation();
          }} />
        <button type="submit" aria-label={saving?'正在保存事项':'保存事项'} title="保存事项" disabled={saving||!title.trim()}><Icon name={saving?'loader-circle':'arrow-up'} size="sm" /></button>
      </div>
      {error&&<p id="menubar-save-error" className="menubar-save-error" role="alert">{error}</p>}
    </form> : <button type="button" className="menubar-add" aria-expanded={false}
      aria-describedby={dateHint} onClick={()=>setExpanded(true)}>
      {plus}{taskLabel}
    </button>}
    {dateHint&&<time id={dateHint} dateTime={selectedDate}>{selectedDate.slice(5)}</time>}
    <button type="button" className="menubar-add menubar-new-meeting" aria-label="新增会议" aria-describedby={dateHint} aria-haspopup="dialog"
      onClick={()=>onNewMeeting(selectedDate)}>
      {plus}新增会议
    </button>
  </footer>;
}

const weekdays=['日','一','二','三','四','五','六'];

export function watchMenuWeather(date:string,query:MenubarBridge['getWeather'],receive:(view:MenuWeather)=>void,
  visibility:EventTarget & {readonly hidden:boolean}=document,
  preferences:EventTarget & {readonly localStorage:Pick<Storage,'getItem'>}=window) {
  let revision=0;
  async function refresh() {
    const request=++revision;
    if(visibility.hidden)return;
    const preference=readWeatherPreference({getItem:key=>preferences.localStorage.getItem(key)});
    const location=preference.mode==='manual'?preference.location:null;
    receive({date,location,result:null,error:'',loading:true});
    try {
      const reply=await query(date,location);
      if(request!==revision||visibility.hidden)return;
      if(!reply.ok)throw new Error(reply.error.message);
      if(!validWeatherResult(reply.value,date))throw new Error('所选日期天气数据无效，请重试。');
      receive({date,location,result:reply.value,error:'',loading:false});
    } catch(error) {
      if(request===revision&&!visibility.hidden)receive({date,location,result:null,loading:false,error:error instanceof Error?error.message:'天气获取失败'});
    }
  }
  function onStorage(event:Event) {
    const {key}=event as StorageEvent;
    if(key===WEATHER_KEY||key===null)void refresh();
  }
  visibility.addEventListener('visibilitychange',refresh);
  preferences.addEventListener('storage',onStorage);
  void refresh();
  return ()=>{revision++;visibility.removeEventListener('visibilitychange',refresh);preferences.removeEventListener('storage',onStorage);};
}

function WeatherLine({date,weather}:{date:string;weather?:MenuWeather|null}) {
  const active=weather?.date===date?weather:null;
  const loading=!active||active.loading;
  const {cityName,condition,temperature,summary}=describeWeather(date,active?.location??null,active?.result,active?.error??'',loading);
  return <span className="menubar-weather" data-weather-date={date} data-weather-state={loading?'loading':active?.error?'error':active?.result?.status}
    role="group" title={summary} aria-label={summary}>
    {cityName&&<span className="menubar-weather-city">{cityName}</span>}
    <span className="menubar-weather-condition">{condition}</span>
    {temperature&&<span className="menubar-weather-temperature">{temperature}</span>}
  </span>;
}

export function watchMenuHolidays(years:readonly number[],getHolidays:MenubarBridge['getHolidays'],
  receive:(year:number,marks:HolidayMark[])=>void,visibility:EventTarget & {readonly hidden:boolean}=document) {
  let revision=0;
  const supported=[...new Set(years)].filter(year=>year>=2000&&year<=2100);
  function refresh(){
    const request=++revision;
    if(visibility.hidden)return;
    for(const year of supported){
      void getHolidays(year).then(result=>{
        if(request===revision&&result.ok)receive(year,result.value.filter(mark=>mark.date.startsWith(`${year}-`)));
      },()=>{/* Keep the last verified marks and retry when the panel reopens. */});
    }
  }
  visibility.addEventListener('visibilitychange',refresh);refresh();
  return ()=>{revision++;visibility.removeEventListener('visibilitychange',refresh);};
}

function MonthCalendar({selectedDate,today,markerDates,holidayMarks,onSelect}:Pick<ViewProps,'selectedDate'|'onSelect'|'holidayMarks'>&{today:string;markerDates?:string[]}) {
  const selected=new Date(`${selectedDate}T12:00:00`);
  const year=selected.getFullYear(),month=selected.getMonth();
  const monthCells=useMemo(()=>monthDays(new Date(year,month,1,12)).map(day=>({
    day,key:localDate(day),lunar:lunarDate(day),annotation:calendarAnnotation(day),
  })),[year,month]);
  const holidays=useMemo(()=>new Map(holidayMarks?.map(mark=>[mark.date,mark])),[holidayMarks]);
  const markers=new Set(markerDates);
  const years=Array.from({length:101},(_,i)=>year-50+i).filter(y=>y>=100&&y<=9999);
  function changeMonth(y:number,m:number) {
    const last=new Date(y,m+1,0,12).getDate();
    onSelect(localDate(new Date(y,m,Math.min(selected.getDate(),last),12)));
  }
  return <section className="menubar-month" aria-label={`${year}年${month+1}月月历`}>
    <div className="menubar-month-toolbar">
      <select aria-label="选择年份" value={year} onChange={event=>changeMonth(Number(event.target.value),month)}>
        {years.map(value=><option key={value} value={value}>{value}年</option>)}
      </select>
      <div className="menubar-month-stepper">
        <button type="button" aria-label="上个月" title="上个月" disabled={year===100&&month===0} onClick={()=>changeMonth(year,month-1)}><Icon name="chevron-left" size="sm"/></button>
        <strong>{month+1}月</strong>
        <button type="button" aria-label="下个月" title="下个月" disabled={year===9999&&month===11} onClick={()=>changeMonth(year,month+1)}><Icon name="chevron-right" size="sm"/></button>
      </div>
      <button type="button" className="menubar-today" aria-label="回到今天" onClick={()=>onSelect(null)}>今天</button>
    </div>
    <div className="menubar-month-grid">
      {weekdays.map(name=><span key={name} className="menubar-weekday" data-weekend={name==='日'||name==='六'||undefined}>{name}</span>)}
      {monthCells.map(({day,key,lunar,annotation})=>{
        const marked=markers.has(key);
        const holiday=holidays.get(key);
        const description=[key,lunar.full,annotation.label===holiday?.name?'':annotation.label,
          holiday&&`${holiday.name}，${holiday.kind==='rest'?'放假休息':'调休上班'}`,marked?'有安排':''].filter(Boolean).join('，');
        return <button type="button" key={key} className="menubar-date" data-date={key}
          data-outside={day.getMonth()!==month||undefined} data-weekend={day.getDay()===0||day.getDay()===6||undefined}
          data-holiday={holiday?.kind} data-marked={marked||undefined} aria-label={description} title={description}
          aria-current={key===today?'date':undefined} aria-pressed={key===selectedDate}
          onClick={()=>onSelect(key===today?null:key)}>
          <span className="menubar-date-number">{day.getDate()}</span>
          <small data-annotation={!!annotation.label||undefined}>{annotation.label||lunar.label}</small>
          {holiday&&<span className="menubar-holiday" aria-hidden="true">{holiday.kind==='rest'?'休':'班'}</span>}
        </button>;
      })}
    </div>
  </section>;
}

function AgendaList({className,label,children}:{className:string;label:string;children:ReactNode}) {
  const list=useRef<HTMLUListElement>(null);
  const {fade,measure}=useMenuListFade(list);
  // Row updates can change scrollHeight without resizing the list viewport.
  useLayoutEffect(measure,[children,measure]);
  return <ul ref={list} className={className} aria-label={label} tabIndex={0} onScroll={measure} data-fade={fade}>{children}</ul>;
}

function liveRecording(recording?: MenuRecording) {
  return recording?.active?.status === 'finishing' ? null : recording?.active;
}

export function MenubarView({ snapshot, now, loading, error, selectedDate, holidayMarks, weather, recording, onSelect, onRetry, onOpen, onNewMeeting, onAdd, onUpdate }: ViewProps) {
  const live = liveRecording(recording);
  const showingRecorder = Boolean(live);
  const panel=useRef<HTMLDivElement>(null);
  const activeDate=useRef(selectedDate);
  useLayoutEffect(()=>{
    if(showingRecorder)return;
    const shell=panel.current!;
    const calendar=shell.querySelector<HTMLElement>('.menubar-month')!;
    let frame=0,last=0;
    const measure=()=>{
      if(document.hidden)return;
      const style=getComputedStyle(shell);
      const height=Math.ceil(calendar.getBoundingClientRect().height+
        parseFloat(style.borderTopWidth)+parseFloat(style.borderBottomWidth));
      if(height>0&&height!==last){last=height;void window.workdayMenubar!.setHeight(height).catch(()=>{});}
    };
    const schedule=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(measure);};
    const visible=()=>{
      if(document.hidden)return;
      shell.querySelectorAll<HTMLElement>('.menubar-content, .menubar-section ul').forEach(element=>{element.scrollTop=0;});
      last=0;schedule();
    };
    const observer=new ResizeObserver(schedule);
    observer.observe(calendar);
    visible();
    document.addEventListener('visibilitychange',visible);
    return ()=>{observer.disconnect();cancelAnimationFrame(frame);document.removeEventListener('visibilitychange',visible);};
  },[showingRecorder]);
  const [openPriority,setOpenPriority]=useState<string|null>(null),[busy,setBusy]=useState<Set<string>>(()=>new Set()),[errors,setErrors]=useState<Record<string,string>>({});
  const pendingWrites=useRef(new Set<string>());
  useLayoutEffect(()=>{if(showingRecorder)setOpenPriority(null);},[showingRecorder]);
  useLayoutEffect(()=>{
    activeDate.current=selectedDate;setOpenPriority(null);setErrors({});
  },[selectedDate]);
  useEffect(()=>{
    function key(event:KeyboardEvent){
      if(event.key!=='Escape'||!openPriority)return;
      event.preventDefault();event.stopImmediatePropagation();setOpenPriority(null);
      if(!document.hidden)document.querySelector<HTMLButtonElement>(`[data-priority-id="${openPriority}"]`)?.focus();
    }
    function visibility(){if(document.hidden)setOpenPriority(null);}
    document.addEventListener('keydown',key,true);document.addEventListener('visibilitychange',visibility);
    return ()=>{document.removeEventListener('keydown',key,true);document.removeEventListener('visibilitychange',visibility);};
  },[openPriority]);
  async function updateTask(task:MenubarTask,patch:{completed:boolean}|{priority:MenubarTask['priority']}){
    if(!snapshot||pendingWrites.current.has(task.id))return;
    if('priority' in patch&&patch.priority===task.priority)return;
    pendingWrites.current.add(task.id);setBusy(new Set(pendingWrites.current));setErrors(previous=>({...previous,[task.id]:''}));setOpenPriority(null);
    try{
      const request:MenubarTaskUpdate={id:task.id,expectedVersion:task.version,date:snapshot.date,...patch};
      const result=await onUpdate(request);
      if(!result.ok&&activeDate.current===request.date){setErrors(previous=>({...previous,[task.id]:result.error.message}));if(result.error.code==='CONFLICT')onRetry();}
    }catch{if(activeDate.current===snapshot.date)setErrors(previous=>({...previous,[task.id]:'无法保存事项，请重试'}));}
    finally{pendingWrites.current.delete(task.id);setBusy(new Set(pendingWrites.current));}
  }
  const today=localDate(now);
  const meetings = snapshot?.meetings;
  const pending = snapshot?.tasks.filter(task => !task.completed).length ?? 0;
  return <div className="menubar-shell" ref={panel} data-recording={showingRecorder || undefined}>
    {live && recording && <MenuRecordingBar key={live.id} active={live} recording={recording} />}
    <div className="menubar-agenda" hidden={showingRecorder}>
    {!showingRecorder && <>
    <header className="menubar-header">
      <div className="menubar-brand-line">
        <button type="button" className="menubar-brand" aria-label="打开 WorkDay" title="打开 WorkDay" onClick={onOpen}><WorkDayMark className="menubar-brand-mark" />WorkDay</button>
        <WeatherLine date={selectedDate} weather={weather}/>
      </div>
      {recording?.error && <p className="menubar-save-error" role="alert">{recording.error}</p>}
    </header>
    <main key={selectedDate} className="menubar-content" aria-label={`${selectedDate} 的会议与事项`} aria-busy={loading}>
      {error && <div className="menubar-error" role="alert"><p>{error}</p><button type="button" onClick={onRetry} disabled={loading}>重试</button></div>}
      {!snapshot && loading && <div className="menubar-loading" role="status"><Icon name="loader-circle" size="md" /><span>正在读取安排…</span></div>}
      {snapshot && <>
        {loading&&meetings?.status==='pending'&&<div className="menubar-loading" role="status"><Icon name="loader-circle" size="md" /><span>正在读取会议…</span></div>}
        {!error&&meetings?.status==='error'&&<div className="menubar-error" role="alert"><p>{meetings.message||'会议读取失败'}</p><button type="button" onClick={onRetry} disabled={loading}>重试</button></div>}
        {meetings&&meetings.items.length>0&&<section className="menubar-section" aria-labelledby="menubar-meetings-title">
          <div className="menubar-section-heading"><h2 id="menubar-meetings-title"><Icon name="calendar-clock" size="md" />会议</h2><span>{`${meetings.items.length} 场会议`}</span></div>
          <AgendaList className="menubar-meetings" label="会议列表">
            {meetings.items.map(meeting => {
              const ended = !meeting.allDay && new Date(meeting.end).getTime() <= now.getTime();
              const ongoing = !meeting.allDay && new Date(meeting.start).getTime() <= now.getTime() && !ended;
              return <li key={`${meeting.id}/${meeting.start}`} className={`menubar-meeting${ended ? ' is-ended' : ''}${ongoing ? ' is-ongoing' : ''}`}>
                {meeting.allDay ? <span className="menubar-time">全天</span> : <MeetingTime value={meeting.start} timeZone={snapshot.timezone}/>}
                <p className="menubar-item-title" title={meeting.title}>{meeting.title}</p>
                {!meeting.allDay && <>
                  <MeetingTime value={meeting.end} timeZone={snapshot.timezone} end/>
                  <span className="menubar-meeting-status">{ongoing ? '进行中' : ended ? '已结束' : '未开始'}</span>
                </>}
                <MenuRecordButton recording={recording} meeting={meeting} />
              </li>;
            })}
          </AgendaList>
        </section>}
          {Object.entries(errors).filter(([id,message])=>message&&!snapshot.tasks.some(task=>task.id===id)).map(([id,message])=><p key={id} className="menubar-task-error" role="alert">{message}</p>)}
        {snapshot.tasks.length>0&&<section className="menubar-section" aria-labelledby="menubar-tasks-title">
          <div className="menubar-section-heading"><h2 id="menubar-tasks-title"><Icon name="square-pen" size="md" />事项</h2><span>{pending} 项待办 · {snapshot.tasks.length-pending} 完成</span></div>
          <AgendaList className="menubar-tasks" label="事项列表">{snapshot.tasks.map(task => <li key={task.id} data-task-id={task.id} className={`menubar-task${task.completed ? ' is-completed' : ''}`} aria-busy={busy.has(task.id)}>
            <button type="button" className="menubar-task-state" aria-label={`${task.completed ? '恢复' : '完成'}事项 ${task.title}`} title={task.completed?'恢复为待办':'标记完成'} aria-pressed={task.completed} disabled={busy.has(task.id)} onClick={()=>void updateTask(task,{completed:!task.completed})}><Icon name={busy.has(task.id)?'loader-circle':task.completed ? 'check' : 'circle'} size="md" /></button>
            <p className="menubar-item-title" title={task.title}>{task.title}</p>
            <Menu opened={openPriority===task.id} onChange={opened=>setOpenPriority(current=>opened?task.id:current===task.id?null:current)} transitionProps={{duration:0}} closeOnEscape={false} returnFocus={false} position="bottom-start" offset={3} width="max-content" withinPortal>
              <Menu.Target><UnstyledButton type="button" data-priority-id={task.id} className={`menubar-priority priority-${task.priority.toLowerCase()}`} aria-label={`优先级 ${task.title}：${task.priority}`} title="设置优先级" disabled={busy.has(task.id)}>{task.priority}</UnstyledButton></Menu.Target>
              <Menu.Dropdown className="menubar-priority-menu" aria-label="选择优先级">
                {(['P0','P1','P2'] as const).map(priority=><Menu.Item key={priority} aria-label={priority===task.priority?`${priority}（当前）`:priority} rightSection={priority===task.priority?<Icon name="check" size="xs"/>:undefined} disabled={busy.has(task.id)} onClick={()=>void updateTask(task,{priority})}><span className={`priority-${priority.toLowerCase()}`}>{priority}</span></Menu.Item>)}
              </Menu.Dropdown>
            </Menu>
            {errors[task.id]&&<p className="menubar-task-error" role="alert">{errors[task.id]}</p>}
          </li>)}</AgendaList>
        </section>}
      </>}
    </main>
    </>}
    {/* Keep an unfinished task draft when recording temporarily replaces the calendar. */}
    <QuickAdd onNewMeeting={onNewMeeting} onAdd={onAdd} selectedDate={selectedDate} today={today}/>
    </div>
    <aside className="menubar-calendar-pane" hidden={showingRecorder}>
      {!showingRecorder && <MonthCalendar selectedDate={selectedDate} today={today} onSelect={onSelect} holidayMarks={holidayMarks} markerDates={snapshot?.markerDates}/>}
    </aside>
  </div>;
}

export function MenubarApp() {
  const recording=useMenuRecording();
  const showingRecorder=Boolean(liveRecording(recording));
  // A null selection follows the system date through midnight and timezone changes.
  const [selection,setSelection]=useState<string|null>(null);
  const [local,setLocal] = useState<MenubarLocal|null>(null);
  const [agenda,setAgenda] = useState<MenubarSnapshot|null>(null);
  const localRevision=useRef(0);
  const [now, setNow] = useState(() => new Date());
  const selectedDate=selection??localDate(now);
  const selected=useRef(selectedDate);
  selected.current=selectedDate;
  // The native reply only fills in meetings. Never replace fresher task rows
  // (or their calendar markers) with the snapshot from an older request.
  const snapshot=useMemo<MenubarSnapshot|null>(()=>{
    const current=agenda?.date===selectedDate?agenda:null;
    if(local?.date!==selectedDate)return current;
    const meetings=current?.timezone===local.timezone?current:null;
    return {...local,markerDates:[...new Set([...local.markerDates,...(meetings?.meetingDates??[])])],
      meetings:meetings?.meetings??{status:'pending',message:null,items:[]}};
  },[local,agenda,selectedDate]);
  const [weather,setWeather]=useState<MenuWeather|null>(null);
  useEffect(()=>showingRecorder ? undefined : watchMenuWeather(selectedDate,window.workdayMenubar!.getWeather,setWeather),[selectedDate,showingRecorder]);
  const visibleMonth=selectedDate.slice(0,7);
  const [firstYear,lastYear]=useMemo(()=>{
    const days=monthDays(new Date(`${visibleMonth}-01T12:00:00`));
    return [days[0].getFullYear(),days[days.length-1].getFullYear()];
  },[visibleMonth]);
  const [holidays,setHolidays]=useState<Record<number,HolidayMark[]>>({});
  useEffect(()=>showingRecorder ? undefined : watchMenuHolidays([firstYear,lastYear],window.workdayMenubar!.getHolidays,(year,marks)=>{
    setHolidays(previous=>({...previous,[year]:marks}));
  }),[firstYear,lastYear,showingRecorder]);
  const holidayMarks=useMemo(()=>firstYear===lastYear?holidays[firstYear]:[...(holidays[firstYear]??[]),...(holidays[lastYear]??[])],[holidays,firstYear,lastYear]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [appearance, setAppearance] = useState(defaultAppearance);
  const resolvedTheme = useWindowAppearance(appearance);
  const [storage] = useState(createAppearanceStorage);
  const retry = useRef(() => {});
  useLayoutEffect(() => {
    document.documentElement.dataset.menubar = 'true';
    return () => { delete document.documentElement.dataset.menubar; };
  }, []);
  useEffect(() => {
    const bridge = window.workdayMenubar!;
    const calendarKey = () => `${localDate()}:${Intl.DateTimeFormat().resolvedOptions().timeZone}`;
    let active = true, revision = 0, appearanceRevision = 0;
    let currentDay = calendarKey(), lastRequest = 0;
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    let clockTimer: ReturnType<typeof setInterval> | undefined;
    let unsubscribe: (() => void) | undefined;
    const visible = () => active && !document.hidden;
    function checkDay() {
      const next = calendarKey();
      setNow(new Date());
      if (next === currentDay) return false;
      currentDay = next; setLocal(null); setAgenda(null); setError('');
      return true;
    }
    async function readTheme() {
      const request = ++appearanceRevision;
      try {
        const record = await storage.read();
        if (!visible() || request !== appearanceRevision) return;
        setAppearance(parseAppearanceRecord(record) ?? defaultAppearance());
      } catch { /* A preview keeps its current theme when storage is unavailable. */ }
    }
    async function readTasks(){
      const ticket=++localRevision.current,date=selection??localDate();
      try{
        const result=await bridge.getTasks(date);
        if(!visible()||ticket!==localRevision.current)return;
        if(result.ok&&result.value.date===date)setLocal(result.value);
        else if(!result.ok)setError(result.error.message);
      }catch{if(visible()&&ticket===localRevision.current)setError('无法读取事项，请重试');}
    }
    function requestRefresh() {
      if (!visible()) return;
      checkDay();
      clearTimeout(refreshTimer);refreshTimer=undefined;
      setError('');
      void readTasks();
      void refresh();
    }
    async function refresh() {
      const request = ++revision, requestedDay = calendarKey();
      lastRequest = Date.now(); setLoading(true);
      try {
        const result = selection===null?await bridge.getToday():await bridge.getDay(selection);
        if (!visible() || request !== revision) return;
        // A slow native calendar read may finish after midnight or a timezone change.
        if (requestedDay !== calendarKey() || (result.ok && result.value.date !== (selection??localDate()))) {
          refreshTimer=setTimeout(requestRefresh,100);return;
        }
        if (result.ok) { setAgenda(result.value); setNow(new Date()); }
        else setError(result.error.message);
      } catch { if (visible() && request === revision) setError('无法读取安排，请重试'); }
      finally {
        if (visible() && request === revision) setLoading(false);
      }
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); void bridge.hide().catch(() => {}); } };
    const invalidate = (tasksOnly=false) => {
      if(tasksOnly&&!checkDay()){
        if(!refreshTimer)refreshTimer=setTimeout(()=>{refreshTimer=undefined;void readTasks();},16);
        return;
      }
      void readTheme();requestRefresh();
    };
    function stopVisible() {
      revision++; appearanceRevision++; localRevision.current++;
      clearTimeout(refreshTimer); refreshTimer = undefined;
      clearInterval(clockTimer); clockTimer = undefined;
      unsubscribe?.(); unsubscribe = undefined;
      document.removeEventListener('keydown', onKey);
    }
    function onVisibility() {
      stopVisible();
      if (!visible()) return;
      document.addEventListener('keydown', onKey);
      if (showingRecorder) { void readTheme(); return; }
      unsubscribe = bridge.subscribe(invalidate);
      invalidate();
      clockTimer = setInterval(() => { if (checkDay() || Date.now() - lastRequest >= 60_000) requestRefresh(); }, 30_000);
    }
    retry.current = requestRefresh;
    document.addEventListener('visibilitychange', onVisibility);
    onVisibility();
    return () => { active = false; stopVisible(); document.removeEventListener('visibilitychange', onVisibility); retry.current = () => {}; };
  }, [storage,selection,showingRecorder]);
  function selectDate(date:string|null){
    if(date===selection)return;
    setLocal(null);setAgenda(null);setError('');setLoading(true);setNow(new Date());setSelection(date);
  }
  async function openToday() {
    try { const result = await window.workdayMenubar!.openToday(); if (!result.ok) setError(result.error.message); }
    catch { setError('暂时无法打开 WorkDay，请重试'); }
  }
  async function openMeetingEditor(date:string) {
    try { const result=await window.workdayMenubar!.openMeetingEditor(date); if(!result.ok)setError(result.error.message); }
    catch { setError('无法打开新增会议，请重试'); }
  }
  async function addTask(title:string) {
    const result=selection===null?await window.workdayMenubar!.addTask(title):await window.workdayMenubar!.addTask(title,selection);
    if(result.ok&&result.value.date===selected.current){localRevision.current++;setLocal(result.value);}
    return result;
  }
  async function updateTask(request:MenubarTaskUpdate){
    const result=await window.workdayMenubar!.updateTask(request);
    if(result.ok&&result.value.date===selected.current){localRevision.current++;setLocal(result.value);}
    return result;
  }
  return <WorkDayProvider appearance={resolvedTheme}><MenubarView recording={recording} snapshot={snapshot} selectedDate={selectedDate} holidayMarks={holidayMarks} weather={weather} onSelect={selectDate} now={now} loading={loading} error={error} onRetry={() => retry.current()} onOpen={() => void openToday()} onNewMeeting={openMeetingEditor} onAdd={addTask} onUpdate={updateTask} /></WorkDayProvider>;
}
