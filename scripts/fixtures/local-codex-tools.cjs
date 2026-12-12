const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const fs=require('node:fs/promises');
const path=require('node:path');

// Use the tested CLI binary's own catalog. The fixture's only inference endpoint is loopback.
async function modelCatalogSetting(cli,home,model){
 const {models}=JSON.parse(execFileSync(cli,['debug','models','--bundled'],{cwd:home,encoding:'utf8',maxBuffer:8_000_000}));
 const entry=models.find(item=>item.slug===model);
 assert.equal(entry?.tool_mode,'code_mode_only','Expected an installed code_mode_only model');
 const file=path.join(home,'fixture-models.json');
 await fs.writeFile(file,JSON.stringify({models:[entry]}));
 return 'model_catalog_json='+JSON.stringify(file);
}

function workdayDirectTools(body){
 const declarations=[...(body.tools??[]),...(body.input??[]).filter(item=>item.type==='additional_tools').flatMap(item=>item.tools??[])];
 return declarations.find(tool=>tool.type==='namespace'&&tool.name==='workday')?.tools??[];
}

module.exports={modelCatalogSetting,workdayDirectTools};
