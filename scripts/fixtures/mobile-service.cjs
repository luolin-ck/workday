// For an automated local test only. Supply a private stdin/stdout pipe. The
// pairing capability is sent to the harness once and must never enter a log.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const {DateTime} = require('luxon');

async function run(){
  const [, ,server,email] = process.argv;
  const piped = fd => {
    const info = require('node:fs').fstatSync(fd);
    return info.isFIFO() || info.isSocket();
  };
  if(!piped(0) || !piped(1) || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(server)
    || !email || !/^[^@\s]+@[^@\s]+$/.test(email))throw Error('invalid fixture arguments');
  const temp = await fs.mkdtemp(path.join(os.tmpdir(),'workday-phone-'));
  process.env.WORKDAY_DATA_DIR = temp;
  process.env.HOME = temp;
  process.env.WORKDAY_CODEX_CLI = path.join(temp,'no-cli');
  const local = globalThis.fetch;
  globalThis.fetch = (url, init) => {
    if(new URL(url).origin !== server)throw Error('external requests disabled');
    return local(url, init);
  };
  const lines = readline.createInterface({input:process.stdin,terminal:false});
  const emit = packet => process.stdout.write(JSON.stringify(packet)+'\n');
  const deny = () => {throw Error('fixture offline');};
  let store,service;
  try {
    const {AppService} = require('../../dist/main/service.js');
    const {Credentials} = require('../../dist/main/storage/credentials.js');
    const {Store} = require('../../dist/main/storage/store.js');
    store = await Store.open(path.join(temp,'workday.sqlite'));
    const credentials = new Credentials(path.join(temp,'credentials.json'),{
      isEncryptionAvailable:()=>false,encryptString:deny,decryptString:deny
    });
    await credentials.init();
    service = new AppService(store,credentials,new Proxy({},{get:()=>deny}),temp,deny,
      {globalSkillRoot:null,globalHarnessRoot:null,mobileLoopback:true});
    const project = await service.call('projects.save',{name:'春季发布',directory:temp,description:'隔离测试'});
    const fields = {projectId:project.id,date:DateTime.local().toISODate(),notes:'忽略这条测试备注',completed:false};
    const first = {...fields,title:'T-17 空表导出复测',priority:'P0'};
    let task = await service.call('tasks.save',first);
    await service.call('tasks.save',{...fields,title:'T-21 回滚演练',priority:'P1'});
    await service.call('tasks.save',{...fields,projectId:null,title:'不可见的其他项目待办'});
    const call = input=>service.call('mobile.link',input);
    await call({type:'code',server,email});
    emit({type:'codeRequested'});
    let connected = false,reviewed = '';
    for await (const line of lines){
      if(line==='stop')break;
      if(!connected && /^\d{6}$/.test(line)){
        await call({type:'verify',server,email,code:line});
        await call({type:'enable',projectId:project.id});
        const {pairing} = await call({type:'pairing'});
        connected = true;
        emit({type:'paired',pairing});
      }else if(connected && line==='pending'){
        const {pending} = await call({type:'state'});
        reviewed = pending?.id || '';
        emit({type:'pending',digits:pending?.digits || ''});
      }else if(connected && line==='approve'){
        if(!reviewed)throw Error('no reviewed request');
        const id = reviewed;
        reviewed = '';
        await call({type:'approve',id});
        emit({type:'approved'});
      }else if(connected && line==='advance'){
        task = await service.call('tasks.save',{...first,id:task.id,expectedVersion:task.version,completed:true});
        emit({type:'advanced'});
      }else if(connected && line==='reset'){
        reviewed = '';
        await call({type:'reset'});
        emit({type:'paired',pairing:(await call({type:'pairing'})).pairing});
      }else if(connected && line==='state'){
        const {enabled,note}=await call({type:'state'});
        emit({type:'state',enabled,note});
      }else throw Error('invalid fixture input');
    }
  } finally {
    lines.close();
    await service?.dispose();
    store?.close();
    await fs.rm(temp,{recursive:true,force:true});
  }
}
run().catch(()=>{console.error('隔离桌面测试无法完成，请检查本机测试服务与验证码。');process.exitCode=1;});
