import {contextBridge,ipcRenderer} from 'electron';

// A one-way, sandboxed import. No WorkDay APIs, IPC objects or filesystem
// capabilities are made available to the ComfyUI page.
ipcRenderer.on('workday:comfy-load',async(event,json:string)=>{
 const port=event.ports[0];
 if(!port)return;
 try{
  if(window.location.origin!=='http://127.0.0.1:8188'||typeof json!=='string'){
   port.postMessage('failed');
   return;
  }
  const outcome=await contextBridge.executeInMainWorld({
   args:[json],
   // Electron serializes this fixed function. The graph is a separate argument.
   func:async(data:string)=>{
    type Editor={
     loadApiJson?:(graph:unknown)=>Promise<void|false>;
     extensionManager?:{workflow?:{tabsRestored?:boolean};queueSettings?:{mode:string};spinner?:boolean};
     ui?:{autoQueueEnabled?:boolean};
    };
    const page=window as Window & {
     app?:Editor;
     LiteGraph?:{registered_node_types?:Record<string,unknown>};
    };
    const deadline=Date.now()+20000;
    while(!page.app||page.app.extensionManager?.workflow?.tabsRestored===false||page.app.extensionManager?.spinner){
     if(Date.now()>deadline)return 'loading';
     await new Promise(resolve=>setTimeout(resolve,120));
    }
    const app=page.app,manager=app.extensionManager;
    const nodes=page.LiteGraph?.registered_node_types;
    if(!manager?.workflow?.tabsRestored||!manager.queueSettings||!nodes||typeof app.loadApiJson!=='function')return 'unsupported';
    if(manager.queueSettings.mode!=='disabled'||app.ui?.autoQueueEnabled)return 'auto';
    const graph=JSON.parse(data) as Record<string,{class_type:string}>;
    const missing=Object.values(graph).findIndex(item=>!Object.hasOwn(nodes,item.class_type));
    if(missing>=0)return {missing};
    // Close only the first-run template gallery. Other dialogs can contain
    // edits or recovery prompts and must be handled by the user.
    const gallery=document.querySelector('[data-dialog-key="global-workflow-template-selector"]');
    gallery?.querySelector<HTMLElement>('button:has(i[class~="icon-[lucide--x]"])')?.click();
    if(document.querySelector('[data-dialog-key]:not([data-dialog-key="global-workflow-template-selector"])'))return 'dialog';
    // Omitting the filename creates a temporary workflow. Reusing a name
    // here can replace a pre-existing file or an active editor tab.
    return await app.loadApiJson(graph)===false?'failed':'ok';
   }
  });
  port.postMessage(outcome);
 }catch{port.postMessage('failed');}
 finally{port.close();}
});
