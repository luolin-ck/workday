import {createRequire} from 'node:module';
import {expect,it,vi} from 'vitest';

const {verifyCaptureContinuity}=createRequire(import.meta.url)('../../scripts/release/package-delta.cjs');
const pin='A'.repeat(64);
const clients=['','desktop-window','cua-driver','meeting-input'];
const file=(app:string,name:string)=>name?app+'/Contents/Resources/app/native/'+name:app;
const requirement=(name:string)=>'identifier "local.workday.desktop'+(name?'.'+name:'')+'" and certificate root = H"'+'b'.repeat(40)+'"';

it('checks the new app and capture clients against their own previous designated requirements',()=>{
  const identities=new Map(clients.map(name=>[file('/old',name),requirement(name)]));
  const codesign=vi.fn((action:string,_option:string,path:string)=>{
    if(action==='--display')return 'designated => '+identities.get(path)+'\n';
  });
  verifyCaptureContinuity('/old','/new',pin,codesign);
  for (const name of clients) {
    expect(codesign).toHaveBeenCalledWith('--verify','--strict','-R='+requirement(name),file('/new',name));
  }
});

it.each(clients)('blocks publication if codesign rejects a changed client %#',name=>{
  const codesign=(action:string,...args:string[])=>{
    if(action==='--display')return 'designated => '+requirement(name);
    if(args.at(-1)===file('/new',name))throw Error('previous requirement failed');
  };
  expect(()=>verifyCaptureContinuity('/old','/new',pin,codesign)).toThrow('previous requirement failed');
});

it('refuses an unrecognized previous requirement instead of passing it to codesign',()=>{
  const codesign=vi.fn(()=>'designated => '+requirement('')+' or true');
  expect(()=>verifyCaptureContinuity('/old','/new',pin,codesign)).toThrow(/签名要求/);
  expect(codesign).toHaveBeenCalledTimes(1);
});

it.each(['# designated => cdhash H"'+'c'.repeat(40)+'"\n',
  'designated => identifier "local.workday.desktop" and anchor apple generic and certificate leaf[subject.OU] = "AAAAAAAAAA"'
])('permits migration from ad hoc or Developer ID to a self-signed build %#',previous=>{
  const codesign=vi.fn(()=>previous);
  verifyCaptureContinuity('/old','/new',pin,codesign);
  expect(codesign).toHaveBeenCalledTimes(1);
});

it('permits upgrading to Developer ID',()=>{
  const codesign=vi.fn();
  verifyCaptureContinuity('/old','/new','',codesign);
  expect(codesign).not.toHaveBeenCalled();
});
