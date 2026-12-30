import {describe,it,expect,vi} from 'vitest';
import {DateTime} from 'luxon';
import {menubarCalendar,popoverBounds,trustedMenubarSender} from '../src/main/calendar/menubar-data';
import type {Task,Meeting,MeetingsResult,MeetingsQuery,WeatherResult} from '../src/shared/types';
const task=(id:string,extra:Partial<Task>={}):Task=>({id,version:1,title:id,notes:'private notes',date:'2026-11-01',completed:false,completedDate:null,deletedAt:null,priority:'P2',projectId:'private-project',dueDate:null,createdAt:'2026-10-01T00:00:00Z',updatedAt:'2026-10-01T00:00:00Z',...extra});
const meeting=(id:string,start:string,end:string,extra:Partial<Meeting>={}):Meeting=>({id,title:id,start,end,allDay:false,startDate:null,endDate:null,...extra});
const result=(meetings:Meeting[]=[]):MeetingsResult=>({startDate:'2026-11-01',endDate:'2026-11-02',timezone:'America/New_York',status:'ready',message:null,meetings});
function todaySnapshot(tasks:()=>Task[],query:(input:MeetingsQuery)=>Promise<MeetingsResult>,now?:DateTime,date?:string){
 return menubarCalendar(tasks,query).snapshot(now,date);
}
describe('menu bar read-only today projection',()=>{
 it('selects completion dates, excludes deleted rows and exposes only display fields',async()=>{
  const data=await todaySnapshot(()=>[task('pending'),task('done',{completed:true,date:'2026-10-31',completedDate:'2026-11-01'}),task('old-done',{completed:true,completedDate:'2026-10-31'}),task('deleted',{deletedAt:'2026-11-01'})],async()=>result(),DateTime.fromISO('2026-11-01T12:00',{zone:'America/New_York'}));
  expect(data.tasks).toEqual([{id:'pending',title:'pending',priority:'P2',completed:false,version:1},{id:'done',title:'done',priority:'P2',completed:true,version:1}]);
  expect(JSON.stringify(data)).not.toContain('private');
 });
 it.each([['2026-03-08T00:30','2026-03-01','2026-04-12'],['2026-11-01T00:30','2026-11-01','2026-12-13']])('queries the visible calendar grid over DST at %s without requesting access',async(now,startDate,endDate)=>{
  const query=vi.fn(async()=>result());const date=DateTime.fromISO(now,{zone:'America/New_York'});
  await todaySnapshot(()=>[],query,date);
  expect(query).toHaveBeenCalledExactlyOnceWith({startDate,endDate,timezone:'America/New_York',requestAccess:false});
 });
 it('projects selected dates independently and marks schedules without exposing other dates’ contents',async()=>{
  const now=DateTime.fromISO('2026-11-05T12:00',{zone:'America/New_York'});
  const tasks=()=>[task('selected',{date:'2026-11-02'}),task('other-title',{date:'2026-11-06'}),task('deleted',{deletedAt:'x',date:'2026-11-09'}),task('done',{completed:true,completedDate:'2026-11-10'}),task('outside',{date:'2026-12-13'})];
  const rows=[meeting('cross','2026-11-01T23:30:00-05:00','2026-11-02T00:30:00-05:00'),meeting('other-meeting','2026-11-11T10:00:00-05:00','2026-11-11T11:00:00-05:00')];
  const data=await todaySnapshot(tasks,async()=>result(rows),now,'2026-11-02');
  expect(data).toMatchObject({date:'2026-11-02',now:now.toISO(),markerDates:['2026-11-01','2026-11-02','2026-11-06','2026-11-10','2026-11-11'],tasks:[{id:'selected'}],meetings:{items:[{id:'cross'}]}});
  expect(JSON.stringify(data)).not.toMatch(/other-title|other-meeting|outside|private-project/);
 });
 it('includes all-day and overlapping meetings, excludes midnight end, sorts and minimizes data',async()=>{
  const rows=[meeting('later','2026-11-01T14:00:00-05:00','2026-11-01T15:00:00-05:00'),meeting('overlap','2026-10-31T23:30:00-04:00','2026-11-01T00:30:00-04:00'),meeting('midnight','2026-10-31T23:00:00-04:00','2026-11-01T00:00:00-04:00'),meeting('all','2026-11-01T00:00:00Z','2026-11-02T00:00:00Z',{allDay:true,startDate:'2026-11-01',endDate:'2026-11-02'})];
  const data=await todaySnapshot(()=>[],async()=>result(rows),DateTime.fromISO('2026-11-01T12:00',{zone:'America/New_York'}));
  expect(data.meetings.items.map(m=>m.id)).toEqual(['all','overlap','later']);expect(data.meetings.items[0]).not.toHaveProperty('startDate');
 });
 it('preserves unavailable state without falling back to a permission request',async()=>{
  const query=vi.fn(async()=>({...result(),status:'denied' as const,message:'合成状态'}));
  expect((await todaySnapshot(()=>[],query)).meetings).toEqual({status:'denied',message:'合成状态',items:[]});expect(query).toHaveBeenCalledOnce();
 });
});
describe('menu bar native bounds and sender boundary',()=>{
 it.each([{x:0,y:24,width:1440,height:876},{x:-1440,y:-876,width:1440,height:876},{x:0,y:24,width:320,height:400}])('keeps both edge anchors inside display work area %j',area=>{
  for(const x of [area.x,area.x+area.width-20]){const bounds=popoverBounds({x,y:area.y-24,width:20,height:24},area);expect(bounds.x).toBeGreaterThanOrEqual(area.x);expect(bounds.y).toBeGreaterThanOrEqual(area.y);expect(bounds.x+bounds.width).toBeLessThanOrEqual(area.x+area.width);expect(bounds.y+bounds.height).toBeLessThanOrEqual(area.y+area.height);}
 });
 it('accepts only exact window identity, main frame and file URL',()=>{
  const url='file:///app/index.html',mainFrame={url},contents={mainFrame};
  expect(trustedMenubarSender(contents,{sender:contents,senderFrame:mainFrame},url)).toBe(true);
  expect(trustedMenubarSender(contents,{sender:{mainFrame},senderFrame:mainFrame},url)).toBe(false);
  expect(trustedMenubarSender(contents,{sender:contents,senderFrame:{url}},url)).toBe(false);
  expect(trustedMenubarSender(contents,{sender:contents,senderFrame:mainFrame},url+'#fake')).toBe(false);
  expect(trustedMenubarSender(null,{sender:null,senderFrame:mainFrame},url)).toBe(false);
 });
});

