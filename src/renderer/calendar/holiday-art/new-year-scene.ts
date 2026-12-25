import { lights, particleLayer, randomSource, smooth, tau, type Brush } from './particle-lights';

export const wish = '愿新的一年，所期皆如愿，所行皆坦途';
const { sin, cos, PI } = Math;
const midnight = 3.6;
const yearY = -83;

const digitHeight = 206;
const numeralFont = '286px Didot, "Bodoni 72", "Times New Roman", serif';

function layoutYear(year: string) {
  const clock = year.indexOf('0');
  const widths = [...year].map((_, i) => i === clock ? 224 : 146);
  const gap = 32;
  let left = -(widths.reduce((a, b) => a + b, 0) + gap * (widths.length - 1)) / 2;
  const digits = widths.map((width, i) => {
    const x = left + width / 2;
    left += width + gap;
    return { text: year[i], x, width, clock: i === clock };
  });
  return { clock: digits[clock], digits: digits.filter(d => !d.clock) };
}

type Digit = ReturnType<typeof layoutYear>['digits'][number];

// Sample the installed typeface locally, once per replay. The clock takes the
// place of the first zero. Years with no zero keep all four numeral shapes.
function numeral(digit: Digit, random: () => number) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 360;
  const mask = canvas.getContext('2d')!;
  mask.font = numeralFont;
  const measure = mask.measureText(digit.text);
  const w = Math.ceil(measure.actualBoundingBoxLeft + measure.actualBoundingBoxRight);
  const h = Math.ceil(measure.actualBoundingBoxAscent + measure.actualBoundingBoxDescent);
  const width = Math.min(digit.width, digitHeight * w / h * 1.12);
  mask.fillText(digit.text, measure.actualBoundingBoxLeft, measure.actualBoundingBoxAscent);
  const data = mask.getImageData(0, 0, w, h).data;
  const points = [];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] < 72 || random() > .69) continue;
      const a = tau * random();
      const r = 105 + random() * 113;
      points.push({
        x: digit.x + (x / w - .5) * width,
        y: yearY + (y / h - .5) * digitHeight,
        startX: r * cos(a), startY: r * sin(a) - 23, depth: random() - .5,
        delay: random() * .64, phase: random() * tau, tint: random(),
      });
    }
  }
  return { ...digit, width, w, h, points, origin: measure.actualBoundingBoxLeft, baseline: measure.actualBoundingBoxAscent };
}

