// Show the first token immediately. Later tokens in the same frame share one React update.
export function createChatDeltaBuffer(commit:(requestId:string,text:string,offset?:number)=>void) {
  let requestId:string|null=null, pending='', frame:number|null=null;
  let pendingOffset:number|undefined;
  function discard() {
    if(frame!==null)cancelAnimationFrame(frame);
    frame=null;
    pending='';
    pendingOffset=undefined;
  }
  function flush() {
    const text=pending, offset=pendingOffset;
    discard();
    if(requestId!==null&&text)commit(requestId,text,offset);
  }
  function append(id:string,text:string,offset?:number) {
    if(id!==requestId) {
      flush();
      requestId=id;
      commit(id,text,offset);
      return;
    }
    if(pending && offset !== (pendingOffset === undefined ? undefined : pendingOffset + pending.length)) flush();
    if(!pending)pendingOffset=offset;
    pending+=text;
    if(frame===null)frame=requestAnimationFrame(flush);
  }
  return {append,flush,discard};
}
