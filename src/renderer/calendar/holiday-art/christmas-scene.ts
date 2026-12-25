import { goldStar, present } from './christmas-lights';
import { lights, particleLayer, randomSource, smooth, tau, type Brush } from './particle-lights';

export const wish = '愿圣诞树上的每盏灯，都照亮一个心愿';
const { sin, cos, pow, PI } = Math;
const tip = 128, height = 478, radius = 178;

function pine(random: () => number, dark: boolean) {
  const colors = dark
    ? [0x0b9570, 0x1cb488, 0x66d092, 0xc0ffdd, 0xffebb9]
    : [0x123e33, 0x1d5c49, 0x40866d, 0x95b59a, 0xb07b39];
  const layers = colors.map(color => ({ color, points: [] as {
    x: number; y: number; z: number; size: number; burst: number; sway: number; phase: number;
  }[] }));
  // Spiral phyllotaxis. Each bough has a drooping spine and short sprays of needles.
  for (let i = 1; i <= 290; i++) {
    const h = pow(i / 290, .72);
    const angle = i * 2.39996;
    const length = radius * pow(h, .84) * (.8 + random() * .21);
    for (let n = 0; n < 64; n++) {
      const u = Math.sqrt(random());
      const side = (random() - .5) * (1.4 - u);
      const a = angle + side * .65;
      const r = length * (u + (random() - .5) * .13);
      const y = h * height - length * (.48 * (1 - u) + .13 * Math.abs(side)) + (random() - .5) * 18;
      const tint = Math.floor(random() ** 2 * 4 + u * .85);
      layers[tint].points.push({
        x: cos(a) * r, y, z: sin(a) * r, size: .45 + random() ** 2 * 1.55,
        burst: .25 + 3 * random(), sway: (random() - .5) * 700, phase: random() * tau,
      });
    }
  }
  return layers;
}

