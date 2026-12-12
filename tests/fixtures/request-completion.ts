import assert from 'node:assert/strict';
import type {AppService} from '../../src/main/service';

type RequestResult = {id:string; status:string; userMessageId:string; assistantMessageId:string; error?:string};

export async function settledRequest(service:AppService, requestId:string) {
  const read = () => {
    const request = service.store.get<RequestResult>('requests',requestId);
    assert.ok(request, 'Missing request '+requestId);
    return request;
  };
  const request = read();
  if (request.status !== 'running') return request;

  await new Promise<void>(resolve => {
    const unsubscribe = service.subscribe(event => {
      if (event.type !== 'chatDone' && event.type !== 'chatFailed' && event.type !== 'chatCancelled') return;
      if (event.requestId !== requestId) return;
      unsubscribe();
      resolve();
    });
  });
  const completed = read();
  assert.notEqual(completed.status, 'running', 'Terminal event arrived before request settlement');
  return completed;
}
