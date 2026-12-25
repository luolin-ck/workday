import { tau, type Brush } from './particle-lights';

export function goldStar(ctx: Brush) {
  ctx.save();
  ctx.globalCompositeOperation = 'source-over';
  ctx.globalAlpha = .94;
  for (let i = 0; i < 8; i++) {
    const length = i % 2 ? 17 : 29;
    for (const sign of [-1, 1]) {
      ctx.fillStyle = sign > 0 ? '#e9a044' : '#ffedaf';
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(sign * 3.4, -8.2);
      ctx.lineTo(0, -length);
      ctx.fill();
    }
    ctx.rotate(tau / 8);
  }
  ctx.restore();
}

// Draw an orthographically projected box, with the ribbon continuing across each face.
export function present(ctx: Brush, x: number, y: number, size: number, tilt: number, spin: number, green: boolean) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(tilt);
  ctx.scale(size, size);
  const ribbon = green ? '#ffe3a4' : '#fff0ca';
  const a = Math.cos(spin), b = Math.sin(spin);
  const left = -a * .5 + b * .5, top = (a + b) * .21 - .47;
  function face(dx: number, dy: number, ex: number, ey: number, color: string, lid: boolean) {
    ctx.save();
    ctx.transform(dx, dy, ex, ey, left, top);
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    if (!lid) {
      ctx.fillStyle = '#21001269';
      ctx.fillRect(0, .19, 1, .065);
      ctx.fillStyle = '#ffedcc40';
      ctx.fillRect(0, 0, 1, .16);
    }
    ctx.fillStyle = ribbon;
    ctx.fillRect(.39, 0, .22, 1);
    if (lid) ctx.fillRect(0, .39, 1, .22);
    ctx.restore();
  }
  face(a, -b * .42, 0, .94, green ? '#14987e' : '#df3242', false);
  face(-b, -a * .42, 0, .94, green ? '#04635b' : '#921935', false);
  face(a, -b * .42, -b, -a * .42, green ? '#39b592' : '#ff6472', true);
  ctx.strokeStyle = ribbon;
  ctx.lineWidth = .08;
  ctx.beginPath();
  ctx.moveTo(0, -.44);
  ctx.bezierCurveTo(-.74, -.39, -.3, -1, 0, -.44);
  ctx.bezierCurveTo(.74, -.39, .3, -1, 0, -.44);
  ctx.stroke();
  ctx.restore();
}