const native=vi.hoisted(()=>({handlers:new Map<string,any>(),windows:[] as any[],trays:[] as any[],point:{x:0,y:0}}));
vi.mock('electron',async()=>{
 const {EventEmitter}=await import('node:events');
 class Window extends EventEmitter {
  visible=false;destroyed=false;bounds:any;options:any;
  showInactive=vi.fn(()=>{this.visible=true});
  setContentProtection=vi.fn();
  getBounds(){return this.bounds}
  webContents=Object.assign(new EventEmitter(),{mainFrame:{url:'file:///app/index.html'},getURL:()=>this.webContents.mainFrame.url,send:vi.fn(),setWindowOpenHandler:vi.fn()});
  constructor(options:any){super();this.options=options;native.windows.push(this);}
  setAlwaysOnTop=vi.fn();
  setVisibleOnAllWorkspaces=vi.fn();setBounds(bounds:any){this.bounds=bounds;}
  isVisible(){return this.visible;}show(){this.visible=true;}hide(){if(this.visible){this.visible=false;this.emit('hide')}}focus(){}destroy(){this.destroyed=true;}
  async loadFile(){}
 }
 class Tray extends EventEmitter {destroyed=false;constructor(readonly icon:unknown){super();native.trays.push(this);}setImage=vi.fn();setToolTip=vi.fn();getBounds(){return{x:100,y:0,width:20,height:24};}destroy(){this.destroyed=true;}popUpContextMenu=vi.fn();}
 return {BrowserWindow:Window,Tray,Menu:{buildFromTemplate:(items:unknown)=>items},nativeImage:{createFromPath:()=>({setTemplateImage:vi.fn()}),createFromBitmap:()=>({setTemplateImage:vi.fn()})},screen:Object.assign(new EventEmitter(),{getCursorScreenPoint:()=>native.point,getDisplayMatching:()=>({workArea:{x:0,y:24,width:1440,height:876}})}),powerMonitor:new EventEmitter(),ipcMain:{handle:(name:string,fn:any)=>native.handlers.set(name,fn),removeHandler:(name:string)=>native.handlers.delete(name)}};
});
import {createMenubar} from '../src/main/calendar/menubar';
import {powerMonitor,screen} from 'electron';
import {AppError} from '../src/main/validation';
import * as dates from '../src/shared/dates';
it('previews only on recording hover, follows the pointer and restores the calendar without raising a window',async()=>{
 vi.useFakeTimers();
 const menu=createMenubar({weather:vi.fn(),holidays:vi.fn(),renderer:'/app/index.html',preload:'/app/menubar.js',icon:'/app/icon.png',tasks:()=>[],query:async()=>result(),openToday:vi.fn(),openMeetingEditor:vi.fn(),quit:vi.fn(),addTask:vi.fn(),saveTask:vi.fn()});
 const popup=native.windows.at(-1),tray=native.trays.at(-1);
 const state=(status:string)=>menu.meetingState({active:status?{id:'one',status,partial:''}:null,revision:1,records:[],detail:null} as any);
 try{
  native.point={x:110,y:11};
  tray.emit('mouse-enter');vi.advanceTimersByTime(700);expect(popup.visible).toBe(false);
  tray.emit('click');
  await native.handlers.get('workday:menubar:height')({sender:popup.webContents,senderFrame:popup.webContents.mainFrame},352);
  state('preparing');state('recording');
  expect(popup.visible).toBe(false);
  expect(tray.setImage).toHaveBeenCalled();
  const mark=tray.setImage.mock.calls.at(-1)[0];
  expect(mark).not.toBe(tray.icon);
  tray.emit('mouse-enter');vi.advanceTimersByTime(60);tray.emit('mouse-leave');vi.advanceTimersByTime(650);
  expect(popup.visible).toBe(false);
  tray.emit('mouse-enter');vi.advanceTimersByTime(400);
  expect(popup.showInactive).toHaveBeenCalledOnce();
  expect(popup.setContentProtection).toHaveBeenCalledWith(true);
  expect(popup.bounds).toMatchObject({width:620,height:352});
  expect(menu.previewVisible()).toBe(true);
  menu.meetingState({active:{status:'recording',partial:'正在说'},preview:[{speaker:'发言人 1',text:'刚才的话'}],records:[],detail:null,revision:2} as any);
  for(const event of ['lock-screen','suspend']){
   (powerMonitor as any).emit(event);
   expect(popup.visible).toBe(false);
   const latest=popup.webContents.send.mock.calls.at(-1)[1];
   expect(latest.preview).toBeUndefined();
   expect(latest.active.partial).toBe('');
   expect(vi.getTimerCount()).toBe(0);
   tray.emit('mouse-enter');vi.advanceTimersByTime(400);
  }
  popup.hide();expect(vi.getTimerCount()).toBe(0);
  // macOS can deliver the previous hide event after the next mouse-enter.
  tray.emit('mouse-enter');vi.advanceTimersByTime(170);
  popup.emit('hide');vi.advanceTimersByTime(230);
  expect(menu.previewVisible()).toBe(true);
  tray.emit('mouse-leave');native.point={x:140,y:90};vi.advanceTimersByTime(650);
  expect(popup.visible).toBe(true);
  state('paused');expect(tray.setImage.mock.calls.at(-1)[0]).not.toBe(mark);
  native.point={x:840,y:620};vi.advanceTimersByTime(600);expect(popup.visible).toBe(false);
  native.point={x:110,y:11};tray.emit('mouse-enter');vi.advanceTimersByTime(400);
  state('finishing');
  expect(popup.visible).toBe(false);
  expect(tray.setImage).toHaveBeenLastCalledWith(tray.icon);
  expect(menu.previewVisible()).toBe(false);
  state('');tray.emit('click');
  expect(popup.bounds).toMatchObject({width:620,height:352});
  expect(popup.visible).toBe(true);
  state('recording');tray.emit('mouse-enter');state('');vi.advanceTimersByTime(500);
  expect(popup.visible).toBe(false);
 }finally{menu.dispose();native.point={x:0,y:0};vi.useRealTimers()}
});
it('opens a single screenshot action from the macOS status item',()=>{
 const screenshot=vi.fn();
 const menu=createMenubar({screenshot,weather:vi.fn(),holidays:vi.fn(),renderer:'/app/index.html',preload:'/app/menubar.js',icon:'/app/icon.png',tasks:()=>[],query:async()=>result(),addTask:vi.fn(),saveTask:vi.fn(),openToday:vi.fn(),openMeetingEditor:vi.fn(),quit:vi.fn()});
 try{
  const tray=native.trays.at(-1);
  tray.emit('right-click');
  const entries=tray.popUpContextMenu.mock.calls[0][0].filter((item:{label?:string})=>item.label?.includes('截图'));
  expect(entries).toEqual([{label:'截图',click:expect.any(Function)}]);
  entries[0].click();
  expect(screenshot).toHaveBeenCalledExactlyOnceWith();
 }finally{menu.dispose();}
});
it('queries weather for the selected day and validated city without blocking the agenda',async()=>{
 const city={name:'杭州',country:'中国',region:'浙江',latitude:30.25,longitude:120.17,timezone:'Asia/Shanghai'};
 const date='2026-12-09',day={date,code:2,temperatureMin:1,temperatureMax:10};
 const forecast:WeatherResult={status:'ready',location:city,day,message:null};
 let finish!:(value:WeatherResult)=>void;
 const weather=vi.fn(async(_input:unknown)=>new Promise<WeatherResult>(resolve=>{finish=resolve;}));
 const menu=createMenubar({weather,holidays:vi.fn(),renderer:'/app/index.html',preload:'/app/menubar.js',icon:'/app/icon.png',tasks:()=>[],query:async()=>result(),addTask:vi.fn(),saveTask:vi.fn(),openToday:vi.fn(),openMeetingEditor:vi.fn(),quit:vi.fn()});
 const popup=native.windows.at(-1),trusted={sender:popup.webContents,senderFrame:popup.webContents.mainFrame};
 try{
  const read=native.handlers.get('workday:menubar:weather');expect(read).toBeTypeOf('function');
  expect(await read({...trusted,senderFrame:{}},date,city)).toMatchObject({ok:false,error:{code:'ORIGIN'}});
  for(const args of [[date],[date,null,true],['2026-02-30',null],[date,{...city,latitude:91}],[date,{...city,timezone:'bad'}],[date,{...city,url:'https://example.test'}]])expect(await read(trusted,...args)).toMatchObject({ok:false,error:{code:'INVALID'}});
  expect(weather).not.toHaveBeenCalled();
  const pending=read(trusted,date,{...city,name:' 杭州 '});
  expect(weather).toHaveBeenCalledExactlyOnceWith({date,location:city});
  expect((await native.handlers.get('workday:menubar:day')(trusted,date)).ok).toBe(true);
  expect((await native.handlers.get('workday:menubar:today')(trusted)).ok).toBe(true);
  finish(forecast);expect(await pending).toEqual({ok:true,value:forecast});
  const unavailable:WeatherResult={status:'unavailable',location:city,day:null,message:'所选日期暂无可用天气'};
  const auto=read(trusted,'2025-01-01',null);
  expect(weather).toHaveBeenLastCalledWith({date:'2025-01-01',location:null});
  finish(unavailable);expect(await auto).toEqual({ok:true,value:unavailable});
  weather.mockRejectedValueOnce(new Error('private fetch detail'));
  const failed=await read(trusted,date,null);expect(failed.ok).toBe(false);expect(JSON.stringify(failed)).not.toContain('private fetch detail');
 }finally{menu.dispose();}
 expect(native.handlers.has('workday:menubar:weather')).toBe(false);
});
it('loads official holiday marks through a year-only IPC while agenda reads stay available',async()=>{
 const days=[{date:'2026-01-01',name:'元旦',kind:'rest'},{date:'2026-01-04',name:'元旦',kind:'work'}];
 const yearData={year:2026,sourceTitle:'private metadata',sourceUrl:'private-url',queriedAt:'private-timestamp',days:[
  {...days[0],extra:'private field'},days[1],{...days[1],date:'2026-02-30'},{...days[1],date:'2027-01-04'},{...days[1],kind:'invalid'}
 ]};
 let finish!:(result:any)=>void;
 const holidays=vi.fn(async(_year:number):Promise<any>=>new Promise(resolve=>{finish=resolve;}));
 const menu=createMenubar({weather:vi.fn(),renderer:'/app/index.html',preload:'/app/menubar.js',icon:'/app/icon.png',tasks:()=>[],query:async()=>result(),holidays,addTask:vi.fn(),saveTask:vi.fn(),openToday:vi.fn(),openMeetingEditor:vi.fn(),quit:vi.fn()});
 const popup=native.windows.at(-1),trusted={sender:popup.webContents,senderFrame:popup.webContents.mainFrame};
 try{
  const read=native.handlers.get('workday:menubar:holidays');expect(read).toBeTypeOf('function');
  expect(await read({...trusted,senderFrame:{}},2026)).toMatchObject({ok:false,error:{code:'ORIGIN'}});
  for(const args of [[],['2026'],[1999],[2101],[2026.1],[2026,true],[{year:2026,refresh:true}]])expect(await read(trusted,...args)).toMatchObject({ok:false,error:{code:'INVALID'}});
  expect(holidays).not.toHaveBeenCalled();
  const pending=read(trusted,2026);
  expect((await native.handlers.get('workday:menubar:day')(trusted,'2026-01-04')).ok).toBe(true);
  expect((await native.handlers.get('workday:menubar:today')(trusted)).ok).toBe(true);
  expect(holidays).toHaveBeenCalledExactlyOnceWith(2026);
  finish({year:2026,status:'cached',data:yearData,message:null});expect(await pending).toEqual({ok:true,value:days});
  holidays.mockResolvedValueOnce({year:2026,status:'error',data:yearData,message:'private error'});
  expect(await read(trusted,2026)).toEqual({ok:true,value:days});
  holidays.mockResolvedValueOnce({year:2100,status:'not-found',data:null,message:null});
  expect(await read(trusted,2100)).toEqual({ok:true,value:[]});
  holidays.mockResolvedValueOnce({year:2000,status:'error',data:null,message:'private error'});
  const failed=await read(trusted,2000);expect(failed).toMatchObject({ok:false,error:{code:'HOLIDAY_QUERY'}});expect(JSON.stringify(failed)).not.toContain('private error');
 }finally{menu.dispose();}
 expect(native.handlers.has('workday:menubar:holidays')).toBe(false);
});
describe('menu bar selected-day IPC',()=>{
 it('shares native month reads until invalidation and immediately retries an unavailable calendar',async()=>{
  const groupMeetings=vi.spyOn(dates,'calendarMeetings');
  let resolve!:(value:MeetingsResult)=>void;
  const query=vi.fn(async()=>new Promise<MeetingsResult>(done=>{resolve=done;}));
  const menu=createMenubar({weather:vi.fn(),holidays:vi.fn(),renderer:'/app/index.html',preload:'/app/menubar.js',icon:'/app/icon.png',tasks:()=>[],query,addTask:vi.fn(),saveTask:vi.fn(),openToday:vi.fn(),openMeetingEditor:vi.fn(),quit:vi.fn()});
  const popup=native.windows.at(-1),trusted={sender:popup.webContents,senderFrame:popup.webContents.mainFrame},day=native.handlers.get('workday:menubar:day');
  try{
   const first=day(trusted,'2026-11-02'),second=day(trusted,'2026-11-03');expect(query).toHaveBeenCalledTimes(1);
   resolve(result());expect((await first).value.date).toBe('2026-11-02');expect((await second).value.date).toBe('2026-11-03');
   expect((await day(trusted,'2026-11-04')).ok).toBe(true);expect(query).toHaveBeenCalledTimes(1);
   expect(groupMeetings).toHaveBeenCalledTimes(1);
   menu.invalidate();
   const invalidated=day(trusted,'2026-11-04');expect(query).toHaveBeenCalledTimes(2);
   resolve({...result(),status:'denied'});expect((await invalidated).value.meetings.status).toBe('denied');
   const retry=day(trusted,'2026-11-04');expect(query).toHaveBeenCalledTimes(3);
   resolve(result());await retry;
   vi.spyOn(Date,'now').mockReturnValue(Date.now()+60_001);
   const expired=day(trusted,'2026-11-04');expect(query).toHaveBeenCalledTimes(4);
   resolve(result());await expired;
  }finally{vi.restoreAllMocks();menu.dispose();}
 });
 it('keeps overlapping day reads scoped, handles completion order, and writes to the requested date',async()=>{
  const days=['2026-10-31','2026-11-02'],id='11111111-1111-4111-8111-111111111111';
  let stored=task(id,{date:days[0]});
  const finish:Array<()=>void>=[],query=vi.fn(async()=>{await new Promise<void>(resolve=>finish.push(resolve));return result();});
  const addTask=vi.fn(),saveTask=vi.fn(async(p:any)=>stored={...stored,...p,version:stored.version+1});
  const menu=createMenubar({weather:vi.fn(),holidays:vi.fn(),renderer:'/app/index.html',preload:'/app/menubar.js',icon:'/app/icon.png',tasks:()=>[stored],query,addTask,saveTask,openToday:vi.fn(),openMeetingEditor:vi.fn(),quit:vi.fn()});
  const popup=native.windows.at(-1),trusted={sender:popup.webContents,senderFrame:popup.webContents.mainFrame};
  try{
   const day=native.handlers.get('workday:menubar:day'),add=native.handlers.get('workday:menubar:add-task'),update=native.handlers.get('workday:menubar:update-task');
   expect(day).toBeTypeOf('function');
   for(const args of [[],['2026-02-30'],[{requestAccess:true}],[days[0],days[1]]])expect(await day(trusted,...args)).toMatchObject({ok:false,error:{code:'INVALID'}});
   expect(await day({...trusted,senderFrame:{}},days[0])).toMatchObject({ok:false,error:{code:'ORIGIN'}});
   expect(query).not.toHaveBeenCalled();
   const first=day(trusted,days[0]),second=day(trusted,days[1]);
   finish[1]();expect(await second).toMatchObject({ok:true,value:{date:days[1],tasks:[]}});
   finish[0]();expect(await first).toMatchObject({ok:true,value:{date:days[0],tasks:[{id}]}});
   expect(await add(trusted,'new','2026-02-30')).toMatchObject({ok:false,error:{code:'INVALID'}});
   expect(await add(trusted,'  new  ',days[1])).toMatchObject({ok:true,value:{date:days[1],tasks:[]}});expect(addTask).toHaveBeenCalledExactlyOnceWith('new',days[1]);
   expect(await update(trusted,{id,expectedVersion:1,priority:'P0',date:days[1]})).toMatchObject({ok:false,error:{code:'CONFLICT'}});
   expect(await update(trusted,{id,expectedVersion:1,priority:'P0',date:days[0]})).toMatchObject({ok:true,value:{date:days[0],tasks:[{id,priority:'P0'}]}});
  }finally{menu.dispose();}
 });
 it('resizes only its trusted panel and clamps the requested height at both edges of the display',async()=>{
  const menu=createMenubar({weather:vi.fn(),holidays:vi.fn(),renderer:'/app/index.html',preload:'/app/menubar.js',icon:'/app/icon.png',tasks:()=>[],query:async()=>result(),addTask:vi.fn(),saveTask:vi.fn(),openToday:vi.fn(),openMeetingEditor:vi.fn(),quit:vi.fn()});
  const popup=native.windows.at(-1),tray=native.trays.at(-1),trusted={sender:popup.webContents,senderFrame:popup.webContents.mainFrame};
  try{
   const resize=native.handlers.get('workday:menubar:height');expect(resize).toBeTypeOf('function');
   tray.emit('click');
   expect(await resize({...trusted,sender:{}},300)).toMatchObject({ok:false,error:{code:'ORIGIN'}});
   for(const args of [[0],[Infinity],[NaN],[-10],['300'],[300,300],[]])expect(await resize(trusted,...args)).toMatchObject({ok:false,error:{code:'INVALID'}});
   expect(await resize(trusted,361.4)).toEqual({ok:true,value:true});expect(popup.bounds).toMatchObject({height:362,width:620,y:30});
   expect(await resize(trusted,1e8)).toEqual({ok:true,value:true});expect(popup.bounds.y).toBe(30);expect(popup.bounds.y+popup.bounds.height).toBeLessThanOrEqual(900);
   expect(await resize(trusted,384)).toEqual({ok:true,value:true});popup.emit('close',{preventDefault(){}});tray.emit('click');expect(popup.bounds.height).toBe(384);
  }finally{menu.dispose();}
 });
});
it('only creates a task through a validated, single-flight popup title request',async()=>{
 let finish:()=>void=()=>{};
 const addTask=vi.fn(()=>new Promise<void>(resolve=>{finish=resolve;}));
 const menu=createMenubar({weather:vi.fn(),holidays:vi.fn(),renderer:'/app/index.html',preload:'/app/menubar.js',icon:'/app/icon.png',tasks:()=>[],query:async()=>result(),addTask,openToday:vi.fn(),openMeetingEditor:vi.fn(),saveTask:vi.fn(),quit:vi.fn()});
 const popup=native.windows.at(-1),trusted={sender:popup.webContents,senderFrame:popup.webContents.mainFrame};
 try{
  const handler=native.handlers.get('workday:menubar:add-task');expect(handler).toBeTypeOf('function');
  for(const args of [[],[''],['  '],['x'.repeat(301)],[{}],['title','extra']])expect((await handler(trusted,...args)).ok).toBe(false);
  for(const event of [{...trusted,sender:{}},{...trusted,senderFrame:{url:'file:///app/index.html'}}])expect((await handler(event,'title')).ok).toBe(false);
  popup.webContents.mainFrame.url='file:///elsewhere.html';expect((await handler(trusted,'title')).ok).toBe(false);popup.webContents.mainFrame.url='file:///app/index.html';
  expect(addTask).not.toHaveBeenCalled();
  const first=handler(trusted,'  新事项  ');expect(addTask).toHaveBeenCalledExactlyOnceWith('新事项',DateTime.local().toISODate());
  expect(await handler(trusted,'新事项')).toMatchObject({ok:false,error:{code:'BUSY'}});
  finish();expect(await first).toMatchObject({ok:true,value:{date:DateTime.local().toISODate(),tasks:[]}});
  addTask.mockRejectedValueOnce(new AppError('INVALID','事项标题不能为空'));
  expect(await handler(trusted,'second')).toEqual({ok:false,error:{code:'INVALID',message:'事项标题不能为空'}});
  addTask.mockRejectedValueOnce(new Error('/private/token'));
  const unknown=await handler(trusted,'third');expect(unknown.ok).toBe(false);expect(JSON.stringify(unknown)).not.toContain('/private/token');
  addTask.mockResolvedValueOnce();expect(await handler(trusted,'fourth')).toMatchObject({ok:true,value:{date:DateTime.local().toISODate(),tasks:[]}});
 }finally{menu.dispose();}
 expect(native.handlers.has('workday:menubar:add-task')).toBe(false);
});
it('opens the main meeting editor only for a validated date from the menu bar',async()=>{
 const openMeetingEditor=vi.fn(),query=vi.fn(async()=>result());
 const menu=createMenubar({weather:vi.fn(),holidays:vi.fn(),renderer:'/app/index.html',preload:'/app/menubar.js',icon:'/app/icon.png',
  tasks:()=>[],query,addTask:vi.fn(),saveTask:vi.fn(),openToday:vi.fn(),openMeetingEditor,quit:vi.fn()});
 const popup=native.windows.at(-1),trusted={sender:popup.webContents,senderFrame:popup.webContents.mainFrame};
 const handler=native.handlers.get('workday:menubar:new-meeting');
 try{
  native.trays.at(-1).emit('click');
  expect(handler).toBeTypeOf('function');
  for(const event of [{...trusted,sender:{}},{...trusted,senderFrame:{url:trusted.senderFrame.url}}]){
   expect(await handler(event,'2026-11-10')).toMatchObject({ok:false,error:{code:'ORIGIN'}});
  }
  for(const args of [[],['2026-02-30'],[{date:'2026-11-10'}],['2026-11-10',{record:true}]]){
   expect(await handler(trusted,...args)).toMatchObject({ok:false,error:{code:'INVALID'}});
  }
  expect(openMeetingEditor).not.toHaveBeenCalled();
  expect(popup.visible).toBe(true);
  expect(await handler(trusted,'2026-11-10')).toEqual({ok:true,value:true});
  expect(openMeetingEditor).toHaveBeenCalledExactlyOnceWith('2026-11-10');
  expect(popup.visible).toBe(false);
  expect(query).not.toHaveBeenCalled();
 }finally{menu.dispose();}
 expect(native.handlers.has('workday:menubar:new-meeting')).toBe(false);
});
it('guards every actual popup IPC handler and removes handlers/listeners on disposal',async()=>{
 const query=vi.fn(async(_input:MeetingsQuery)=>result()),openToday=vi.fn();const menu=createMenubar({weather:vi.fn(),holidays:vi.fn(),renderer:'/app/index.html',preload:'/app/menubar.js',icon:'/app/icon.png',tasks:()=>[task('sample')],query,addTask:async()=>{},openToday,openMeetingEditor:vi.fn(),saveTask:vi.fn(),quit:vi.fn()});
 const popup=native.windows.at(-1),trusted={sender:popup.webContents,senderFrame:popup.webContents.mainFrame};
 try{
  expect(popup.options.webPreferences).toEqual({preload:'/app/menubar.js',contextIsolation:true,nodeIntegration:false,sandbox:true});
  expect(popup.options.paintWhenInitiallyHidden).toBe(false);
  for(const name of ['workday:menubar:today','workday:menubar:open','workday:menubar:hide']){
   const handler=native.handlers.get(name);
   for(const event of [{...trusted,sender:{}},{...trusted,senderFrame:{url:'file:///app/index.html'}}])expect((await handler(event)).ok).toBe(false);
   expect((await handler(trusted,{requestAccess:true})).ok).toBe(false);
   popup.webContents.mainFrame.url='file:///elsewhere.html';expect((await handler(trusted)).ok).toBe(false);popup.webContents.mainFrame.url='file:///app/index.html';
  }
  expect(query).not.toHaveBeenCalled();expect(openToday).not.toHaveBeenCalled();
  expect((await native.handlers.get('workday:menubar:today')(trusted)).ok).toBe(true);expect(query.mock.calls[0][0]).toMatchObject({requestAccess:false});
  expect((await native.handlers.get('workday:menubar:open')(trusted)).ok).toBe(true);expect(openToday).toHaveBeenCalledOnce();
 }finally{menu.dispose();}
 expect(native.handlers.size).toBe(0);expect(powerMonitor.listenerCount('resume')).toBe(0);expect(screen.listenerCount('display-metrics-changed')).toBe(0);expect(popup.destroyed).toBe(true);expect(native.trays.at(-1).destroyed).toBe(true);
});
it('does not reopen when tray click follows blur and sanitizes unexpected errors',async()=>{
 const menu=createMenubar({weather:vi.fn(),holidays:vi.fn(),renderer:'/app/index.html',preload:'/app/menubar.js',icon:'/app/icon.png',tasks:()=>[],query:async()=>{throw new Error('private/path/token');},openToday:vi.fn(),openMeetingEditor:vi.fn(),saveTask:vi.fn(),quit:vi.fn(),addTask:async()=>{}});
 const popup=native.windows.at(-1),tray=native.trays.at(-1);
 try{
  tray.emit('click');expect(popup.visible).toBe(true);
  native.point={x:110,y:12};popup.emit('blur');expect(popup.visible).toBe(false);tray.emit('click');expect(popup.visible).toBe(false);
  tray.emit('click');expect(popup.visible).toBe(true);
  const event={preventDefault:vi.fn()};popup.webContents.emit('before-input-event',event,{type:'keyDown',key:'Escape'});expect(event.preventDefault).not.toHaveBeenCalled();expect(popup.visible).toBe(true);
  const response=await native.handlers.get('workday:menubar:today')({sender:popup.webContents,senderFrame:popup.webContents.mainFrame});expect(response).toEqual({ok:false,error:{code:'FAILED',message:'无法读取今日安排，请重试'}});
 }finally{menu.dispose();native.point={x:0,y:0};}
});
it('opens the editable menu panel one level above normal apps and below floating input method windows',()=>{
 const menu=createMenubar({weather:vi.fn(),holidays:vi.fn(),renderer:'/app/index.html',preload:'/app/menubar.js',icon:'/app/icon.png',tasks:()=>[],query:async()=>result(),openToday:vi.fn(),openMeetingEditor:vi.fn(),saveTask:vi.fn(),quit:vi.fn(),addTask:vi.fn()});
 try{
  native.trays.at(-1).emit('click');
  const popup=native.windows.at(-1);
  expect(popup.visible).toBe(true);
  expect(popup.setAlwaysOnTop).toHaveBeenCalledExactlyOnceWith(true,'normal',1);
 }finally{menu.dispose();}
});
it('keeps the application in the Dock when enabling the menu panel across spaces',()=>{
 const menu=createMenubar({weather:vi.fn(),holidays:vi.fn(),renderer:'/app/index.html',preload:'/app/menubar.js',icon:'/app/icon.png',tasks:()=>[],query:async()=>result(),openToday:vi.fn(),openMeetingEditor:vi.fn(),saveTask:vi.fn(),quit:vi.fn(),addTask:async()=>{}});
 try{
  expect(native.windows.at(-1).setVisibleOnAllWorkspaces).toHaveBeenCalledExactlyOnceWith(true,{visibleOnFullScreen:true,skipTransformProcessType:true});
 }finally{menu.dispose();}
});
it('hides a native popup close request so the tray can open it again',()=>{
 const menu=createMenubar({weather:vi.fn(),holidays:vi.fn(),renderer:'/app/index.html',preload:'/app/menubar.js',icon:'/app/icon.png',tasks:()=>[],query:async()=>result(),openToday:vi.fn(),openMeetingEditor:vi.fn(),saveTask:vi.fn(),quit:vi.fn(),addTask:async()=>{}});
 const popup=native.windows.at(-1),tray=native.trays.at(-1),event={preventDefault:vi.fn()};
 try{tray.emit('click');popup.emit('close',event);expect(event.preventDefault).toHaveBeenCalled();expect(popup.visible).toBe(false);tray.emit('click');expect(popup.visible).toBe(true);}finally{menu.dispose();}
});
it('preload exposes only the narrow menu capabilities and strips Electron event payloads',async()=>{
 const fs=await import('node:fs'),vm=await import('node:vm'),{stripTypeScriptTypes}=await import('node:module');
 const script=stripTypeScriptTypes(fs.readFileSync('src/preload/menubar.ts','utf8')).replace("import {contextBridge,ipcRenderer} from 'electron';","const {contextBridge,ipcRenderer}=require('electron');");
 let bridge:any,callback:any;const invoke=vi.fn(),removeListener=vi.fn();
 vm.runInNewContext(script,{require:()=>({contextBridge:{exposeInMainWorld:(name:string,value:any)=>{expect(name).toBe('workdayMenubar');bridge=value;}},ipcRenderer:{invoke,on:(_name:string,fn:any)=>{callback=fn;},removeListener}})});
 expect(Object.keys(bridge).sort()).toEqual(['addTask','getDay','getHolidays','getTasks','getToday','getWeather','hide','meetings','openMeetingEditor','openToday','setHeight','subscribe','updateTask']);
 expect(Object.keys(bridge.meetings).sort()).toEqual(['command','subscribe']);
 bridge.getToday({requestAccess:true});bridge.openToday('unexpected');bridge.hide('unexpected');expect(invoke.mock.calls).toEqual([['workday:menubar:today'],['workday:menubar:open'],['workday:menubar:hide']]);
 bridge.updateTask({id:'task'},'ignored');expect(invoke.mock.calls.at(-1)).toEqual(['workday:menubar:update-task',{id:'task'}]);
 bridge.getDay('2026-11-13','ignored');expect(invoke.mock.calls.at(-1)).toEqual(['workday:menubar:day','2026-11-13']);
 bridge.getTasks('2026-11-13','ignored');expect(invoke.mock.calls.at(-1)).toEqual(['workday:menubar:tasks','2026-11-13']);
 bridge.getHolidays(2026,true);expect(invoke.mock.calls.at(-1)).toEqual(['workday:menubar:holidays',2026]);
 bridge.getWeather('2026-12-09',null,true);expect(invoke.mock.calls.at(-1)).toEqual(['workday:menubar:weather','2026-12-09',null]);
 bridge.setHeight(450,'ignored');expect(invoke.mock.calls.at(-1)).toEqual(['workday:menubar:height',450]);
 bridge.addTask('事项');expect(invoke.mock.calls.at(-1)).toEqual(['workday:menubar:add-task','事项']);
 bridge.addTask('事项','2026-11-13','ignored');expect(invoke.mock.calls.at(-1)).toEqual(['workday:menubar:add-task','事项','2026-11-13']);
 const listener=vi.fn(),unsubscribe=bridge.subscribe(listener);callback({sender:'private object'},'unexpected payload');expect(listener.mock.calls).toEqual([[]]);unsubscribe();expect(removeListener).toHaveBeenCalledWith('workday:menubar:invalidate',callback);
 bridge.openMeetingEditor('2026-11-10',{record:true});
 expect(invoke.mock.calls.at(-1)).toEqual(['workday:menubar:new-meeting','2026-11-10']);
 const row=meeting('m1','2026-11-10T10:00:00Z','2026-11-10T11:00:00Z');
 bridge.meetings.command({type:'show',meeting:row},'ignored');
 expect(invoke.mock.calls.at(-1)).toEqual(['workday:meeting-command',{type:'show',meeting:row}]);
 const update=vi.fn(),stop=bridge.meetings.subscribe(update);
 callback({sender:'private object'},{revision:4});
 expect(update.mock.calls).toEqual([[{revision:4}]]);
 stop();expect(removeListener).toHaveBeenCalledWith('workday:meeting-state',callback);
});
it('main preload registers navigation before advertising readiness',async()=>{
 const fs=await import('node:fs'),vm=await import('node:vm'),{stripTypeScriptTypes}=await import('node:module');
 const script=stripTypeScriptTypes(fs.readFileSync('src/preload/index.ts','utf8')).replace("import {contextBridge,ipcRenderer,webUtils} from 'electron';","const {contextBridge,ipcRenderer,webUtils}=require('electron');");
 let bridge:any,callback:any;const order:string[]=[],removeListener=vi.fn();
 vm.runInNewContext(script,{window:{addEventListener(){}},require:()=>({contextBridge:{exposeInMainWorld:(_name:string,value:any)=>{bridge=value;}},ipcRenderer:{on:(name:string,fn:any)=>{order.push(name);callback=fn;},send:(name:string)=>{order.push(name);callback({sender:'not exposed'});},removeListener}})});
 const listener=vi.fn(),unsubscribe=bridge.onNavigateToday(listener);expect(order).toEqual(['workday:navigate-today','workday:navigation-ready']);expect(listener.mock.calls).toEqual([[]]);unsubscribe();expect(removeListener).toHaveBeenCalledWith('workday:navigate-today',callback);
 const create=vi.fn(),stop=bridge.onNewMeeting(create);
 expect(order.at(-1)).toBe('workday:new-meeting');
 callback({sender:'private object'},'2026-11-10',{record:true});
 expect(create).toHaveBeenCalledExactlyOnceWith('2026-11-10');
 stop();expect(removeListener).toHaveBeenCalledWith('workday:new-meeting',callback);
 const show=vi.fn(),off=bridge.meetings.onOpen(show);
 expect(order.slice(-2)).toEqual(['workday:meeting-open','workday:meeting-ready']);
 const row=meeting('m1','2026-11-10T10:00:00Z','2026-11-10T11:00:00Z');
 callback({sender:'private object'},row);
 expect(show.mock.calls.at(-1)).toEqual([row]);
 off();expect(removeListener).toHaveBeenCalledWith('workday:meeting-open',callback);
});

