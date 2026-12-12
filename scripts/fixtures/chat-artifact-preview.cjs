const assert = require('node:assert/strict');
const {deflateSync} = require('node:zlib');
const {setTimeout:sleep} = require('node:timers/promises');

// The 6×4 sheet exercises the native encoder; a 1×1 sheet is the still PNG.
function sheet(cell = 8, columns = 6, rows = 4) {
  const width = columns * cell, height = rows * cell, stride = width * 4 + 1;
  const cat = [
    '   oo      oo   ', '   ooo    ooo   ', '   oooooooo o   ', '   ooOooooOoo   ',
    '   oooWwwWooo   ', '    ooowwooo  oo', '     oooooo   oo', '    oooowwoo  oo',
    '   ooooowwooooo ', '   ooooowwoooo  ', '   ooooowwoo    ', '    oo    oo    ',
  ];
  const palette = {o:[230,144,63],O:[47,39,36],W:[251,229,183],w:[250,203,138]};
  function chunk(name, bytes) {
    const type = Buffer.from(name);
    const size = Buffer.alloc(4), checksum = Buffer.alloc(4);
    size.writeUInt32BE(bytes.length);
    let crc = 0xffffffff;
    for (const value of Buffer.concat([type, bytes])) {
      crc ^= value;
      for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
    checksum.writeUInt32BE((crc ^ 0xffffffff) >>> 0);
    return Buffer.concat([size, type, bytes, checksum]);
  }
  const header = Buffer.alloc(13), pixels = Buffer.alloc(stride * height);
  header.writeUInt32BE(width);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const frame = Math.floor(y / cell) * columns + Math.floor(x / cell);
      const pixel = y * stride + 1 + x * 4;
      const dx = (x % cell) / cell, dy = (y % cell) / cell;
      const jump = (1 - Math.cos(2 * Math.PI * frame / 24)) / 2;
      const col = Math.floor((dx - .17) * 24), row = Math.floor((dy - .37 + .25 * jump) * 24);
      const shadow = ((dx - .51) / (.21 - .08 * jump)) ** 2 + ((dy - .9) / .025) ** 2 < 1;
      const progress = rows>1 && dy>=.965 && dx < (frame+1)/24;
      const color = cell===8 ? [frame*9+(x%8)*2,frame*5+(y%8)*4,200-frame*5] :
        palette[cat[row]?.[col]] || (progress ? [91,125,110] : shadow ? [196,198,180] : [245,241,227]);
      pixels[pixel] = color[0];
      pixels[pixel + 1] = color[1];
      pixels[pixel + 2] = color[2];
      pixels[pixel + 3] = 255;
    }
  }
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'), chunk('IHDR',header), chunk('IDAT',deflateSync(pixels)), chunk('IEND',Buffer.alloc(0))]);
}

async function readInlineImage(card, expected) {
  await card.scrollIntoViewIfNeeded();
  const image = card.locator('img');
  await image.waitFor({state:'visible'});
  await image.scrollIntoViewIfNeeded();
  const size = await image.evaluate(async img=>{
    await img.decode();
    const rect=img.getBoundingClientRect();
    const hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);
    return {width:img.naturalWidth,height:img.naturalHeight,cssWidth:rect.width,cssHeight:rect.height,
      direct:!!hit && hit.closest('button')===img.closest('button'),source:img.currentSrc.split(';')[0]};
  });
  assert.deepEqual([size.width,size.height,size.source],[expected.width,expected.height,'data:'+expected.mime]);
  assert.ok(size.cssWidth>0 && size.cssHeight>0 && size.direct, 'Image must be visible and directly clickable');
  return size;
}

// Observe the actual WebContentsView attached to this window after a real button click.
async function readPreview(app, page, name, expected) {
  const windowId = await (await app.browserWindow(page)).evaluate(window => window.id);
  const end = Date.now() + 12000;
  let last;
  while (Date.now() < end) {
    last = await app.evaluate(async ({BrowserWindow}, id) => {
      const win = BrowserWindow.fromId(id);
      const guest = win.contentView.children.find(view => view.getVisible() && view.webContents && view.webContents !== win.webContents && !view.webContents.isDestroyed());
      if (!guest) return null;
      const wc = guest.webContents;
      const info = await wc.executeJavaScript(`({width: document.images[0]?.naturalWidth, height: document.images[0]?.naturalHeight, heading: document.querySelector('h1')?.textContent, bridge: typeof window.workday, node: typeof require, mime: document.contentType})`).catch(() => ({}));
      return {...info, id:wc.id, url:wc.getURL(), bounds:guest.getBounds()};
    }, windowId);
    if (last?.url.startsWith('workday-preview://') && decodeURIComponent(new URL(last.url).pathname) === '/'+name
        && Object.entries(expected).every(([key,value]) => last[key] === value)) {
      assert.equal(last.bridge, 'undefined');
      assert.equal(last.node, 'undefined');
      assert.ok(last.bounds.width > 0 && last.bounds.height > 0);
      return last;
    }
    await sleep(40);
  }
  throw Error('Preview did not paint '+name+' '+JSON.stringify({expected,last}));
}

module.exports = {sheet,readPreview,readInlineImage};
