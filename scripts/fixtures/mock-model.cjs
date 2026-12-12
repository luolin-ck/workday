const http=require('node:http');
const {respond}=require('./mock-responses.cjs');
function createMockServer(options={}){
 const requests=[];const failures=new Set();
 const server=http.createServer(async(req,res)=>{
  if(req.url==='/v1/models'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({data:[{id:'workday-mock'}]}));}
  if(req.url==='/v1/responses'&&req.method==='POST'){
    try{await respond(req,res,requests,options,failures);}catch(error){if(!res.headersSent)res.writeHead(500);res.end('Synthetic Responses fixture rejected the request');options.onError?.(error);}
    return;
  }
  res.writeHead(404);res.end();
 });return {server,requests};
}
module.exports={createMockServer};
if(require.main===module){const mock=createMockServer();const port=Number(process.env.PORT||4319);mock.server.listen(port,'127.0.0.1',()=>console.log(`WorkDay 模拟模型源：http://127.0.0.1:${port}/v1，模型 workday-mock，无密钥。Ctrl+C 停止。`));}
