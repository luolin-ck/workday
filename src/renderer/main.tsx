import { Button, UnstyledButton } from '@mantine/core';
import '@mantine/core/styles.css';
import { useLocalStorage, useMediaQuery } from '@mantine/hooks';
import { useWindowAppearance, WorkDayProvider } from './shared/component-theme';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {ShotMenu} from './screenshots/ShotMenu';
import {ShotWindow} from './screenshots/ShotWindow';
import { QuickOpen } from './shared/QuickOpen';
import { ShortcutProvider } from './shared/ShortcutProvider';
import type { QuickResult } from './shared/quick-results';
import { pages, pageLinks } from './shared/navigation';
import { requestCompose } from './shared/compose-intent';
import { batchRefresh, mergeTasks } from './shared/task-sync';
import type { AppState, Knowledge, LocalMeeting, Task, WeatherPreference } from '../shared/types';
import { RuntimeContext, Hint, localDate, type Page, type SettingsTarget } from './shared/ui';
import { createRuntimeCall, createSystemReporter } from './shared/feedback';
import { Calendar, DayTasks, TodaySummary } from './calendar/calendar';
import { MeetingProvider, MeetingTitlebar } from './meetings/MeetingProvider';
import { MeetingEditor } from './meetings/MeetingEditor';
import { HolidayGreeting } from './calendar/HolidayGreeting';
import { Chat } from './chat/chat';
import { Projects } from './projects/projects';
import { ProjectSidebar } from './projects/ProjectSidebar';
import { KnowledgePage } from './knowledge/knowledge';
import { Settings } from './settings/settings';
import { UsageGuide } from './settings/UsageGuide';
import { claimGuide, examples, guideStep, type GuideSetup, type GuideTrack } from './settings/usage-guide';
import { Schedules } from './calendar/schedules';
import { PluginsPage } from './plugin/plugins';
import { HarnessPage } from './harness/HarnessPage';
import { Icon } from './shared/icons';
import { defaultAppearance, readAppearance, saveAppearance, type AppearancePatch } from './shared/appearance';
import { createAppearanceStorage } from './shared/appearance-storage';
import { readWeatherPreference, saveWeatherPreference } from './weather/weather-preference';
import { useMeetings } from './calendar/use-meetings';
import { MenubarApp } from './calendar/menubar';
import { WorkDayMark } from './shared/workday-mark';
import { DesktopAccess } from './shared/DesktopAccess';
import { AppUpdates } from './shared/UpdateMenu';
import './style.css';
import './meetings/meetings.css';
const navigation = pages.filter(item => item !== '设置');

