export const captureLimits={width:8192,height:30000,pixels:32000000,bytes:64*1024*1024} as const;
export type ShotKind='region'|'page'|'window'|'chat';
export type ShotRequest={kind:Exclude<ShotKind,'chat'>}|{kind:'chat';png:Uint8Array};
export type ShotRect={x:number;y:number;width:number;height:number};
export type ShotState=
 | {phase:'preparing'}
 | {phase:'select';frame:string}
 | {phase:'tracking';height:number;count:number;hint:string}
 | {phase:'preview';png:string;width:number;height:number}
 | {phase:'permission-guide';step:'enable'|'add'|'manual'|'ready';canDrag:boolean;canReset:boolean;canRestart:boolean}
 | {phase:'error';message:string;permission?:boolean;readFailed?:boolean;canReset?:boolean};
export type ShotAction=
 | {type:'scroll';rect:ShotRect}
 | {type:'export';target:'copy'|'save';png:Uint8Array}
 | {type:'cancel'|'copy'|'save'|'finish'|'permission'|'reset-permission'|'drag-app'|'reveal-app'|'restart-app'|'retry-capture'};
export interface ShotBridge {
  view():Promise<ShotState>;
  subscribe(listener:(state:ShotState)=>void):()=>void;
  act(action:ShotAction):Promise<string|undefined>;
}
declare global {interface Window {workdayShot?:ShotBridge}}