export function createNewYearScene(ctx: Brush, dark: boolean, year: string) {
  const random = randomSource(101);
  const { glow, star } = lights(ctx, dark);
  const particles = particleLayer(ctx);
  const layout = layoutYear(year);
  const digits = layout.digits.map(d => numeral(d, random));
  const brass = dark ? '#ffdda1' : '#996129';
  const pine = dark ? '#b2efda' : '#174f44';
  const ink = dark ? '#ffedd1' : '#483327';
  const gold = dark ? 0xffdb8b : 0xa66b29;
  const teal = dark ? 0x78e6c6 : 0x126051;
  const dust = Array.from({ length: 1160 }, () => ({
    x: random() - .5, y: random() - .5, phase: random() * tau, z: random(),
  }));
  const orbit = Array.from({ length: 3700 }, (_, i) => ({
    angle: random() * tau, drift: random(), phase: random() * tau,
    offset: (random() - .5) * (i % 3 ? 12 : 39), band: i % 5,
  }));

  function circle(r: number, alpha: number, width: number, color: string, arc = 1) {
    ctx.beginPath();
    ctx.arc(0, 0, r, -PI / 2, tau * arc - PI / 2);
    ctx.lineWidth = width;
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.stroke();
  }

  function hand(angle: number, length: number, breadth: number, color: string) {
    ctx.save();
    ctx.rotate(angle);
    ctx.beginPath();
    ctx.moveTo(0, -length);
    ctx.lineTo(breadth, -length * .58);
    ctx.lineTo(1.5, -length * .31);
    ctx.lineTo(2.5, 13);
    ctx.lineTo(0, 21);
    ctx.lineTo(-2.5, 13);
    ctx.lineTo(-1.5, -length * .31);
    ctx.lineTo(-breadth, -length * .58);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
    ctx.restore();
  }

  function dial(t: number, x: number, y: number, scale: number) {
    const sweep = smooth(.08, 1.36, t);
    const opacity = smooth(.34, 1.3, t) * (layout.clock ? 1 : 1 - smooth(midnight, 4.93, t));
    const strike = Math.exp(-(((t - midnight) * 5) ** 2));
    if (opacity === 0 && t > midnight) return;
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale, scale);
    const rim = ctx.createLinearGradient(-177, -150, 174, 165);
    for (const [at, color] of [[0, '#aa6b2a'], [.26, '#ffe5a1'], [.45, '#ac6a27'], [.7, '#eab966'], [1, '#855120']] as const) {
      rim.addColorStop(at, color);
    }
    ctx.fillStyle = dark ? '#1c201f' : '#faf7ee';
    ctx.globalAlpha = opacity * .73;
    ctx.beginPath();
    ctx.arc(0, 0, 178, 0, tau);
    ctx.fill();
    glow('mint', 0, 0, 263, opacity * .14);
    circle(186, opacity * .78, 1.3, brass, sweep);
    circle(159, opacity * .49, 1, brass, sweep);
    circle(107, opacity * .38, 1, pine, smooth(.7, 1.68, t));
    circle(99, opacity * .21, 1, brass, smooth(.7, 1.68, t));
    ctx.beginPath();
    ctx.arc(0, 0, 178, -PI / 2, sweep * tau - PI / 2);
    ctx.lineWidth = 7;
    ctx.strokeStyle = rim;
    ctx.globalAlpha = opacity;
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const hours = ['XII','I','II','III','IV','V','VI','VII','VIII','IX','X','XI'];
    for (let i = 0; i < 60; i++) {
      const a = i / 60 * tau;
      const show = opacity * smooth(0, .23, sweep * 1.23 - i / 60);
      if (show === 0) continue;
      ctx.save();
      ctx.rotate(a);
      ctx.globalAlpha = show;
      ctx.fillStyle = i % 5 ? brass : pine;
      ctx.fillRect(i % 5 ? -.75 : -1.6, -172, i % 5 ? 1.5 : 3.2, i % 5 ? 6 : 11);
      if (i % 5 === 0) {
        ctx.translate(0, -136);
        ctx.rotate(-a);
        ctx.font = i % 15 ? '23px Baskerville, serif' : 'bold 28px Baskerville, serif';
        ctx.fillText(hours[i / 5], 0, 1);
      }
      ctx.restore();
    }

    // A small gilt sun dial and the departing year sit behind the hands.
    const oldYear = opacity * (1 - smooth(3.18, midnight, t));
    ctx.globalAlpha = oldYear;
    ctx.font = '21px Didot, serif';
    ctx.fillStyle = brass;
    ctx.letterSpacing = '4px';
    ctx.fillText(String(Number(year) - 1), 2, 62);
    ctx.letterSpacing = '0px';
    for (let i = 0; i < 48; i++) {
      ctx.rotate(tau / 48);
      ctx.globalAlpha = opacity * .34;
      ctx.fillStyle = brass;
      ctx.fillRect(-.7, -93, 1.4, i % 4 ? 6 : 14);
    }
    const advance = smooth(.82, midnight, t);
    ctx.globalAlpha = opacity;
    hand((advance - 1) * PI / 14, 88, 7, pine);
    hand((advance - 1) * PI * 6 / 7, 112, 4, brass);
    ctx.fillStyle = rim;
    ctx.beginPath();
    ctx.arc(0, 0, 11, 0, tau);
    ctx.fill();
    star(0, 0, 8, opacity, false);
    if (sweep < 1) star(sin(tau * sweep) * 184, -cos(tau * sweep) * 184, 24, 1);
    glow('gold', 0, -181, 96, .32 * opacity + strike * .73);
    star(0, -181, 19 + 19 * strike, opacity);
    ctx.restore();
  }

  function rings(t: number, x: number, y: number, scale: number) {
    const form = 1 - smooth(0, 1.67, t);
    const burst = smooth(midnight, 5.83, t);
    const quiet = smooth(4.25, 6.36, t);
    for (const [i, p] of orbit.entries()) {
      const a = p.angle + t * .19 + form * (1.2 + p.drift);
      const near = (sin(a) + 1) * .5;
      const free = p.band === 0 || p.band === 4;
      const radius = (191 + p.offset + form * (458 * p.drift - 150)) * scale;
      const twinkle = .52 + .46 * sin(t * 2.6 + p.phase);
      let px = radius * cos(a), py = radius * sin(a);
      let alpha = .26 + .66 * twinkle;
      if (free) {
        const tilt = p.band === 0 ? .29 : -.29;
        const perspective = 1 / (1 - .21 * sin(a));
        const rx = 1.55 * px * perspective, ry = .39 * py * perspective;
        px = rx * cos(tilt) - ry * sin(tilt);
        py = rx * sin(tilt) + ry * cos(tilt);
        alpha *= (.22 + near * .74) * (1 - quiet);
      } else if (i % 3) {
        px += burst * (128 + 328 * p.drift) * cos(a);
        py += burst * (128 + 328 * p.drift) * sin(a);
        alpha *= 1 - burst;
      }
      alpha *= (layout.clock ? 1 : 1 - burst) * (1 - .6 * form);
      if (alpha < .02) continue;
      particles.dot(x + px, y + py, .76 + p.drift * 1.58, i % 4 ? gold : teal, alpha);
      if (i % 77 === 0) star(x + px, y + py, 4 + near * 7, alpha, i % 2 === 0);
    }
  }

  function numbers(t: number) {
    if (t < midnight) return;
    const sheen = -515 + 176 * (t - 5.2);
    for (const d of digits) {
      const delay = Math.abs(d.x) * .00086;
      const ready = smooth(5 + delay, 6.25 + delay, t);
      if (ready > 0) {
        ctx.save();
        ctx.translate(d.x - d.width / 2, yearY - digitHeight / 2);
        ctx.scale(d.width / d.w, digitHeight / d.h);
        ctx.font = numeralFont;
        const gradient = ctx.createLinearGradient(0, 0, 41, d.h);
        gradient.addColorStop(0, brass);
        gradient.addColorStop(.36, pine);
        gradient.addColorStop(.69, dark ? '#6ccaac' : '#256455');
        gradient.addColorStop(1, brass);
        ctx.fillStyle = gradient;
        ctx.globalAlpha = ready * .58;
        ctx.fillText(d.text, d.origin, d.baseline);
        ctx.lineWidth = 1.35;
        ctx.strokeStyle = brass;
        ctx.globalAlpha = ready * .92;
        ctx.strokeText(d.text, d.origin, d.baseline);
        ctx.restore();
      }
      for (const [i, p] of d.points.entries()) {
        const age = t - midnight - p.delay - delay;
        if (age <= 0) continue;
        const u = smooth(0, 1.83, age);
        const lift = sin(PI * u), k = 1 / (1 - p.depth * lift * .8);
        const x = (p.startX * (1 - u) + p.x * u + lift * 88 * cos(p.phase)) * k;
        const y = (p.startY * (1 - u) + p.y * u + lift * (sin(p.phase) * 80 - 112)) * k;
        const shine = Math.max(0, 1 - Math.abs(x + y * .45 - sheen) / 51);
        const fade = smooth(0, .32, age) * (.52 + .48 * u);
        const glint = .5 + .48 * sin(t * 3.1 + p.phase);
        const metal = smooth(40, 115, Math.abs(p.y - yearY + .15 * (p.x - d.x)));
        const gilded = p.tint < .1 + .8 * metal + .72 * shine;
        particles.dot(x, y, k * (.69 + .9 * p.tint), gilded ? gold : teal, fade * (.45 + glint * .53));
        if (i % 81 === 0) {
          const halo = 1 - .45 * ready;
          const sx = x + 40 * p.depth * halo * sin(t + p.phase);
          const sy = y + 32 * p.depth * halo * cos(t + p.phase);
          star(sx, sy, 1 + (3 + 7 * shine) * glint, fade * (.28 + .72 * glint));
        }
      }
    }
  }

  // Let the sparks recede behind the lettering as the year comes into focus.
  function sparkOpacity(t: number, x: number, y: number) {
    return 1 - smooth(4.85, 5.85, t) * (1 - smooth(370, 437, Math.abs(x))) *
      (1 - smooth(99, 151, Math.abs(y - yearY)));
  }

  function fireworks(t: number, start: number, x: number, y: number, r: number, warm: boolean) {
    const age = t - start;
    if (age < -.65 || age >= 2.76) return;
    if (age < 0) {
      for (let i = 0; i < 60; i++) {
        const u = (age - .004 * i) / .65;
        const px = x * (1 + .26 * u) + i * dust[i].x * .38;
        const py = y + (345 - y) * u * u + i * dust[i].y * .38;
        const alpha = sparkOpacity(t, px, py) * (1 - i / 60);
        if (!i) star(px, py, 17, alpha, warm);
        else particles.dot(px, py, 2.3, warm ? gold : teal, alpha);
      }
      return;
    }
    glow(warm ? 'gold' : 'mint', x, y, r * 1.42, .6 * Math.exp(-age * 4));
    for (let i = 0; i < 136; i++) {
      const p = dust[i];
      const a = p.phase + x;
      const speed = r * (.48 + .55 * p.z);
      const color = i % 4 ? (warm ? gold : teal) : (dark ? 0xffede1 : 0xc37741);
      const fade = 1 - smooth(.82, 1.78 + p.x * 1.64, age);
      if (!fade) continue;
      // Sample the earlier positions of each spark under drag and gravity.
      for (let j = 0; j < 22; j++) {
        const dt = age - j * (.009 + .011 * age);
        if (dt < 0) break;
        const dist = speed * (1 - Math.exp(-2.65 * dt));
        const px = x + dist * cos(a), py = y + dist * sin(a) + 38 * dt ** 2;
        const alpha = fade * (1 - j / 22) ** 1.6 * (.78 + .21 * cos(dt * 18 + a)) * sparkOpacity(t, px, py);
        particles.dot(px, py, 1.75 + p.x, color, alpha);
        if (j === 0 && i % 3 === 0) star(px, py, 4 + 4 * p.z, alpha, warm);
      }
    }
  }

  function confetti(t: number, w: number, h: number) {
    const age = t - midnight;
    for (const [i, p] of dust.entries()) {
      const x = p.x * w + 13 * sin(t * .43 + p.phase);
      const y = ((p.y + 1.5 + t * (.006 + p.z ** 4 * .035)) % 1 - .5) * h;
      const clear = smooth(5.6, 7.1, t) * (1 - smooth(230, 366, Math.abs(x))) * (1 - smooth(60, 150, Math.abs(y - 143)));
      const alpha = (.24 + p.z * .42 + .19 * sin(p.phase + t * 1.6)) * (1 - clear);
      particles.dot(x, y, .56 + 1.39 * p.z ** 5, i % 6 ? gold : teal, alpha);
      if (i % 41 === 0) star(x, y, 3 + 5 * p.z, alpha);
      if (age < 0 || i % 6 !== 0) continue;
      const a = age - p.z * .47;
      if (a < 0 || a > 5.45) continue;
      const fallX = p.x * w * (1.07 - Math.exp(-a * 1.79)) + 35 * sin(a * 2.1 + p.phase);
      const fallY = -39 - (305 - p.y * 365) * (1 - Math.exp(-2.8 * a)) + 33 * a * a;
      const fade = smooth(0, .3, a) * (1 - smooth(2.24, 5.45, a));
      ctx.save();
      ctx.translate(fallX, fallY);
      ctx.rotate(a * 2.35 + p.phase);
      ctx.scale(cos(a * 4.37 + p.phase), 1);
      ctx.globalAlpha = fade * (.49 + p.z * .49) * sparkOpacity(t, fallX, fallY);
      ctx.fillStyle = i % 18 ? (sin(p.phase + a * 3) > 0 ? '#eabd71' : brass) : pine;
      ctx.fillRect(-2.3, -5, 4.6, 11);
      ctx.restore();
    }
  }

  function greeting(t: number) {
    const write = smooth(6.12, 8.36, t);
    if (!write) return;
    const message = 'Happy New Year';
    ctx.save();
    ctx.font = '74px "Snell Roundhand", "Apple Chancery", cursive';
    ctx.textAlign = 'center';
    const span = Math.min(566, ctx.measureText(message).width + 48);
    const x = span * (write - .5);
    ctx.save();
    ctx.beginPath();
    ctx.rect(-span / 2, 34, span * write, 142);
    ctx.clip();
    ctx.fillStyle = brass;
    ctx.globalAlpha = 1;
    ctx.shadowColor = dark ? '#ffbd6544' : '#fff9eb';
    ctx.shadowBlur = 9;
    ctx.fillText(message, 0, 128, span - 48);
    ctx.restore();
    if (write < 1) {
      const y = 107 + 11 * sin(write * tau * 12);
      for (let i = 0; i < 72; i++) {
        const u = i / 72;
        glow('gold', x - u * 60, y + dust[i].y * u * 59, 5, .65 * (1 - u));
      }
      star(x, y, 16, 1 - smooth(.91, 1, write));
    }
    const reveal = smooth(7.9, 9.29, t);
    ctx.globalAlpha = reveal;
    ctx.font = '23px "Songti SC", STSong, serif';
    ctx.letterSpacing = '2.2px';
    ctx.fillStyle = ink;
    ctx.fillText(wish, 0, 200 + 8 * (1 - reveal));
    ctx.letterSpacing = '0px';
    for (const side of [-1, 1]) {
      ctx.globalAlpha = .69 * reveal;
      ctx.fillStyle = brass;
      ctx.fillRect(side * 231, 192, side * 54 * reveal, .9);
      star(side * (238 + 59 * reveal), 192, 8, reveal);
    }
    ctx.restore();
  }

  return function paint(ms: number) {
    const t = ms / 1000;
    const { width, height } = ctx.canvas;
    const ratio = Math.min(width / 980, height / 800);
    const w = width / ratio, h = height / ratio;
    const settle = smooth(3.75, 5.74, t);
    const pulse = Math.exp(-(((t - midnight) * 5) ** 2));
    const x = (layout.clock?.x ?? 0) * settle, y = -31 + (yearY + 31) * settle;
    const scale = .69 + .31 * smooth(.05, 1.39, t) - .448 * settle + .062 * pulse;
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.scale(ratio, ratio);
    particles.begin(ratio);
    confetti(t, w, h);
    rings(t, x, y, scale);
    const side = Math.min(w * .375, 495);
    fireworks(t, 3.69, -side, -193, 195, true);
    fireworks(t, 4.07, side, -164, 179, false);
    fireworks(t, 4.85, side * .57, -277, 115, true);
    fireworks(t, 5.64, -side, -138, 125, false);
    fireworks(t, 6.54, side, -153, 143, true);
    glow('gold', 0, y, 487, pulse * .53);
    glow('gold', 0, y, 580, pulse * .78, 13);
    numbers(t);
    particles.flush();
    dial(t, x, y, scale);
    greeting(t);
    ctx.restore();
  };
}
