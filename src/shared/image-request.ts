/** The same intent gate is used by the composer and host. It never executes a tool. */
export function isImageRequest(text:string){
 if(/为什么|为何|如何|怎么|解释|原理|失败原因|不能|不要|别(?:再|去)?(?:生图|生成|画)|(?:修改|修复|调整|设计).*(?:按钮|界面|功能|入口|工具)|(?:生图|生成图片).*(?:失败|报错)/.test(text))return false;
 if(/^\s*(?:(?:请|帮我|给我|麻烦)\s*)*生一?[个张]图(?:[\s，,。.!！:：、]|$)/u.test(text))return true;
 return /(?:生图|生成(?:一张|图片|图像|\s*\d+\s*帧)|画(?:一张|个)|绘制|(?:generate|create|draw)\s+(?:an?\s+)?(?:image|picture|illustration|\d+\s*frames))/i.test(text);
}