function App() {
  const [state, setState] = useState<AppState | null>(null);
  const [{page, jump, initialId}, navigate] = useState<{page: Page; jump: number; initialId?: string}>({page:'Home', jump:0});
  const narrowNav = useMediaQuery('(max-width: 1160px)', undefined, { getInitialValueInEffect:false });
  const [wideCollapsed, setWideCollapsed] = useLocalStorage<boolean>({
    key: 'workday.navigation-collapsed', defaultValue: false, getInitialValueInEffect: false,
    deserialize: value => value === 'true'
  });
  // Expanding a narrow window must not overwrite the preferred wide layout.
  const [narrowExpanded, setNarrowExpanded] = useState(false);
  useEffect(() => { if (!narrowNav) setNarrowExpanded(false); }, [narrowNav]);
  const navCollapsed = narrowNav ? !narrowExpanded : wideCollapsed;
  const navAction = navCollapsed ? '展开侧栏' : '收起侧栏';
  function toggleNav() {
    if (narrowNav) setNarrowExpanded(!narrowExpanded);
    else setWideCollapsed(!wideCollapsed);
  }
  const narrow = useMediaQuery('(max-width: 970px)', undefined, { getInitialValueInEffect:false });
  const [monthExpanded, setMonthExpanded] = useState(false);
  const weekView = narrow && !monthExpanded;
  const [selectedDate, setSelectedDate] = useState(localDate());
  const [calendarMonth, setCalendarMonth] = useState(() => new Date(`${localDate()}T12:00:00`));
  function toggleMonth() {
    if (weekView) setCalendarMonth(new Date(selectedDate + 'T12:00:00'));
    setMonthExpanded(!monthExpanded);
  }
  const [meetingEditor, setMeetingEditor] = useState<{date:string; meeting?:LocalMeeting} | null>(null);
  function openMeetingEditor(date:string, meeting?:LocalMeeting) {
    setMeetingEditor(current => current ?? {date, meeting});
  }
  const newMeetingFromMenu = useEffectEvent((date:string) => {
    if (meetingEditor) return;
    openDay(date);
    openMeetingEditor(date);
  });
  useEffect(() => {
    // Register both destinations before onNavigateToday signals that this window is ready.
    const offMeeting = window.workday?.onNewMeeting?.(newMeetingFromMenu);
    const offToday = window.workday?.onNavigateToday?.(() => openDay(localDate()));
    return () => { offMeeting?.(); offToday?.(); };
  }, []);
  const [newChatProjectId, setNewChatProjectId] = useState<string | null>(null);
  const [projectId, setProjectId] = useState<string | null>(null);
  const [chatId, setChatId] = useState<string | null>(null);
  const [sourceMessage, setSourceMessage] = useState<{ chatId: string; id: string } | null>(null);
  const [report] = useState(() => createSystemReporter(input => window.workday?.notify(input) ?? Promise.resolve(false)));
  const [appearance, setAppearance] = useState(defaultAppearance);
  const resolvedTheme = useWindowAppearance(appearance);
  const [appearanceReady, setAppearanceReady] = useState(false);
  const [appearanceBusy, setAppearanceBusy] = useState(false);
  const [appearanceStorage] = useState(createAppearanceStorage);
  const appearanceOwner = useRef({ value: appearance, ready: false, active: true, pending: 0, queue: Promise.resolve() });
  useEffect(() => {
    const owner = appearanceOwner.current; owner.active = true;
    void readAppearance(appearanceStorage, {
      getItem: key => window.localStorage.getItem(key),
      removeItem: key => window.localStorage.removeItem(key)
    }).then(({ appearance: restored, error }) => {
      if (!owner.active) return;
      owner.value = restored;
      owner.ready = true;
      setAppearance(restored); setAppearanceReady(true);
      if (error) report('外观设置未能恢复，请在设置中重新选择。');
    }).catch(() => { if (owner.active) { owner.ready = true; setAppearanceReady(true); report('外观设置未能恢复，请在设置中重新选择。'); } });
    return () => { owner.active = false; };
  }, [appearanceStorage]);
  const [weatherPreference, setWeatherPreference] = useState<WeatherPreference>(() => {
    try { return readWeatherPreference(window.localStorage); }
    catch { return { mode: 'auto' }; }
  });
  const [settingsTab, setSettingsTab] = useState<SettingsTarget>();
  const [guideOpen, setGuideOpen] = useState(false);
  const [setup, setSetup] = useState<GuideSetup>();
  useEffect(() => {
    if (!appearanceReady || !state?.releaseGuide) return;
    try {
      if (claimGuide(state, window.localStorage)) setGuideOpen(true);
    } catch { /* With storage disabled, prefer manual access over a recurring startup dialog. */ }
  }, [appearanceReady, state?.appVersion, state?.releaseGuide]);
  const [startError, setStartError] = useState('');
  const sequence = useRef(0);
  const stateRef = useRef(state);
  stateRef.current = state;
  function changeAppearance(patch: AppearancePatch): Promise<void> {
    const owner = appearanceOwner.current;
    if (!owner.ready) return Promise.reject(new Error('外观设置正在载入，请稍候'));
    owner.pending++; setAppearanceBusy(true);
    const commit = owner.queue.then(async () => {
      const next = { ...owner.value, ...patch };
      await saveAppearance(appearanceStorage, next);
      if (!owner.active) return;
      owner.value = next;
      setAppearance(next);
    });
    owner.queue = commit.catch(() => {});
    return commit.finally(() => { owner.pending--; if (owner.active) setAppearanceBusy(owner.pending > 0); });
  }
  function changeWeatherPreference(next: WeatherPreference) {
    saveWeatherPreference(window.localStorage, next);
    setWeatherPreference(next);
  }
  // A patch can arrive while an earlier state.get is in flight.
  const pendingRows = useRef(new Map<string,Task>());
  const reading = useRef(false);
  function updateTasks(tasks:Task[]) {
    if(reading.current)for(const task of tasks){
      if((pendingRows.current.get(task.id)?.version??-1)<task.version)pendingRows.current.set(task.id,task);
    }
    setState(current=>{
      if(!current)return current;
      const rows=mergeTasks(current.tasks,tasks);
      return rows===current.tasks?current:{...current,tasks:rows};
    });
  }
  const [refresh] = useState(()=>batchRefresh(async()=>{
    const request = ++sequence.current;
    reading.current=true;
    try{
      const result = await window.workday.call('state.get', {});
      if (!result.ok) throw new Error(result.error.message);
      if(request===sequence.current){
        const tasks=mergeTasks(result.value.tasks,[...pendingRows.current.values()]);
        setState({...result.value,tasks});
      }
    }finally{
      if(request===sequence.current){reading.current=false;pendingRows.current.clear();}
    }
  }));
  const call = useMemo(() => createRuntimeCall(window.workday, refresh, report,updateTasks), [report,refresh]);
  const meetings = useMeetings(weekView ? selectedDate : localDate(calendarMonth), Boolean(state) && page === 'Home', call);
  useEffect(() => {
    if (!window.workday) {
      setStartError('未检测到桌面桥接。请通过 Electron 启动 WorkDay。');
      return;
    }
    void refresh().catch(e => setStartError(e.message));
    return window.workday.subscribe(event => {
      if(event.type==='stateChanged'&&event.meetings){void meetings.refresh();return;}
      if(event.type==='stateChanged'&&event.tasks){updateTasks(event.tasks);return;}
      if (event.type === 'stateChanged')
        void refresh().catch(() => report('界面刷新失败，请稍后重试。'));
    });
  }, []);
  function quickOpen(item:QuickResult) {
    switch(item.kind){
      case '项目': browseProject(item.id); break;
      case '聊天': openChat(item.id); break;
      case '事项': openDay(item.date,item.id); break;
      case '页面': go(item.id, undefined, {}); break;
      case '定时任务': go('定时任务', undefined, {id:item.id}); break;
    }
  }
  function go(next: Page, tab?: SettingsTarget, target?: {id?:string}) {
    setSetup(undefined);
    if (next === '设置') setSettingsTab(tab);
    // A second jump to the same result must reopen it even after going back to the list.
    navigate(current => ({page:next, jump:target ? current.jump+1 : current.jump, initialId:target?.id}));
  }
  function startGuide(track: GuideTrack) {
    if (!state) return;
    const step = guideStep(state, track);
    if (step === 'try') {
      go('Home');
      requestCompose({ home: true, projectId: newChatProjectId, conversationId: null }, { kind: 'example', text: examples[track] });
    } else {
      go('设置', step === 'default' ? 'defaults' : 'models');
      setSetup({ track, step });
    }
  }
  function openChat(id: string, knownProjectId?: string | null, messageId?: string) {
    setSourceMessage(messageId ? {chatId: id, id: messageId} : null);
    setChatId(id);
    const c = stateRef.current?.conversations.find(c => c.id === id);
    setProjectId(knownProjectId !== undefined ? knownProjectId : c?.projectId ?? null);
    go('项目');
  }
  function browseProject(id: string | null) {
    setSourceMessage(null);
    setProjectId(id);
    setChatId(null);
    go('项目');
  }
  const [focusDay,setFocusDay]=useState<{id:string}|null>(null);
  function openDay(date:string,taskId?:string){
    setSelectedDate(date);setCalendarMonth(new Date(date+'T12:00:00'));
    setFocusDay(taskId?{id:taskId}:null);
    go('Home');
  }
  useEffect(()=>{
    if(!focusDay||page!=='Home')return;
    const row=document.querySelector<HTMLElement>('.task-row[data-task-id="'+CSS.escape(focusDay.id)+'"]');
    if(!row)return;
    row.scrollIntoView({block:'nearest'});
    row.dataset.quickResult='true';
    row.querySelector<HTMLInputElement>('.task-title input')?.focus({preventScroll:true});
    const timer=setTimeout(()=>setFocusDay(null),1800);
    return ()=>{clearTimeout(timer);delete row.dataset.quickResult;};
  },[focusDay,page,selectedDate]);
  function askTask(task:Task){
    setNewChatProjectId(task.projectId);
    requestCompose({home:true,projectId:task.projectId,conversationId:null},{kind:'task',task});
    go('Home');
  }
  if (!state)
    return <WorkDayProvider appearance={resolvedTheme}><div className="startup">
      <WorkDayMark className="brand-mark" />
      <h1>
        WorkDay
      </h1>
      <p>
        {startError || '正在打开你的工作台…'}
      </p>
      {startError && <Button type="button" onClick={() => {
        setStartError('');
        void refresh().catch(e => setStartError(e.message));
      }}>
        重试
      </Button>}
    </div></WorkDayProvider>;
  const conversationPage = page === 'Home' || page === '项目';
  const activeConversation = state.conversations.find(chat => chat.id === chatId);
  const chatForReference=activeConversation&&!activeConversation.componentMode&&!activeConversation.activeRequestId&&!activeConversation.waitingRequestId&&!activeConversation.archived?activeConversation:undefined;
  function insertReference(knowledge:Knowledge){
    const target=chatForReference?.projectId===knowledge.projectId?chatForReference:undefined;
    if(target)openChat(target.id,knowledge.projectId);
    else browseProject(knowledge.projectId);
    requestCompose({home:false,projectId:knowledge.projectId,conversationId:target?.id??null},{kind:'knowledge',knowledge});
  }
  const currentProjectId = activeConversation ? activeConversation.projectId : projectId;
  function navButton(item: Page) {
    const { title = item, icon } = pageLinks[item];
    return <Hint key={item} label={title} position="right">
      <UnstyledButton type="button" aria-label={item === 'Home' ? item : title} aria-current={page === item ? 'page' : undefined}
        data-section-start={item === '知识库' || undefined}
        className={item === '设置' ? 'settings-nav' : undefined} onClick={() => go(item)}>
        <Icon name={icon} size="nav" /><span>{title}</span>
      </UnstyledButton>
    </Hint>;
  }
  return <WorkDayProvider appearance={resolvedTheme}><RuntimeContext.Provider value={{ state, call, refresh, report, go, openChat, browseProject, openDay, openMeetingEditor, askTask }}>
    <MeetingProvider page={page} date={selectedDate}><ShortcutProvider><div className={navCollapsed ? 'app-shell nav-collapsed' : 'app-shell'}>
      <AppUpdates currentVersion={state.appVersion} inSettings={page === '设置'}>
      <QuickOpen onOpen={quickOpen}>{show =>
        <header className="titlebar">
          <ShotMenu onQuickOpen={show}>
            <span className="wordmark"><WorkDayMark className="wordmark-logo" />WorkDay</span>
          </ShotMenu>
          <TodaySummary />
          <MeetingTitlebar />
          <DesktopAccess page={page} projectId={page==='Home'?newChatProjectId:currentProjectId} chatId={chatId} />
        </header>}
      </QuickOpen>
      <nav className="navigation" aria-label="全局导航">
        <div className="nav-items" id="nav-items">{navigation.map(navButton)}</div>
        <div className="nav-footer">
          {navButton('设置')}
          <Hint label={navAction} position="right">
            <UnstyledButton type="button" className="nav-toggle" aria-label={navAction}
              aria-expanded={!navCollapsed} aria-controls="nav-items" onClick={toggleNav}>
              <Icon name={navCollapsed ? 'panel-left-open' : 'panel-left-close'} size="nav" />
            </UnstyledButton>
          </Hint>
        </div>
      </nav>
      <main className={`workspace ${page === 'Home' ? 'home' : page === '项目' ? 'projects' : 'full'}`}>
        <div className="workspace-surface panel">
          <div className="workspace-content">
            {page === '项目' && <ProjectSidebar><Projects selected={currentProjectId} onSelect={browseProject} activeChat={chatId} /></ProjectSidebar>}
            <div className="primary-area" key={page} hidden={page === '项目'}>
              {page === 'Home' && <Calendar date={selectedDate} onDate={setSelectedDate}
                month={calendarMonth} onMonth={setCalendarMonth} weekView={weekView} onToggleMonth={narrow ? toggleMonth : undefined}
                meetings={meetings.result} meetingsLoading={meetings.loading} onMeetingsRefresh={meetings.refresh} />}

              {page === '知识库' && <KnowledgePage currentChat={chatForReference} onInsert={insertReference} />}

              {page === '设置' && <Settings appearance={appearance} appearanceDisabled={!appearanceReady || appearanceBusy} onAppearanceChange={changeAppearance} weatherPreference={weatherPreference} onWeatherChange={changeWeatherPreference} initialTab={settingsTab}
                onOpenGuide={() => setGuideOpen(true)} setup={setup} onGuideNext={startGuide} onGuideClose={() => setSetup(undefined)} />}

              {page === '定时任务' && <Schedules key={jump} initialScheduleId={initialId} />}

              {page === '插件' && <PluginsPage />}
              {page === '工作流' && <section className="page"><h1>工作流</h1><HarnessPage key={jump} projectId={currentProjectId} /></section>}
            </div>
            <aside className="conversation-column" hidden={!conversationPage}>
              <div className="daily-wrapper" hidden={page !== 'Home'}>
                <DayTasks date={selectedDate} weatherPreference={weatherPreference} meetings={meetings.result} meetingsLoading={meetings.loading} />
              </div>
              <Chat key={page === 'Home' ? 'home' : 'conversation'} conversationId={page === 'Home' ? null : chatId} projectVisible={page === '项目'}
                sourceMessageId={page === '项目' && sourceMessage?.chatId === chatId ? sourceMessage?.id : undefined}
                onSourceReached={() => setSourceMessage(null)} newProjectId={page === 'Home' ? newChatProjectId : currentProjectId}
                date={page === 'Home' ? selectedDate : null} newDate={page === 'Home' ? selectedDate : null} onProjectChange={page === 'Home' ? setNewChatProjectId : undefined} />
            </aside>
          </div>
        </div>
      </main>
      </AppUpdates>
      {appearanceReady && !guideOpen && !setup && <HolidayGreeting />}
      {guideOpen && <UsageGuide onClose={() => setGuideOpen(false)} onStart={startGuide} />}
    </div></ShortcutProvider>
      {meetingEditor && <MeetingEditor date={meetingEditor.date} meeting={meetingEditor.meeting} onClose={() => setMeetingEditor(null)} />}
    </MeetingProvider>
  </RuntimeContext.Provider></WorkDayProvider>;
}
createRoot(document.getElementById('root')!).render(window.workdayShot ? <ShotWindow/> : window.workdayMenubar ? <MenubarApp /> : <App />);
