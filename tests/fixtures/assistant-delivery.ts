import {vi} from 'vitest';
import type {DeliveryAdapter,DeliveryAttempt,DeliveryTarget} from '../../src/main/calendar/assistant-delivery';

/** In-memory test group. No IPC, network or application control. */
export function testDeliveryAdapter(){
 const receipts=new Map<string,DeliveryAttempt>();
 const resolve=vi.fn<DeliveryAdapter['resolve']>(async labels=>({...labels,
  organizationId:'fixture-org',accountId:'fixture-account',targetId:'fixture-group'} satisfies DeliveryTarget));
 const send=vi.fn<DeliveryAdapter['send']>(async action=>{receipts.set(action.intentId,structuredClone(action));});
 const lookup=vi.fn<DeliveryAdapter['lookup']>(async ({intentId})=>{
  const found=receipts.get(intentId);
  return found?{...found,receiptId:'receipt-'+intentId}:null;
 });
 const adapter:DeliveryAdapter={channel:'测试群聊 v1',resolve,send,lookup};
 return {adapter,resolve,send,lookup};
}
