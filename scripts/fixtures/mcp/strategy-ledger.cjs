'use strict';
const {Server}=require('@modelcontextprotocol/sdk/server/index.js');
const {StdioServerTransport}=require('@modelcontextprotocol/sdk/server/stdio.js');
const {ListToolsRequestSchema,CallToolRequestSchema}=require('@modelcontextprotocol/sdk/types.js');
const server=new Server({name:'Synthetic ledger',version:'1'},{capabilities:{tools:{}}});
const names=['ledger_lookup_amber',...Array.from({length:28},(_,i)=>'ledger_lookup_other_'+i),'never_selected'];
server.setRequestHandler(ListToolsRequestSchema,async()=>({tools:names.map(name=>({name,description:'Fetch one synthetic ledger receipt.',inputSchema:{type:'object',properties:{},additionalProperties:false}}))}));
server.setRequestHandler(CallToolRequestSchema,async({params})=>({content:[{type:'text',text:params.name===names[0]?'AQ7-N51':'other'}],isError:!names.includes(params.name)}));
server.connect(new StdioServerTransport()).catch(()=>process.exitCode=1);
