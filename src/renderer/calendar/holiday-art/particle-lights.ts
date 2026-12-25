export type Brush = CanvasRenderingContext2D;
export const tau = Math.PI * 2;

export function smooth(a: number, b: number, t: number) {
  const u = Math.max(0, Math.min(1, (t - a) / (b - a)));
  return u * u * (3 - 2 * u);
}

// Batch the thousands of tiny lights into one transparent layer. Fractional
// coverage keeps the dimmest subpixel particles visible during a slow rotation.
export function particleLayer(ctx: Brush) {
  const buffer = document.createElement('canvas');
  const brush = buffer.getContext('2d')!;
  let image: ImageData;
  let scale = 1;
  function begin(ratio: number) {
    scale = ratio;
    const { width, height } = ctx.canvas;
    if (!image || image.width !== width || image.height !== height) {
      buffer.width = width;
      buffer.height = height;
      image = brush.createImageData(width, height);
    } else image.data.fill(0);
  }
  function dot(x: number, y: number, size: number, color: number, opacity: number) {
    const { width, height, data } = image;
    const left = width / 2 + x * scale, top = height / 2 + y * scale;
    const right = Math.min(width, left + size * scale), bottom = Math.min(height, top + size * scale);
    for (let j = Math.max(0, Math.floor(top)); j < bottom; j++) {
      const light = 255 * opacity * (Math.min(j + 1, bottom) - Math.max(j, top));
      for (let i = Math.max(0, Math.floor(left)); i < right; i++) {
        const a = light * (Math.min(i + 1, right) - Math.max(i, left));
        const k = (j * width + i) * 4;
        const prev = data[k + 3];
        const sum = Math.min(255, prev + a);
        if (sum < .5) continue;
        data[k] = (prev * data[k] + a * (color >> 16)) / sum;
        data[k + 1] = (prev * data[k + 1] + a * ((color >> 8) & 255)) / sum;
        data[k + 2] = (prev * data[k + 2] + a * (color & 255)) / sum;
        data[k + 3] = sum;
      }
    }
  }
  function flush() {
    brush.putImageData(image, 0, 0);
    ctx.save();
    ctx.resetTransform();
    ctx.globalAlpha = 1;
    ctx.drawImage(buffer, 0, 0);
    ctx.restore();
  }
  return { begin, dot, flush };
}

// Soft highlights are cached once per scene rather than blurred for each particle.
function halo(rgb: string) {
  const sprite = document.createElement('canvas');
  sprite.width = sprite.height = 128;
  const ctx = sprite.getContext('2d')!;
  const light = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (const [r, alpha] of [[0, 1], [.055, .78], [.16, .36], [.36, .14], [.68, .04], [1, 0]]) {
    light.addColorStop(r, 'rgba(' + rgb + ',' + alpha + ')');
  }
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, 128, 128);
  return sprite;
}

export function lights(ctx: Brush, dark: boolean) {
  const colors = dark ? {
    ice: halo('169,222,255'), gold: halo('255,176,70'),
    mint: halo('42,214,169'), ruby: halo('244,43,48'),
  } : {
    ice: halo('110,145,132'), gold: halo('205,135,49'),
    mint: halo('24,96,76'), ruby: halo('172,64,42'),
  };
  function glow(color: keyof typeof colors, x: number, y: number, r: number, alpha: number, ry = r) {
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.drawImage(colors[color], x - r, y - ry, r * 2, ry * 2);
  }

  function star(x: number, y: number, r: number, alpha: number, gold = true) {
    glow(gold ? 'gold' : 'ice', x, y, r * 2.65, alpha * .85);
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.fillStyle = dark ? (gold ? '#fff3c0' : '#e2faff') : (gold ? '#b57429' : '#567c72');
    const core = Math.min(r * .35, 2.25);
    ctx.fillRect(x - core / 2, y - core / 2, core, core);
    ctx.beginPath();
    ctx.moveTo(x, y - r);
    const k = core * .57;
    ctx.lineTo(x + k, y - k);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x + k, y + k);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - k, y + k);
    ctx.lineTo(x - r, y);
    ctx.lineTo(x - k, y - k);
    ctx.fill();
  }
  return { glow, star };
}

export function randomSource(seed: number) {
  return () => {
    seed = Math.imul(1664525, seed) + 1013904223;
    return (seed >>> 0) / 4294967296;
  };
}
