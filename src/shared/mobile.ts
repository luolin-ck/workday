// This operation is local to the trusted settings window. The relay never sees it.
export type MobileCommand =
  | {type:'state'|'pairing'|'reset'|'pause'}
  | {type:'approve'|'reject'; id:string}
  | {type:'code'; server:string; email:string}
  | {type:'verify'; server:string; email:string; code:string}
  | {type:'enable'; projectId:string};

export interface MobileStatus {
  signedIn:boolean;
  enabled:boolean;
  projectId?:string;
  server?:string;
  email?:string;
  note:string;
  pending?:{id:string;digits:string};
  pairingNote?:string;
  pairing?:string; // only returned on explicit local request
}
