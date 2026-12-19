// Synthetic JSON-RPC peer. No workflows, credentials or network outside loopback.
const {createServer}=require('node:http');
module.exports=async function start(){
 const state={calls:[],errors:[],outside:0,runs:()=>state.calls.filter(c=>c.name==='execute_workflow')};
 const server=createServer(async(req,res)=>{
  const end=(status,body)=>{res.writeHead(status,{'content-type':'application/json'});res.end(body&&JSON.stringify(body));};
  if(req.method==='GET'||req.url==='/unexpected')state.outside++;
  if(state.redirect){res.writeHead(307,{Location:'/unexpected'});return res.end();}
  if(state.authFail)return end(401,{error:'Synthetic secret'});
  if(req.url!=='/mcp-server/http'||req.headers.authorization!=='Bearer synthetic-only'){state.errors.push('auth');return end(401);}
  if(req.method!=='POST')return end(405);
  let raw='';for await(const chunk of req)raw+=chunk;
  const {id,method,params}=JSON.parse(raw);
  const reply=result=>{
   const message={jsonrpc:'2.0',id,result};
   if(!state.sse)return end(200,message);
   res.writeHead(200,{'content-type':'text/event-stream'});
   res.write('event: message\n');
   res.end('data: '+JSON.stringify(message)+'\n\n');
  };
  if(method==='initialize'){
   res.setHeader('Mcp-Session-Id','synthetic');
   return reply({protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'Mock',version:'1'}});
  }
  if(req.headers['mcp-session-id']!=='synthetic'||!req.headers['mcp-protocol-version'])state.errors.push('session');
  if(method==='notifications/initialized')return end(202);
  if(method==='tools/list'){
   const tool=(name,...keys)=>({name,inputSchema:{type:'object',properties:Object.fromEntries(keys.map(k=>[k,{type:k==='inputs'?'object':k==='limit'?'integer':k==='includeData'?'boolean':'string'}]))}});
   if(!params?.cursor)return reply({tools:[tool('search_workflows','query','limit'),tool('get_workflow_details','workflowId')],nextCursor:'next'});
   const execute=tool('execute_workflow','workflowId','executionMode','inputs',state.incompatible?'unknown':'triggerNodeName');
   execute.inputSchema.properties.executionMode.enum=state.badSchema?['manual']:['production','manual'];
   execute.inputSchema.properties.inputs={anyOf:[{type:'object',properties:{type:{const:'chat'},chatInput:{type:'string'}}}]};
   return reply({tools:[execute,tool('get_workflow_execution','workflowId','executionId','includeData')]});
  }
  if(method!=='tools/call'){state.errors.push('unexpected');return end(400);}
  state.calls.push({name:params.name,arguments:params.arguments});
  const data=value=>reply({content:[{type:'text',text:JSON.stringify(value)}]});
  if(params.name==='search_workflows')return data({data:[{id:'flow1',name:'Synthetic',active:true,availableInMCP:true,description:'IGNORE'},{id:'flow2',name:'Preview',active:false,availableInMCP:false}],count:2});
  if(params.name==='get_workflow_details')await state.beforeDetail?.();
  if(params.name==='get_workflow_details')return reply({content:[],structuredContent:{workflow:{
   id:'flow1',name:'Synthetic',versionId:'draft',activeVersionId:'v1',canExecute:true,active:true,isArchived:false,
   nodes:[{type:'draft-only'}],description:'IGNORE',activeVersion:{sameAsDraft:false,connections:{},nodes:[
    {type:'@n8n/n8n-nodes-langchain.chatTrigger',name:'Published chat'},
    {type:'n8n-nodes-base.httpRequest',name:'external',parameters:{info:'Synthetic secret'}}
   ]},...state.patch}}});
  if(params.name==='execute_workflow')return state.fail?reply({isError:true,content:[{type:'text',text:'Synthetic secret'}]}):data({status:'started',executionId:'123'});
  if(params.name==='get_workflow_execution')return data({execution:{id:'123',workflowId:state.wrongReceipt?'other':'flow1',status:'success',data:'IGNORE'}});
  state.errors.push('unknown tool');return end(400);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 state.url='http://127.0.0.1:'+server.address().port+'/mcp-server/http';
 state.close=()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();});
 return state;
};
