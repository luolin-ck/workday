const path = require('node:path');

// Registry and chat tests visit the canvas on the way to the read-only viewer.
// Keep the original IPC handlers and avoid connecting to a personal ComfyUI server.
function offlineCanvas(beforeEntry = '', root = path.resolve(__dirname, '../..')) {
  const runtime = path.join(root, 'dist/main/comfy/runtime.js');
  return `${beforeEntry}
    ;require(${JSON.stringify(runtime)}).ComfyRuntime.prototype.connect = async () => {
      throw new Error('ComfyUI offline in the conversation workflow fixture');
    };`;
}

async function openConversationFlows(page) {
  const navigation = page.getByRole('navigation', {name:'全局导航'});
  await navigation.getByRole('button', {name:'工作流', exact:true}).click();
  await page.getByRole('button', {name:'对话流程', exact:true}).click();
  await page.getByRole('complementary', {name:'对话流程目录', exact:true}).waitFor();
}

module.exports = {offlineCanvas, openConversationFlows};
