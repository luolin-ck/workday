import {randomUUID} from 'node:crypto';
import type {Meeting,ModelRef} from '../../shared/types';
import type {MeetingActive,MeetingHeader,MeetingRecord,MeetingTurn,MeetingMinute,MeetingState} from '../../shared/meeting-records';
import {recordingOffsets} from '../../shared/meeting-time';
import {parse,requireThat} from '../validation';
import type {Capture,CaptureEvents} from './capture';
import type {MeetingModels} from './pack';
import {MeetingDatabase} from './database';
import {meetingCommand} from './commands';
import {localMinutes} from './minutes';
import {correct} from './corrections';
import type {WordBoundary} from './align';
import type {SpeakerReview} from './speaker-review';
import {reviewTurns} from './review-turns';

type Writer=(record:MeetingRecord,model:ModelRef,configVersion:number,signal:AbortSignal)=>Promise<MeetingMinute[]>;
type Start=(events:CaptureEvents)=>Capture;
type Notify=(state:MeetingState)=>void;
type ResolveMeeting=(meeting:Meeting)=>Promise<Meeting>;
type SummaryTarget={model:ModelRef;configVersion:number};
const iso=(ms:number)=>new Date(ms).toISOString();
function header({id,meetingId,title,startedAt,endedAt,durationMs,version}:MeetingHeader):MeetingHeader{
  return {id,meetingId,title,startedAt,endedAt,durationMs,version};
}
function gap(startMs:number,endMs:number,text:string):MeetingTurn{
  return {id:randomUUID(),startMs,endMs,text,kind:'gap',speaker:''};
}

