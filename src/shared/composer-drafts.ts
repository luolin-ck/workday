/** Unsent text only. No task data, attachment handles, credentials or routing choices. */
export interface ComposerText {scope:string;owner:string;text:string}
export type DraftCommand={kind:'list'}|({kind:'write'} & ComposerText);
export type DraftResult={ok:boolean;entries?:ComposerText[]};
export type DraftBridge=(command:DraftCommand)=>Promise<DraftResult>;