export function createChristmasScene(ctx: Brush, dark: boolean) {
  const random = randomSource(1225);
  const branches = pine(random, dark);
  const { glow, star } = lights(ctx, dark);
  const blend = dark ? 'lighter' : 'source-over';
  const particles = particleLayer(ctx);
  const dust = Array.from({ length: 1400 }, () => ({
    x: random() - .5, y: random() - .5, z: random(), phase: random() * tau,
  }));
  const decorations = Array.from({ length: 430 }, (_, i) => ({
    h: Math.sqrt((i + .5) / 448), angle: i * 2.39996 + random() * .78, phase: random() * tau,
    r: .64 + .32 * random(), size: random(), color: Math.floor(3 * random()),
  }));
  const trail = Array.from({ length: 1900 }, (_, i) => ({
    h: i / 1900, f: random(), y: (random() - .5) * (random() * 19 + 1), phase: random() * tau,
  }));

  function needles(t: number, turn: number, treeX: number) {
    const c = cos(turn), s = sin(turn);
    const forming = 1 - smooth(.04, 1.98, t);
    const body = smooth(.25, 1.9, t);
    if (dark) {
      glow('mint', 0, 348, 254, .27 * body, 390);
      glow('mint', 0, 487, 318, .16 * body, 215);
    } else {
      // On paper, keep the pine wash inside the branches and leave the margins clear.
      for (let i = 1; i <= 10; i++) {
        glow('mint', 0, tip + 46 * i, 30 + 18 * i, body * .58, 60 + i * 6);
      }
    }
    for (const { color, points } of branches) {
      for (const p of points) {
        const z = p.x * s + p.z * c;
        const depth = 1 / (1 - z / 1500);
        const near = Math.max(0, Math.min(1, .44 + z / (p.y * .7 + 30)));
        const twinkle = sin(t * 3 + p.phase);
        const size = p.size * depth * (1 + forming * p.burst * .36) * (dark ? 1 : 1.28);
        const spread = forming * p.burst;
        const x = (p.x * c - p.z * s) * depth * (1 + spread * 1.4) + forming * 163 * sin(p.phase + t * 2);
        const y = tip + 244 + (p.y - 244) * depth + p.sway * forming;
        const alpha = (.28 + .52 * near + twinkle * .16) * (1 - .2 * forming);
        particles.dot(treeX + x, y - 400, size, color, alpha);
      }
    }
  }

  function ornaments(t: number, turn: number) {
    const appear = smooth(.09, 1.46, t);
    const shift = 1 - smooth(.07, 1.97, t);
    for (const [i, p] of decorations.entries()) {
      const a = turn + p.angle;
      const z = sin(a);
      if (z <= -.32) continue;
      const r = pow(p.h, .84) * p.r * radius;
      const scale = 1 / (1 - z * r / 1500);
      const x = cos(a) * r * scale * (1 + 2 * shift) + shift * 301 * sin(p.phase);
      const y = tip + 244 + (p.h * height - 244) * scale + shift * 395 * cos(p.phase);
      const alpha = appear * smooth(-.32, .4, z);
      const flash = pow(.5 + .5 * sin(p.phase + t * 3), 9);
      if (i % 6 === 0) {
        const size = (2.6 + p.size * 4.1) * scale;
        glow(p.color === 0 ? 'ruby' : 'gold', x, y, 4 * size, alpha * .34);
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = alpha;
        const ball = ctx.createRadialGradient(x - size * .32, y - size * .4, 0, x, y, size);
        ball.addColorStop(0, '#fffbdf');
        ball.addColorStop(.27, ['#ff6553', '#ffce67', '#f8fcff'][p.color]);
        ball.addColorStop(.83, ['#a50d26', '#ac5e1c', '#2c8783'][p.color]);
        ball.addColorStop(1, ['#ff994e', '#ffe1a1', '#a6efe3'][p.color]);
        ctx.fillStyle = ball;
        ctx.beginPath();
        ctx.arc(x, y, size, 0, tau);
        ctx.fill();
        ctx.globalCompositeOperation = blend;
      } else {
        star(x, y, 2 + p.size * 3 + flash * 8, alpha * (.73 + flash * .27), i % 4 !== 0);
      }
    }
  }

  // The leading spark climbs around the tree. Fade the back half of each turn
  // through the needles, so the strand reads as a helix from every angle.
  function garland(t: number, turn: number) {
    const lead = smooth(1.83, 3.76, t);
    const bloom = smooth(1.95, 3.45, t) * (1 - smooth(5.35, 6.5, t));
    const base = smooth(.8, 2.05, t);
    let lastX = 0, lastY = 0;
    for (const p of trail) {
      const a = p.h * tau * 4.55 + turn;
      const z = sin(a);
      const front = smooth(-.42, .09, z);
      const power = (.35 + .65 * front) * (.4 * base + (p.h < lead ? .6 * bloom : 0));
      const radiusAt = (1 - p.h) ** .87 * (radius + 5) + 3;
      const scale = 1 / (1 - z * radiusAt / 2200);
      const cx = cos(a) * radiusAt * scale;
      const cy = tip + height * (1 - p.h) - 5 + z * radiusAt * .084;
      if (p.h > 0 && p.h < lead && bloom > 0) {
        ctx.globalAlpha = (.46 + .4 * front) * bloom;
        ctx.lineWidth = .9 + front * .7;
        ctx.strokeStyle = dark ? '#fff5d7' : '#bd863f';
        ctx.beginPath();
        ctx.moveTo(lastX, lastY);
        ctx.lineTo(cx, cy);
        ctx.stroke();
        if (p.f > .5) glow('gold', cx, cy, 19, power * .146 * bloom * (1 - p.h * .86));
      }
      lastX = cx;
      lastY = cy;
      const x = cx + cos(a) * p.y, y = cy + p.y;
      const size = .54 + p.f * 1.24;
      ctx.globalAlpha = power * (.8 + .2 * sin(p.phase + t * 5));
      ctx.fillStyle = p.f > .38 ? '#ffe8b3' : dark ? '#ffb85b' : '#99692d';
      ctx.fillRect(x, y, size, size);
      if (p.f > .84) glow('gold', x, y, 12, power * .52);
      if (p.f > .967) star(x, y, 8, power);
    }
    if (lead > 0 && lead < 1) {
      const a = lead * tau * 4.55 + turn;
      const r = (1 - lead) ** .87 * (radius + 5) + 3;
      const k = 1 / (1 - sin(a) * r / 2200);
      const x = r * cos(a) * k, y = tip + height * (1 - lead) - 5 + sin(a) * r * .084;
      const shine = .54 + .46 * smooth(-.9, 0, sin(a));
      glow('gold', x, y, 77, shine);
      star(x, y, 22, shine);
    }
  }

  function treetop(t: number) {
    const ignition = smooth(1.13, 1.78, t);
    if (!ignition) return;
    const flash = Math.exp(-(((t - 3.76) * 5) ** 2));
    const size = ignition * (1 + .06 * sin(t * 4) + .55 * flash);
    ctx.save();
    ctx.translate(0, tip - 10);
    ctx.scale(size, size);
    glow('gold', 0, 0, 97, .67 + .32 * flash);
    glow('gold', 0, 0, 127 + 178 * flash, .49, 4);
    goldStar(ctx);
    star(0, 0, 16, .83);
    ctx.restore();
    const heart = smooth(7.55, 8.76, t);
    if (heart > 0) {
      for (let i = 0; i <= heart * 232; i++) {
        const a = PI + i / 232 * tau;
        const x = 27 * sin(a) ** 3;
        const y = tip - 65 - 1.62 * (13 * cos(a) - 5 * cos(2 * a) - 2 * cos(3 * a) - cos(4 * a));
        ctx.fillStyle = dark ? '#ffdba3' : '#9e6027';
        ctx.globalAlpha = .35 + .32 * cos(i * 17 - 4 * t);
        ctx.fillRect(x, y, 1.38, 1.38);
        if (i % 5 === 0) glow('gold', x, y, 9, .32);
        if (i === Math.floor(heart * 232)) star(x, y, 8, 1 - heart);
      }
    }
  }

  function reflection(t: number) {
    const light = smooth(.21, 1.94, t);
    const warm = smooth(2.1, 3.94, t) * (1 - smooth(5.4, 6.52, t));
    glow('mint', 0, 621, 336, light * .32, 75);
    glow('gold', 0, 631, 264, light * .16 + warm * .65, 69);
    for (const p of dust) {
      const w = p.y + .5;
      const x = p.x * (444 - w * 180) + sin(p.phase + t * 1.6) * 3;
      const y = 604 + w * 98 + cos(x / 93) * 11;
      ctx.globalAlpha = light * (1 - w) * (.15 + .12 * sin(3 * t + p.phase)) * (.63 + warm);
      ctx.fillStyle = p.z < .65 - .46 * warm ? (dark ? '#71fbe5' : '#327257') : (dark ? '#ffd794' : '#aa6d35');
      ctx.fillRect(x, y, p.z * 19 + 1, .4 + p.z * .5);
    }
  }

  function stardust(t: number, w: number, h: number) {
    for (const [i, p] of dust.entries()) {
      const x = p.x * w + 6 * sin(p.phase + t * .42);
      const y = ((p.y + 1.5 + t * (.004 + p.z ** 4 * .034)) % 1 - .5) * h;
      const dim = 1 - smooth(6, 7.3, t) * smooth(0, 150, x) * (1 - smooth(59, 134, Math.abs(y)));
      const alpha = (.18 + p.z * .45 + .16 * sin(p.phase + t * 2)) * dim;
      const size = .44 + p.z ** 5 * 1.36;
      particles.dot(x, y, size, dark ? 0xfff2c5 : 0xad874d, alpha);
      if (i % 46 === 0) star(x, y, 2 + 5 * p.z, alpha, false);
    }
  }

  function firework(age: number, x: number, y: number, radius: number) {
    if (age <= 0 || age > 1.94) return;
    glow('gold', x, y, radius, .52 * Math.exp(-age * 5));
    for (let i = 0; i < 147; i++) {
      const p = dust[i];
      const angle = p.phase;
      const life = 1 - smooth(.65, 1.32 + p.z * .61, age);
      if (life === 0) continue;
      const r = radius * (.72 + .49 * p.x);
      for (let j = 0; j < 18; j++) {
        const a = age - j * (.018 + .012 * age);
        if (a <= 0) break;
        const d = r * (1 - Math.exp(-2.7 * a));
        const px = x + d * cos(angle), py = y + d * sin(angle) + 46 * a * a;
        const alpha = life * (1 - j / 18) ** 1.5 * (.79 + .21 * sin(a * 20 + p.phase));
        if (j === 0) glow(i % 5 ? 'gold' : 'ice', px, py, 9, alpha);
        particles.dot(px, py, 1.6, dark ? 0xffcf84 : 0xb3792d, alpha);
      }
    }
  }

  function shower(t: number, w: number) {
    if (t < 3.54 || t > 6.63) return;
    const fall = t - 3.54;
    for (let i = 0; i < 722; i++) {
      const p = dust[i];
      const a = fall * (.59 + p.z * .37) - p.y - .46;
      if (a < 0 || a > 2.12) continue;
      const depth = .4 + p.z ** 4 * 1.3;
      const x = (p.x < 0 ? -1 : 1) * (.095 + Math.abs(p.x) * .93) * w * (1 - Math.exp(-a * 4))
        + 36 * sin(a * 3 + p.phase);
      const y = -228 - sin(p.phase) * 309 * (1 - Math.exp(-a * 5)) + 274 * a * a - 119 * a;
      const size = (7 + 7 * cos(p.phase) ** 2) * depth;
      const alpha = smooth(0, .32, a) * (1 - smooth(1.13, 2, a)) * (1 - smooth(5.65, 6.63, t));
      if (i % 9 === 0) {
        ctx.globalCompositeOperation = 'source-over';
        ctx.globalAlpha = alpha;
        present(ctx, x, y, size * 1.32, sin(p.phase + a * 2) * .61, .75 + .5 * cos(p.phase + a * 2.5), i % 2 === 0);
        ctx.globalCompositeOperation = blend;
      } else {
        star(x, y, size * .39, alpha * (.4 + p.z * .57), i % 5 === 0);
      }
    }
  }

  function lettering(t: number, width: number, treeX: number) {
    if (t < 6.04) return;
    const pen = smooth(7, 8.73, t);
    ctx.save();
    const scale = Math.min(1, width / 1140);
    ctx.textAlign = 'center';
    ctx.font = '66px "Snell Roundhand", "Apple Chancery", cursive';
    const script = 'Merry Christmas';
    const length = Math.min(492, ctx.measureText(script).width + 48);
    const center = .198 * width;
    // Carry one light from the treetop to the first stroke of the greeting.
    if (t < 7.42) {
      for (let i = 0; i < 80; i++) {
        const u = smooth(6.04, 7, t - i * .005);
        if (!u || u === 1) continue;
        const x = treeX * (1 - u) + (center - length * scale / 2) * u + 93 * sin(PI * u);
        const y = (tip - 410) * (1 - u) - 31 * u - 65 * sin(PI * u * 1.4) * (1 - u);
        const fade = 1 - i / 80;
        if (!i) star(x, y, 16, fade);
        else glow('gold', x + dust[i].x * i * .36, y + dust[i].y * i * .38, 6, fade);
      }
    }
    ctx.translate(center, -5);
    ctx.scale(scale, scale);
    const x = length * (pen - .5);
    ctx.save();
    ctx.beginPath();
    ctx.rect(-length / 2, -110, length * pen, 151);
    ctx.clip();
    ctx.fillStyle = dark ? '#fff4d7' : '#80512b';
    ctx.globalAlpha = .98;
    ctx.shadowColor = dark ? '#ffa84399' : '#fff9eb';
    ctx.shadowBlur = 12;
    ctx.fillText(script, 0, -9, length - 48);
    ctx.restore();
    if (pen > 0 && pen < 1) star(x, -26 + 11 * sin(pen * tau * 12), 14, 1 - smooth(.93, 1, pen));
    const reveal = smooth(8.12, 9.38, t);
    ctx.font = '21px "Songti SC", "STSong", serif';
    ctx.letterSpacing = '2px';
    ctx.fillStyle = dark ? '#ffe6bb' : '#473426';
    ctx.globalAlpha = reveal;
    ctx.fillText(wish, 0, 57 + (1 - reveal) * 8);
    ctx.restore();
  }

  return function paint(elapsedMs: number) {
    const t = elapsedMs / 1000;
    const { width, height } = ctx.canvas;
    const ratio = Math.min(height / 800, width / 950);
    const w = width / ratio, h = height / ratio;
    const stage = Math.min(w, 1280);
    const treeX = -stage * .196 * smooth(6.05, 7.59, t);
    particles.begin(ratio);
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(ratio, ratio);
    ctx.globalCompositeOperation = blend;
    stardust(t, w, h);
    const spread = Math.min(386, w * .316);
    firework(t - 3.61, -spread, -158, 190);
    firework(t - 3.89, spread, -175, 167);
    firework(t - 4.58, -spread * 1.21, -63, 119);
    ctx.save();
    ctx.translate(treeX, -400);
    const turn = .41 * t + 1.97 * smooth(0, 2.32, t);
    reflection(t);
    needles(t, turn, treeX);
    particles.flush();
    ornaments(t, turn);
    garland(t, turn);
    treetop(t);
    ctx.restore();
    shower(t, w);
    lettering(t, stage, treeX);
    ctx.restore();
  };
}