export class MeetingController {
  private revision=0;
  activity?:(revision:number,active:MeetingActive)=>void;
  private records:MeetingHeader[]=[];
  private detail:MeetingRecord|null=null;
  private current?:MeetingRecord;
  private active:MeetingActive|null=null;
  private lookup?:{id:string};
  private source?:Capture;
  private epoch=0;
  private segment=0;
  private speakers=0;
  private review?:SpeakerReview;
  private reviewFailed=false;
  private reviewSuspended=false;
  private boundaries=new Map<string,WordBoundary[]>();
  private began=0;
  private quietSince=0;
  private buffering=false;
  private scheduledEnd=0;
  private failedStart?:MeetingRecord;
  private error?:string;
  private closed=false;
  private finishing?:Promise<void>;
  private autoMinutes:boolean;
  // undefined means opted out for this recording. null means no eligible model at start.
  private autoTarget?:SummaryTarget|null;
  private summaries=new Map<string,AbortController>();
  private dirty=new Map<string,MeetingTurn>();
  private constructor(private db:MeetingDatabase,private models:MeetingModels,private start:Start,
    private write:Writer,private notify:Notify,private resolveMeeting:ResolveMeeting,private now:()=>number,
    private makeReview?:()=>SpeakerReview,private getTarget?:()=>SummaryTarget|undefined){
    this.autoMinutes=db.autoMinutes;
  }
  static async open(directory:string,models:MeetingModels,start:Start,write:Writer,notify:Notify,resolveMeeting:ResolveMeeting,
      now=Date.now,makeReview?:()=>SpeakerReview,getTarget?:()=>SummaryTarget|undefined){
    const db=await MeetingDatabase.open(directory);
    let controller:MeetingController;
    try{
      controller=new MeetingController(db,models,start,write,notify,resolveMeeting,now,makeReview,getTarget);
      controller.records=db.headers();
      for(const h of controller.records){
        if(h.endedAt)continue;
        const record=db.read(h.id)!;
        const end=Math.max(h.durationMs,record.turns.at(-1)?.endMs??0);
        const lost=gap(end,end,'上次录制意外中断，末尾可能不完整');
        record.turns.push(lost);
        record.minutes=localMinutes(record.turns);
        record.endedAt=iso(Date.parse(h.startedAt)+end);
        controller.save(record,[lost]);
      }
    }catch(e){db.close();throw e}
    models.changed=()=>controller.publish();
    return controller;
  }
  get busy(){return Boolean(this.lookup||this.active||this.summaries.size||['downloading','verifying','removing'].includes(this.models.state.status))}
  get recordingMeetingId(){return this.active?.meetingId??this.lookup?.id}
  preview(){
    const lines:Array<Pick<MeetingTurn,'id'|'startMs'|'speaker'|'text'>>=[];
    if(!this.current||!this.active||this.active.status==='finishing')return lines;
    const offsets=recordingOffsets(this.current);
    for(const t of this.current.turns){
      if(t.kind!=='speech'||this.dirty.has(t.id))continue;
      const speaker=/^发言人 [1-9]\d*$/.test(t.speaker)?t.speaker:'未知发言人';
      lines.push({id:t.id,startMs:offsets.get(t.id)!,speaker,text:t.text});
    }
    return lines;
  }
  private liveState(){
    const a=this.active;
    if(!a)return null;
    if(a.status!=='recording')return {...a,partial:''};
    return {...a,durationMs:a.durationMs+Math.max(0,this.now()-this.began)};
  }
  private updateActivity(){
    if(!this.closed&&this.active&&this.activity)this.activity(++this.revision,this.liveState()!);
    else this.publish();
  }
  state():MeetingState{
    return {revision:this.revision,pack:this.models.state,records:[...this.records],detail:this.detail?structuredClone(this.detail):null,error:this.error,
      autoMinutes:this.autoMinutes,active:this.liveState()};
  }
  private publish(){
    this.revision++;
    if(!this.closed)this.notify(this.state());
  }
  private save(record:MeetingRecord,turns:MeetingTurn[]=[],removed:string[]=[]){
    const h=this.db.save({...record,version:record.version+1},turns,removed);
    record.version=h.version;
    const index=this.records.findIndex(r=>r.id===record.id);
    if(index<0)this.records.unshift(h);else this.records[index]=h;
    if(this.detail?.id===record.id)this.detail=record;
    if(this.active?.id===record.id)Object.assign(this.active,h);
  }
  private persist(changes:MeetingTurn[]=[]){
    for(const turn of changes)this.dirty.set(turn.id,turn);
    const record=this.current!;
    record.turns.sort((a,b)=>a.startMs-b.startMs);
    try{this.save(record,[...this.dirty.values()]);this.dirty.clear();return true}
    catch{
      this.error='文字尚未保存，请清理磁盘空间后再点结束。';
      if(this.active?.status==='recording')this.pause(this.error,false);
      if(this.active){this.active.status='interrupted';this.active.message=this.error}
      this.publish();
      return false;
    }
  }
  private time(now=this.now()){return Math.max(0,now-Date.parse(this.current!.startedAt))}
  private prepare(meeting?:Meeting){
    requireThat(this.models.state.status==='installed','请先安装会议转写包。');
    if(meeting!==undefined){
      this.failedStart=undefined;
      const end=meeting.allDay?0:Date.parse(meeting.end);
      this.scheduledEnd=end>this.now()?end:0;
      this.current={id:randomUUID(),title:meeting.title||'未命名会议',meetingId:meeting.id,startedAt:iso(this.now()),
        endedAt:null,durationMs:0,version:0,names:{},minutes:[],turns:[],minutesStale:false};
      this.segment=0;
      this.speakers=0;
      this.reviewFailed=false;
    }
    const record=this.current!;
    this.error=undefined;
    const active:MeetingActive={...header(record),status:'preparing',device:'',partial:'',level:0,
      speakerCount:this.active?.speakerCount??0};
    this.active=active;
    this.reviewSuspended=false;
    this.buffering=false;
    const epoch=++this.epoch;
    const live=()=>this.epoch===epoch;
    const labels=new Map<string,string>();
    let offset=0;
    this.source=this.start({
      ready:device=>{
        if(!live()||active.status!=='preparing')return;
        this.began=this.quietSince=this.now();
        if(!this.segment)record.startedAt=iso(this.began);
        this.segment++;
        offset=this.time();
        active.device=device;active.status='recording';
        const previous=record.turns.at(-1);
        if(previous?.kind==='gap')previous.endMs=offset;
        if(this.persist(previous?.kind==='gap'?[previous]:[]))this.publish();
      },
      buffering:waiting=>{
        if(!live()||active.status!=='recording')return;
        this.buffering=waiting;
        if(waiting)active.message='转写准备中';
        else if(active.message==='转写准备中')active.message=undefined;
        this.updateActivity();
      },
      level:n=>{
        if(!live()||active.status!=='recording')return;
        active.level=n;
        if(n>0.02)this.quietSince=this.now();
        active.message=this.now()-this.quietSince>12000?'声音很小，请检查麦克风。':
          this.scheduledEnd&&this.now()>=this.scheduledEnd?'日程已到结束时间，仍在录制。':
          this.buffering?'转写准备中':undefined;
        this.updateActivity();
      },
      partial:text=>{
        if(!live())return;
        // A decoder may still refine the last buffered words after mic stop.
        // Keep them for the final transcript without emitting live captions.
        active.partial=text;
        if(active.status==='recording')this.updateActivity();
      },
      // Audio arrives only after pack verification and mic readiness. A
      // review failure must never stop live captions or trigger a re-record.
      audio:this.makeReview?bytes=>{
        if(this.closed||!live()||this.reviewSuspended)return;
        try{
          this.review??=this.makeReview!();
          this.review.write(bytes,offset);
        }catch{this.discardReview(true)}
      }:undefined,
      speech:(part,cuts=[])=>{
        if(!live()||!['recording','finishing'].includes(active.status))return;
        if(part.speaker!=='未知发言人'&&!labels.has(part.speaker))labels.set(part.speaker,'发言人 '+(++this.speakers));
        const speaker=labels.get(part.speaker)??part.speaker;
        const turn:MeetingTurn={...part,id:randomUUID(),speaker,kind:'speech',startMs:offset+part.startMs,endMs:offset+part.endMs};
        if(this.review)this.boundaries.set(turn.id,cuts.map(c=>({...c,startMs:c.startMs+offset})));
        record.turns.push(turn);
        active.partial='';
        if(this.persist([turn])&&active.status==='recording')this.publish();
      },
      error:message=>{if(live())this.interrupt(message)}
    });
  }
  private discardReview(failed=false){
    this.review?.dispose();
    this.review=undefined;
    this.boundaries.clear();
    if(failed){
      this.reviewFailed=true;
      this.reviewSuspended=true;
    }
  }
  private stop(){
    this.epoch++;
    const source=this.source;
    this.source=undefined;
    void source?.stop(false).catch(()=>{});
  }
  private cancel(message?:string){
    this.stop();
    if(!this.segment){
      if(message)this.failedStart=this.current;
      this.active=null;this.current=undefined;this.autoTarget=undefined;this.error=message;
    }
    else{this.active!.status=message?'interrupted':'paused';this.active!.message=message}
    this.publish();
  }
  private freeze(now:number){
    const record=this.current!,active=this.active!;
    record.durationMs+=Math.max(0,now-this.began);
    active.durationMs=record.durationMs;active.level=0;active.message=undefined;
  }
  private keepTail(endMs:number){
    const active=this.active!,text=active.partial.trim();
    active.partial='';
    if(!text)return;
    const startMs=Math.min(endMs,Math.max(this.current!.turns.at(-1)?.endMs??0,endMs-2000));
    const turn:MeetingTurn={id:randomUUID(),kind:'speech',speaker:'未知发言人',uncertain:true,text,startMs,endMs};
    this.current!.turns.push(turn);
    this.dirty.set(turn.id,turn);
  }
  private pause(message?:string,save=true){
    const now=this.now(),cutoff=this.time(now);
    this.stop();
    if(message)this.discardReview(true);
    else this.review?.pause();
    this.freeze(now);
    this.keepTail(cutoff);
    const active=this.active!;
    active.status=message?'interrupted':'paused';active.message=message;
    const g=gap(cutoff,cutoff,message||(this.buffering?'已暂停，未转写的声音已清除':'已暂停收音'));
    this.current!.turns.push(g);
    this.dirty.set(g.id,g);
    if(save)this.persist();
    this.publish();
  }
  interrupt(message:string){
    this.lookup=undefined;
    if(this.active?.status==='finishing')this.autoTarget=undefined;
    if(this.active?.status==='preparing')this.cancel(message);
    else if(this.active?.status==='recording')this.pause(message);
    if(this.review||this.active?.status==='finishing')this.discardReview(true);
  }
  private summaryTarget(){
    try{return structuredClone(this.getTarget?.()??null)}catch{return null}
  }
  private automaticSummary(record:MeetingRecord){
    const target=this.autoTarget;
    if(this.closed||target===undefined||!record.turns.some(t=>t.kind==='speech'&&t.text.trim()))return;
    const current=this.summaryTarget();
    if(target&&current&&target.configVersion===current.configVersion&&target.model.sourceId===current.model.sourceId&&
      target.model.modelId===current.model.modelId)return target;
    record.minutesError=target?'默认模型已更改，未自动生成纪要。':'录制时没有可用的默认 API 模型。';
  }
  private async end(){
    const active=this.active!,record=this.current!;
    const end=this.now(),cutoff=this.time(end);
    if(active.status==='recording')this.freeze(end);
    active.status='finishing';
    active.message=undefined;
    active.device='';
    if(this.detail?.id===record.id)this.detail=null;
    // Close the input before notifying any window. command() publishes the
    // finishing state while the workers process the already accepted samples.
    try{await this.source?.stop(true)}
    catch{
      this.discardReview(true);
      const g=gap(cutoff,cutoff,'末尾转写未完成');
      record.turns.push(g);this.dirty.set(g.id,g);
    }
    this.epoch++;this.source=undefined;
    this.keepTail(cutoff);
    try{
      const review=this.review;
      if(review){
        const count=active.speakerCount??0;
        const spans=await review.finish(count);
        if(this.review===review){
          const before=new Map(record.turns.map(t=>[t.id,t]));
          record.turns=reviewTurns(record.turns,record.names,this.boundaries,spans,count);
          for(const t of record.turns)if(before.get(t.id)!==t)this.dirty.set(t.id,t);
        }
      }
    }catch{this.reviewFailed=true}
    finally{this.discardReview()}
    const g=record.turns.at(-1);
    if(g?.kind==='gap'){g.endMs=Math.max(g.startMs,cutoff);this.dirty.set(g.id,g)}
    record.endedAt=iso(end);
    record.minutes=localMinutes(record.turns);
    if(this.reviewFailed&&this.makeReview&&record.turns.some(t=>t.kind==='speech')){
      record.reviewIncomplete=true;
    }
    const target=this.automaticSummary(record);
    // Save the recovery hint together with the local excerpts. If the process
    // exits or the AI result cannot be saved, reopening allows a manual retry.
    if(target)record.minutesError='自动整理未完成，可重试。';
    if(!this.persist()){record.endedAt=null;record.minutesError=undefined;return}
    this.error=undefined;
    this.current=undefined;this.active=null;this.autoTarget=undefined;
    if(target)this.summarize(record,target.model,target.configVersion);
    this.publish();
  }
  private summarize(record:MeetingRecord,model:ModelRef,configVersion:number){
    requireThat(record.endedAt&&record.turns.some(t=>t.kind==='speech')&&!this.summaries.has(record.id),'无法生成纪要。');
    const cancel=new AbortController();
    this.summaries.set(record.id,cancel);
    const version=record.version;
    record.generating=true;record.minutesError=undefined;
    const run=async()=>{
      let minutes:MeetingMinute[]|undefined;
      try{minutes=await this.write(structuredClone(record),model,configVersion,cancel.signal)}
      catch{/* Keep the transcript and show a generic failure only in this record. */}
      if(cancel.signal.aborted||this.closed)return;
      this.summaries.delete(record.id);
      if(this.records.find(h=>h.id===record.id)?.version!==version)return;
      const draft={...record,generating:false};
      if(minutes?.length){draft.minutes=minutes;draft.minutesStale=false}
      else draft.minutesError='生成失败，已保留原文和现有纪要。可重新生成。';
      try{this.save(draft)}catch{
        if(this.detail?.id===record.id){
          this.detail.generating=false;
          this.detail.minutesError='无法保存纪要，请检查可用空间。';
        }
      }
      this.publish();
    };
    void run();
  }
  async command(input:unknown){
    requireThat(!this.closed,'录制已关闭。');
    const c=parse(meetingCommand,input);
    switch(c.type){
      case 'state':return this.state();
      case 'autoMinutes':
        this.db.autoMinutes=c.enabled;
        this.autoMinutes=c.enabled;
        if(!c.enabled)this.autoTarget=undefined;
        break;
      case 'show':throw new Error('Only available through the menu bar');
      case 'install':requireThat(!this.active,'请先结束录制。');void this.models.install();break;
      case 'cancelInstall':this.models.cancel();break;
      case 'remove':requireThat(!this.active,'请先结束录制。');await this.models.remove();break;
      case 'start':{
        requireThat(!this.active&&!this.lookup,'已有一场会议正在录制。');
        requireThat(this.models.state.status==='installed','请先安装会议转写包。');
        // Calendar lookup can outlive a double click, a window or a sleep cycle.
        const token={id:c.meeting.id};
        this.lookup=token;
        this.autoTarget=this.autoMinutes&&this.getTarget?this.summaryTarget():undefined;
        try{
          const meeting=await this.resolveMeeting(c.meeting);
          requireThat(this.lookup===token&&!this.closed,'录制已取消。');
          this.prepare(meeting);
        }finally{if(this.lookup===token)this.lookup=undefined}
        break;
      }
      case 'saveNote':{
        const record=this.failedStart;
        requireThat(!this.active&&record,'请重新打开会议。');
        const turn:MeetingTurn={id:randomUUID(),kind:'note',text:c.text,speaker:'',startMs:0,endMs:0};
        const draft={...record,endedAt:iso(this.now()),turns:[turn]};
        this.save(draft,[turn]);
        this.detail=draft;this.failedStart=undefined;this.error=undefined;
        break;
      }
      case 'speakerCount':{
        const a=this.active;
        requireThat(a?.id===c.id&&['recording','paused'].includes(a.status),'会议状态已变化。');
        a.speakerCount=c.count;
        break;
      }
      case 'pause':case 'resume':case 'cancelStart':case 'finish':{
        const a=this.active;
        if(c.type==='finish'&&!a&&this.records.some(h=>h.id===c.id&&h.endedAt))return this.state();
        requireThat(a?.id===c.id,'会议状态已变化。');
        if(c.type==='cancelStart'){requireThat(a.status==='preparing','已开始录制。');this.cancel()}
        if(c.type==='pause'){requireThat(a.status==='recording','当前未在录制。');this.pause()}
        if(c.type==='resume'){requireThat(['interrupted','paused'].includes(a.status)&&!this.dirty.size,'请先结束当前记录。');this.prepare()}
        if(c.type==='finish'){
          requireThat(a.status!=='preparing','请取消准备。');
          if(a.status!=='finishing')this.finishing=this.end();
        }
        break;
      }
      case 'open':{
        const record=!c.id?null:this.current?.id===c.id?this.current:this.db.read(c.id);
        requireThat(record!==undefined,'会议记录已删除。');
        if(record){
          record.generating=this.summaries.has(record.id);
          if(record.generating)record.minutesError=undefined;
        }
        this.detail=record;break;
      }
      case 'note':{
        requireThat(this.current?.id===c.id&&this.active?.status==='recording','请在录制中记重点。');
        const t=this.time(),turn:MeetingTurn={id:randomUUID(),kind:'note',text:c.text,speaker:'',startMs:t,endMs:t};
        this.current.turns.push(turn);this.persist([turn]);break;
      }
      default:{
        const r=this.detail;
        requireThat(r?.id===c.id&&r.version===c.version,'原文已有修改，请刷新。');
        if(c.type==='summarize'){this.summarize(r,c.model,c.configVersion);break}
        if(c.type==='delete'){
          requireThat(r.endedAt&&this.active?.id!==r.id,'请先结束录制。');
          this.db.remove(r.id);this.records=this.records.filter(h=>h.id!==r.id);this.detail=null;
        }else{
          const draft=r===this.current?r:structuredClone(r);
          const {changed,removed}=correct(draft,c);
          draft.generating=false;
          if(this.current===r)this.persist(changed);else this.save(draft,changed,removed);
        }
        this.summaries.get(c.id)?.abort();this.summaries.delete(c.id);
      }
    }
    this.publish();
    return this.state();
  }
  async dispose(){
    if(this.closed)return;
    this.closed=true;
    this.lookup=undefined;
    this.autoTarget=undefined;
    this.discardReview();
    for(const job of this.summaries.values())job.abort();
    this.summaries.clear();
    this.models.changed=()=>{};
    if(this.active?.status==='preparing')this.cancel();
    if(this.active)await (this.active.status==='finishing'?this.finishing:this.end());
    await this.models.dispose();
    this.db.close();
  }
}