import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {WorkDayProvider} from '../src/renderer/shared/component-theme';
import { MenubarView,watchMenuHolidays,watchMenuWeather } from '../src/renderer/calendar/menubar';
import { agendaListFade } from '../src/renderer/calendar/menubar-scroll';
import { saveWeatherPreference, WEATHER_KEY } from '../src/renderer/weather/weather-preference';
import type { HolidayMark,Result,WeatherLocation } from '../src/shared/types';
import type { MenubarSnapshot } from '../src/shared/menubar';
import { readFileSync } from 'node:fs';
import { getTheme, themeVariables } from '../src/renderer/shared/theme';

const snapshot: MenubarSnapshot = { date: '2026-11-09', timezone: 'Asia/Shanghai', now: '2026-11-09T10:15:00+08:00', tasks: [
  { id:'t1', version:1, title:'本周方案：核对布局与可访问性', priority:'P0', completed:false },
  { id:'t2', version:1, title:'已核对交付清单', priority:'P2', completed:true }
], meetings: {status:'ready',message:null,items:[
  {id:'m1',title:'方案评审',start:'2026-11-09T10:00:00+08:00',end:'2026-11-09T10:30:00+08:00',allDay:false},
  {id:'m2',title:'团队同步',start:'2026-11-09T09:00:00+08:00',end:'2026-11-09T09:30:00+08:00',allDay:false},
  {id:'m3',title:'专注日',start:'2026-11-09T00:00:00+08:00',end:'2026-11-10T00:00:00+08:00',allDay:true}
]}};
function render(patch: Record<string, unknown> = {}) { return renderToStaticMarkup(createElement(WorkDayProvider, {appearance:'mono',children:createElement(MenubarView, { snapshot, selectedDate:snapshot.date, onSelect:()=>{}, now:new Date(snapshot.now), loading:false, error:'', onRetry:()=>{}, onOpen:()=>{}, onNewMeeting:()=>{}, onAdd:async()=>({ok:true as const,value:{...snapshot,markerDates:[]}}),onUpdate:async()=>({ok:true as const,value:{...snapshot,markerDates:[]}}), ...patch })})); }
describe('menu bar month calendar',()=>{
  it('only offers recording on a meeting, never in the footer',()=>{
    const html=render();
    expect(html.match(/data-record-meeting="/g)).toHaveLength(3);
    expect(html).toContain('aria-label="录制 方案评审"');
    expect(render({snapshot:null})).not.toContain('录制临时会议');
    expect(html).not.toContain('录制临时会议');
    expect(render({snapshot:{...snapshot,meetings:{...snapshot.meetings,status:'denied'}}})).toContain('录制 方案评审');
  });
  it('offers meeting creation without any calendar or recording configuration',()=>{
    const html=render({snapshot:null,selectedDate:'2026-11-11'});
    const footer=html.slice(html.indexOf('<footer'),html.indexOf('</footer>'));
    expect(footer).toContain('aria-label="新增会议"');
    expect(footer).toContain('aria-haspopup="dialog"');
    expect(footer).not.toContain('录制');
  });
  it.each([
    ['preparing','取消准备'],['recording','暂停'],['paused','继续'],['interrupted','检查输入']
  ])('keeps %s controls accessible without exposing other meetings or tasks', (status,label)=>{
    const recording={active:{id:'active',title:'会议',durationMs:62000,status,device:'麦克风',level:0.3,partial:'隐私内容'}};
    const html=render({snapshot:null,recording});
    expect(html).toContain('aria-label="'+label+'"');
    if (status!=='preparing') expect(html).toContain('aria-label="结束"');
    expect(html.includes('隐私内容')).toBe(status==='recording');
    expect(html).not.toContain('录制临时会议');
    expect(render({recording})).not.toMatch(/data-record-meeting=|方案评审|本周方案|data-task-id=/);
  });
  it('reads the shared city on first open, follows settings, and drops superseded or hidden weather replies',async()=>{
    const city:WeatherLocation={name:'示例城',country:'中国',latitude:30,longitude:120,timezone:'Asia/Shanghai'};
    const memory=new Map<string,string>();
    const localStorage={getItem:(k:string)=>memory.get(k)??null,setItem:(k:string,v:string)=>{memory.set(k,v);}};
    const preferences=Object.assign(new EventTarget(),{localStorage});
    const panel=Object.assign(new EventTarget(),{hidden:true});
    const updated=(key:string|null)=>preferences.dispatchEvent(Object.assign(new Event('storage'),{key}));
    const visible=(value:boolean)=>{panel.hidden=!value;panel.dispatchEvent(new Event('visibilitychange'));};
    const pending:Array<(response:Result<WeatherResult>)=>void>=[];
    const get=vi.fn((_date:string,_city:WeatherLocation|null)=>new Promise<Result<WeatherResult>>(resolve=>pending.push(resolve)));
    const receive=vi.fn();
    const date='2026-12-09';
    saveWeatherPreference(localStorage,{mode:'manual',location:city});
    const stop=watchMenuWeather(date,get,receive,panel,preferences);
    expect(get).not.toHaveBeenCalled();
    visible(true);
    expect(get.mock.calls).toEqual([[date,city]]);
    updated('workday.appearance');expect(get).toHaveBeenCalledTimes(1);
    saveWeatherPreference(localStorage,{mode:'auto'});updated(WEATHER_KEY);
    expect(get.mock.calls[1]).toEqual([date,null]);
    const day={date,code:0,temperatureMin:1,temperatureMax:12};
    pending[1]({ok:true,value:{status:'ready',location:{...city,name:'自动定位城'},day,message:null}});
    pending[0]({ok:false,error:{code:'OFFLINE',message:'过期请求'}});
    await Promise.resolve();
    expect(receive).toHaveBeenLastCalledWith(expect.objectContaining({loading:false,error:'',result:{status:'ready',location:{...city,name:'自动定位城'},day,message:null}}));
    visible(false);
    saveWeatherPreference(localStorage,{mode:'manual',location:city});updated(WEATHER_KEY);
    expect(get).toHaveBeenCalledTimes(2);
    visible(true);expect(get.mock.calls[2]).toEqual([date,city]);visible(false);
    pending[2]({ok:true,value:{status:'unavailable',day:null,location:null,message:null}});
    await Promise.resolve();expect(receive.mock.lastCall?.[0].loading).toBe(true);
    visible(true);stop();
    const next=watchMenuWeather('2026-12-10',get,receive,panel,preferences);
    pending[4]({ok:true,value:{status:'ready',location:city,day,message:null}});
    pending[3]({ok:false,error:{code:'OFFLINE',message:'上个日期的请求'}});
    await Promise.resolve();
    expect(receive).toHaveBeenLastCalledWith(expect.objectContaining({date:'2026-12-10',loading:false,error:'所选日期天气数据无效，请重试。',result:null}));
    next();updated(null);expect(get).toHaveBeenCalledTimes(5);
  });
  it('keeps the agenda and month interactive with concise unavailable and error weather',()=>{
    for(const [state,message] of [['unavailable','该日期暂无天气'],['error','天气获取失败']]){
      const html=render({weather:{date:snapshot.date,location:null,result:state==='unavailable'?{status:state,day:null,location:null,message:'超出预报范围'}:null,error:state==='error'?'网络不可用':'',loading:false}});
      expect(html).toContain('data-weather-state="'+state+'"');
      expect(html).toContain('>'+message+'<');
      expect(html).not.toContain('class="menubar-weather-temperature"');
      expect(html).toContain('新增待办');
      expect(html).toContain('aria-label="下个月"');
      expect(html).toContain('方案评审');
    }
  });
  it('keeps the automatic city out of the menu bar, tooltip and accessible label',()=>{
    const location={name:'Seattle',country:'US',latitude:47.6,longitude:-122.3,timezone:'America/Los_Angeles'};
    const result={status:'ready',location,day:{date:snapshot.date,code:55,temperatureMin:5.3,temperatureMax:10.3},message:null};
    const html=render({weather:{date:snapshot.date,location:null,result,error:'',loading:false}});
    expect(html).not.toMatch(/Seattle|menubar-weather-city/);
    expect(html).toContain('>强毛毛雨<');
    expect(html).toContain('>5.3–10.3℃<');
  });
  it('replaces the left date heading with the selected date’s city, condition and temperatures on the brand line',()=>{
    const location={name:'示例城',region:'东部',country:'中国',latitude:31,longitude:120,timezone:'Asia/Shanghai'};
    const result={status:'ready',location,day:{date:snapshot.date,code:61,temperatureMin:3.57,temperatureMax:13},message:null};
    const html=render({weather:{date:snapshot.date,location,result,error:'',loading:false}});
    const header=html.slice(html.indexOf('<header'),html.indexOf('</header>'));
    expect(header).not.toContain('menubar-selected-date');
    expect(header).toMatch(/class="menubar-brand-line">[\s\S]*<\/button><span class="menubar-weather"/);
    expect(header).toContain('data-weather-state="ready"');
    for(const text of ['示例城','小雨','3.6–13℃'])expect(header).toContain('>'+text+'<');
    expect(header).toMatch(/title="2026-11-09，示例城 · 东部 · 中国，小雨，最低 3.57 摄氏度，最高 13 摄氏度"/);
    expect(html).toContain('本周方案：核对布局与可访问性');
    const switched=render({selectedDate:'2026-11-11',weather:{date:snapshot.date,location,result,error:'',loading:false}});
    expect(switched).not.toContain('3.6–13℃');
    expect(switched).toContain('data-weather-state="loading"');
  });
  it('loads each visible official year independently, retries on reopen and ignores results after hiding or changing the range',async()=>{
    const panel=Object.assign(new EventTarget(),{hidden:true});
    const pending:Array<(result:Result<HolidayMark[]>)=>void>=[];
    const read=vi.fn((_year:number)=>new Promise<Result<HolidayMark[]>>(resolve=>pending.push(resolve)));
    const receive=vi.fn();
    const stop=watchMenuHolidays([2026,2027],read,receive,panel);
    const show=(visible:boolean)=>{panel.hidden=!visible;panel.dispatchEvent(new Event('visibilitychange'));};
    const rest:HolidayMark={date:'2027-01-01',name:'元旦',kind:'rest'};
    expect(read).not.toHaveBeenCalled();
    show(true);
    expect(read.mock.calls).toEqual([[2026],[2027]]);
    pending[1]({ok:true,value:[rest]});await Promise.resolve();
    expect(receive.mock.calls).toEqual([[2027,[rest]]]);
    show(false);show(true);
    pending[0]({ok:true,value:[]});
    pending[2]({ok:false,error:{code:'HOLIDAY_QUERY',message:'unavailable'}});
    await Promise.resolve();
    expect(receive).toHaveBeenCalledTimes(1);
    pending[3]({ok:true,value:[rest,{...rest,date:'2026-10-01'}]});await Promise.resolve();
    expect(receive).toHaveBeenLastCalledWith(2027,[rest]);
    show(false);show(true);stop();
    pending[4]({ok:true,value:[]});pending[5]({ok:true,value:[]});await Promise.resolve();
    expect(receive).toHaveBeenCalledTimes(2);
    show(true);expect(read).toHaveBeenCalledTimes(6);
  });
  it('queries a single in-range year once and skips years outside the official calendar service',()=>{
    const read=vi.fn(async()=>({ok:true as const,value:[]}));
    const panel=Object.assign(new EventTarget(),{hidden:false});
    watchMenuHolidays([1999,2000,2000],read,()=>{},panel)();
    watchMenuHolidays([2100,2101],read,()=>{},panel)();
    expect(read.mock.calls).toEqual([[2000],[2100]]);
  });
  it('marks official rest and makeup workdays on their exact visible dates including next-year spillover',()=>{
    const holidayMarks=[
      {date:'2027-01-01',kind:'rest',name:'元旦'},
      {date:'2026-12-27',kind:'work',name:'测试假期'},
    ];
    const html=render({selectedDate:'2026-12-27',now:new Date('2027-01-01T10:00:00'),holidayMarks});
    const cell=(day:string)=>html.match(new RegExp('<button[^>]*data-date="'+day+'"[^>]*>[\\s\\S]*?</button>'))?.[0]??'';
    expect(cell('2027-01-01')).toContain('data-holiday="rest"');
    expect(cell('2027-01-01')).toContain('放假休息');
    expect(cell('2027-01-01')).toContain('data-outside="true"');
    expect(cell('2027-01-01')).toContain('aria-current="date"');
    expect(cell('2027-01-01')).toContain('>休</span>');
    expect(cell('2026-12-27')).toContain('data-holiday="work"');
    expect(cell('2026-12-27')).toContain('测试假期，调休上班');
    expect(cell('2026-12-27')).toContain('aria-pressed="true"');
    expect(cell('2026-12-27')).toContain('>班</span>');
    expect(cell('2026-12-25')).not.toContain('data-holiday');
    expect(cell('2026-12-25')).toContain('圣诞节');
  });
  it('fades only the hidden ends of each agenda list, allowing one pixel of rounding',()=>{
    const fade=(scrollTop:number,clientHeight=100)=>agendaListFade({scrollHeight:200,clientHeight,scrollTop});
    expect(fade(0,200)).toBeUndefined();
    expect(fade(0,199)).toBeUndefined();
    expect(fade(0)).toBe('bottom');
    expect(fade(1)).toBe('bottom');
    expect(fade(1.5)).toBe('both');
    expect(fade(98.5)).toBe('both');
    expect(fade(99)).toBe('top');
    expect(fade(100)).toBe('top');
  });
  it('allocates both agenda sections a heading and two action rows with independent overflow fades',()=>{
    const css=readFileSync('src/renderer/calendar/menubar.css','utf8').replace(/\s+/g,' ').replace(/ *([{}:;,]) */g,'$1');
    const rule=(selector:string)=>css.split(selector+'{')[1]?.split('}')[0]??'';
    const content=rule('.menubar-content'),section=rule('.menubar-section');
    expect(content).toContain('display:flex');
    expect(content).toContain('flex-direction:column');
    expect(section).toContain('flex:1 1 0;');
    expect(rule('.menubar-brand-line,.menubar-section-heading,.menubar-task,.menubar-meeting')).toContain('padding-block:var(--size-menubarRowPadding)');
    expect(section).toContain('min-height:calc(var(--border-width-thin) + var(--size-actionSmall) + 2 * var(--size-menubarRowPadding) + 2 * (var(--size-action) + 2 * var(--size-menubarRowPadding)))');
    const list=rule('.menubar-meetings,.menubar-tasks');
    expect(list).toContain('overflow-y:auto');
    expect(list).toContain('scroll-padding-block:var(--space-6)');
    expect(list).not.toContain('mask-image');
    expect(rule('[data-fade="bottom"]')).toContain('mask-image:linear-gradient(180deg,#000 0,#000 calc(100% - 22px),transparent 100%)');
    expect(rule('[data-fade="both"]')).toContain('mask-image:linear-gradient(180deg,transparent 0,#000 14px,#000 calc(100% - 22px),transparent 100%)');
    expect(rule('[data-fade="top"]')).toContain('mask-image:linear-gradient(180deg,transparent 0,#000 14px,#000 100%)');
  });
  it('projects pending tasks before completed tasks even when completed tasks have higher priority',async()=>{
    const rows=[task('done',{completed:true,completedDate:'2026-11-01',priority:'P0'}),task('pending'),task('urgent',{priority:'P1'})];
    const view=await todaySnapshot(()=>rows,async()=>result(),DateTime.fromISO('2026-11-01T12:00',{zone:'America/New_York'}));
    const html=render({snapshot:view,selectedDate:view.date});
    expect([...html.matchAll(/data-task-id="([^"]+)"/g)].map(match=>match[1])).toEqual(['urgent','pending','done']);
  });
  it('makes each populated list independently keyboard scrollable, leaving its title outside the scrolling region',()=>{
    const html=render();
    for(const name of ['会议','事项']){
      const title=html.indexOf('>'+name+'</h2>');
      const list=html.indexOf('aria-label="'+name+'列表"');
      expect(title).toBeGreaterThan(0);
      expect(list).toBeGreaterThan(title);
      expect(html.slice(list,html.indexOf('>',list))).toContain('tabindex="0"');
    }
  });
  it('groups the selected day, agenda and quick add together beside the independent month calendar',()=>{
    const html=render();
    const left=html.indexOf('class="menubar-agenda"'), heading=html.indexOf('class="menubar-brand-line"'), footer=html.indexOf('<footer'),right=html.indexOf('class="menubar-calendar-pane"');
    expect(left).toBeGreaterThan(-1);
    expect(heading).toBeGreaterThan(left);
    expect(footer).toBeGreaterThan(heading);
    expect(right).toBeGreaterThan(footer);
    expect(html.slice(left,right)).toContain('方案评审');
    expect(html.slice(right)).toContain('aria-label="选择年份"');
  });
  it('shows a Sunday-first month with lunar labels, month navigation, and separate selection and today markers',()=>{
    const html=render({selectedDate:'2026-11-12'});
    expect(html).toContain('aria-label="2026年11月月历"');
    expect(html).toContain('aria-label="上个月"');
    expect(html).toContain('aria-label="下个月"');
    expect(html).toContain('aria-label="回到今天"');
    const weekdays=[...html.matchAll(/class="menubar-weekday"[^>]*>([^<]+)</g)].map(match=>match[1]);
    expect(weekdays).toEqual(['日','一','二','三','四','五','六']);
    const days=[...html.matchAll(/<button[^>]*data-date="([^"]+)"[^>]*>/g)];
    expect(days[0]?.[1]).toBe('2026-11-01');
    expect(days.find(cell=>cell[1]==='2026-11-12')?.[0]).toContain('aria-pressed="true"');
    expect(days.find(cell=>cell[1]==='2026-11-09')?.[0]).toContain('aria-current="date"');
    expect(html).toContain('农历');
    expect(html).toContain('立冬');
  });
  it('opens WorkDay from its header and reserves the footer for quick entry',()=>{
    const html=render();
    const header=html.slice(html.indexOf('<header'),html.indexOf('</header>'));
    const footer=html.slice(html.indexOf('<footer'),html.indexOf('</footer>'));
    expect(header).toContain('aria-label="打开 WorkDay"');
    const buttons=[...footer.matchAll(/<button\b[^>]*>(.*?)<\/button>/g)].map(match=>match[1]);
    expect(buttons.map(content=>content.replace(/<[^>]+>/g,''))).toEqual(['新增待办','新增会议']);
    for(const content of buttons){
      expect(content).toContain('lucide-plus');
      expect(content).toContain('var(--icon-md)');
    }
    expect(footer).not.toContain('打开 WorkDay');
    const selected=render({selectedDate:'2026-11-11'});
    const selectedFooter=selected.slice(selected.indexOf('<footer'),selected.indexOf('</footer>'));
    expect(selectedFooter).toContain('新增待办');
    expect(selectedFooter).toContain('新增会议');
    expect(selectedFooter).toMatch(/<time [^>]*dateTime="2026-11-11"[^>]*>11-11<\/time>/i);
    expect(selectedFooter).not.toContain('…');
  });
  it('shows meaningful counts, timed status and accessible complete titles',()=>{
    const html=render();
    expect(html).toContain('3 场会议'); expect(html).toContain('1 项待办');
    expect(html).toContain('进行中'); expect(html).toContain('已结束'); expect(html).toContain('全天');
    expect(html).toContain('title="本周方案：核对布局与可访问性"'); expect(html).toContain('恢复事项 已核对交付清单');expect(html).toContain('aria-pressed="true"');
    expect(html).not.toContain('type="checkbox"'); expect(html).toContain('打开 WorkDay');
  });
  it('renders meeting minutes as superscripts and keeps full local times for hover and screen readers',()=>{
    const start='2026-11-09T07:05:00Z',end='2026-11-09T08:00:00Z';
    const items=[{...snapshot.meetings.items[0],start,end},snapshot.meetings.items[2]];
    const html=render({snapshot:{...snapshot,meetings:{...snapshot.meetings,items}}});
    const clocks=[...html.matchAll(/<time\b([^>]*)>([\s\S]*?)<\/time>/gi)];
    expect(clocks).toHaveLength(2);
    for(const [index,[instant,hour,minute]] of [[start,'15','05'],[end,'16','00']].entries()){
      const [,attributes,contents]=clocks[index],full=hour+':'+minute;
      const superscript=/<sup\b[^>]*>([\s\S]*?)<\/sup>/i.exec(contents);
      expect(superscript?.[1].replace(/<[^>]+>/g,''),full+' minute superscript').toBe(minute);
      expect(contents.replace(superscript![0],'').replace(/<[^>]+>/g,'').trim()).toBe(hour);
      expect(attributes).toMatch(new RegExp('datetime="'+instant+'"','i'));
      for(const attr of ['title','aria-label'])expect(attributes).toMatch(new RegExp(attr+'="[^"]*'+full+'[^"]*"'));
    }
    expect(html).toContain('全天');
  });
  it('distinguishes empty data from loading and unavailable calendar',()=>{
    const empty={...snapshot,tasks:[],meetings:{status:'ready',message:null,items:[]}};
    expect(render({snapshot:empty})).not.toContain('id="menubar-meetings-title"');
    expect(render({snapshot:empty})).not.toContain('id="menubar-tasks-title"');
    expect(render({snapshot:empty})).not.toContain('今天没有');
    const unavailable={...empty,meetings:{...empty.meetings,status:'denied',message:'日历暂不可用'}};
    expect(render({snapshot:unavailable})).not.toContain('id="menubar-meetings-title"');
    const failed={...empty,meetings:{...empty.meetings,status:'error',message:'读取会议失败'}};
    expect(render({snapshot:failed})).toContain('读取会议失败');
    expect(render({snapshot:null,loading:true})).toContain('正在读取安排');
    expect(render({snapshot:null,loading:true})).not.toContain('今天没有会议');
  });
  it('keeps retry and main app reachable after an error',()=>{
    const html=render({snapshot:null,error:'无法读取今日安排，请重试'});
    expect(html).toContain('role="alert"'); expect(html).toContain('重试'); expect(html).toContain('打开 WorkDay');
  });
  it('resolves every popup CSS token in both themes',()=>{
    const css=readFileSync('src/renderer/calendar/menubar.css','utf8');
    for(const theme of [getTheme('mono'),getTheme('dark')]) {
      const variables=themeVariables(theme);
      for(const [,name] of css.matchAll(/var\((--[\w-]+)/g)) expect(name in variables,name).toBe(true);
    }
  });
});

// Red first: real IPC entry must exist and save only the selected field.
it('updates only today tasks through a versioned popup request',async()=>{
 const today=DateTime.local().toISODate()!,id='11111111-1111-4111-8111-111111111111';
 let stored=task(id,{date:today});
 const saveTask=vi.fn(async(p:any)=>stored={...stored,...p,version:stored.version+1});
 const menu=createMenubar({weather:vi.fn(),holidays:vi.fn(),renderer:'/app/index.html',preload:'/app/menubar.js',icon:'/app/icon.png',tasks:()=>[stored],query:async()=>result(),addTask:async()=>{},saveTask,openToday:vi.fn(),openMeetingEditor:vi.fn(),quit:vi.fn()} as any);
 const popup=native.windows.at(-1),trusted={sender:popup.webContents,senderFrame:popup.webContents.mainFrame};
 try{
  const handler=native.handlers.get('workday:menubar:update-task');expect(handler).toBeTypeOf('function');
  const request={id,expectedVersion:1,date:today,completed:true};
  expect(await handler(trusted,request)).toMatchObject({ok:true,value:{date:today,tasks:[{id,completed:true,version:2}]}});
  expect(saveTask.mock.calls[0][0]).toMatchObject({id,expectedVersion:1,title:id,notes:'private notes',date:today,projectId:'private-project',priority:'P2',completed:true});
  expect(saveTask.mock.calls[0][0]).not.toHaveProperty('deletedAt');
  expect(await handler(trusted,request)).toMatchObject({ok:false,error:{code:'CONFLICT'}});
  expect(saveTask).toHaveBeenCalledTimes(1);
 }finally{menu.dispose();}
});

it('validates narrow updates, serializes each row and keeps write success independent of meetings',async()=>{
 const today=DateTime.local().toISODate()!,id='11111111-1111-4111-8111-111111111111';
 let stored=task(id,{date:today}),finish:()=>void=()=>{};
 const saveTask=vi.fn(async(p:any)=>{await new Promise<void>(resolve=>{finish=resolve;});return stored={...stored,...p,version:stored.version+1};});
 const query=vi.fn(async()=>{throw new Error('private calendar error');});
 const menu=createMenubar({weather:vi.fn(),holidays:vi.fn(),renderer:'/app/index.html',preload:'/app/menubar.js',icon:'/app/icon.png',tasks:()=>[stored],query,addTask:async()=>{},saveTask,openToday:vi.fn(),openMeetingEditor:vi.fn(),quit:vi.fn()});
 const popup=native.windows.at(-1),trusted={sender:popup.webContents,senderFrame:popup.webContents.mainFrame},request={id,expectedVersion:1,date:today,priority:'P1'};
 try{
  const handler=native.handlers.get('workday:menubar:update-task');
  for(const args of [[],[null],[[]],[{}],[request,'extra'],[{...request,title:'attack'}],[{...request,completed:true}],[{...request,priority:'P3'}],[{...request,id:'bad'}],[{...request,expectedVersion:0}],[{...request,expectedVersion:1.5}],[{...request,date:'2026-02-30'}]])expect(await handler(trusted,...args)).toMatchObject({ok:false,error:{code:'INVALID'}});
  for(const event of [{...trusted,sender:{}},{...trusted,senderFrame:{url:'file:///app/index.html'}}])expect(await handler(event,request)).toMatchObject({ok:false,error:{code:'ORIGIN'}});
  popup.webContents.mainFrame.url='file:///elsewhere.html';expect(await handler(trusted,request)).toMatchObject({ok:false,error:{code:'ORIGIN'}});popup.webContents.mainFrame.url='file:///app/index.html';
  expect(saveTask).not.toHaveBeenCalled();
  expect(await handler(trusted,{...request,priority:'P2'})).toMatchObject({ok:true});expect(saveTask).not.toHaveBeenCalled();
  const saving=handler(trusted,request);expect(await handler(trusted,request)).toMatchObject({ok:false,error:{code:'BUSY'}});finish();expect(await saving).toMatchObject({ok:true,value:{tasks:[{priority:'P1',version:2}]}});expect(query).not.toHaveBeenCalled();
  saveTask.mockRejectedValueOnce(new AppError('DISK','合成磁盘错误'));
  expect(await handler(trusted,{...request,expectedVersion:2,priority:'P0'})).toEqual({ok:false,error:{code:'DISK',message:'合成磁盘错误'}});
  saveTask.mockRejectedValueOnce(new Error('private token'));
  expect(JSON.stringify(await handler(trusted,{...request,expectedVersion:2,priority:'P0'}))).not.toContain('private token');
  for(const change of [{deletedAt:'deleted'},{date:DateTime.local().plus({days:1}).toISODate()!}]){stored={...stored,...change};expect(await handler(trusted,{...request,expectedVersion:2})).toMatchObject({ok:false,error:{code:'CONFLICT'}});stored={...stored,date:today,deletedAt:null};}
  expect(await handler(trusted,{...request,date:DateTime.local().minus({days:1}).toISODate()!})).toMatchObject({ok:false,error:{code:'CONFLICT'}});
 }finally{menu.dispose();}
 expect(native.handlers.has('workday:menubar:update-task')).toBe(false);
});

import {menubarTaskSave,parseMenubarTaskUpdate} from '../src/main/calendar/menubar-actions';
it('preserves task fields and completion dates, leaving completion transitions to tasks.save',()=>{
 const today='2026-11-11',id='11111111-1111-4111-8111-111111111111',original=task(id,{completed:true,completedDate:today,date:'2026-11-09',dueDate:'2026-11-13'});
 const priority=menubarTaskSave([original],parseMenubarTaskUpdate({id,expectedVersion:1,date:today,priority:'P0'}));
 expect(priority).toEqual({id,expectedVersion:1,title:id,notes:'private notes',date:'2026-11-09',dueDate:'2026-11-13',projectId:'private-project',completed:true,completedDate:today,priority:'P0'});
 const restore=menubarTaskSave([original],parseMenubarTaskUpdate({id,expectedVersion:1,date:today,completed:false}));
 expect(restore).toMatchObject({date:'2026-11-09',completed:false,priority:'P2'});expect(restore).not.toHaveProperty('completedDate');
 expect(()=>menubarTaskSave([],parseMenubarTaskUpdate({id,expectedVersion:1,date:today,completed:true}))).toThrow('不存在');
});

it('loads local tasks and accepts new ones before the native meeting read finishes, preserving the month cache',async()=>{
 const date='2026-11-01',rows=[task('first')];
 let release!:(value:MeetingsResult)=>void;
 const query=vi.fn(()=>new Promise<MeetingsResult>(resolve=>{release=resolve;}));
 const menu=createMenubar({weather:vi.fn(),holidays:vi.fn(),renderer:'/app/index.html',preload:'/app/menubar.js',icon:'/app/icon.png',tasks:()=>rows,query,saveTask:vi.fn(),addTask:async title=>{rows.push(task(title));},openToday:vi.fn(),openMeetingEditor:vi.fn(),quit:vi.fn()});
 const popup=native.windows.at(-1),trusted={sender:popup.webContents,senderFrame:popup.webContents.mainFrame};
 const day=native.handlers.get('workday:menubar:day'),pending=day(trusted,date);
 try{
  const tasks=native.handlers.get('workday:menubar:tasks');
  expect(tasks).toBeTypeOf('function');
  expect(await tasks({...trusted,sender:{}},date)).toMatchObject({ok:false,error:{code:'ORIGIN'}});
  expect(await tasks(trusted,'2026-02-30')).toMatchObject({ok:false,error:{code:'INVALID'}});
  expect(await tasks(trusted,date)).toMatchObject({ok:true,value:{date,markerDates:[date],tasks:[{id:'first'}]}});
  const add=await native.handlers.get('workday:menubar:add-task')(trusted,'next',date);
  expect(add).toMatchObject({ok:true,value:{date,tasks:[{id:'first'},{id:'next'}]}});
  expect(JSON.stringify(add)).not.toContain('private');
  menu.invalidateTasks();
  release(result());await pending;
  const second=day(trusted,date);
  expect(query).toHaveBeenCalledTimes(1);
  await second;
 }finally{release(result());menu.dispose();}
});
