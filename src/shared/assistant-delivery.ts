export interface DeliveryDraft {
 organization:string;
 account:string;
 group:string;
 text:string;
}
export type DeliveryCommand=
 | {kind:'get';runId:string}
 | ({kind:'save';runId:string;expectedVersion:number}&DeliveryDraft)
 | {kind:'confirm';runId:string;expectedVersion:number;ticket?:string}
 | {kind:'cancel'|'check'|'markSent'|'markUnsent';runId:string;expectedVersion:number};

export interface DeliveryView extends DeliveryDraft {
 runId:string;
 version:number;
 status:'draft'|'ready'|'sending'|'unknown'|'sent'|'cancelled'|'notSent';
 channel?:string;
 targetId?:string;
 ticket?:string;
 expiresAt?:string;
 receiptId?:string;
 manual?:boolean;
 reason:string;
}
