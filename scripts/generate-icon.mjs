import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SIZE = 1024;

// Minimal CRC32 + PNG writer (zero external deps)
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter None
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', compressed),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// Signed distance to a macOS-style superellipse (squircle)
function sdfSquircle(x, y, half, power = 4.6) {
  const nx = Math.abs(x) / half;
  const ny = Math.abs(y) / half;
  const val = Math.pow(nx, power) + Math.pow(ny, power);
  return (Math.pow(val, 1 / power) - 1) * half;
}

function sdfBox(x, y, cx, cy, hw, hh, r = 0) {
  const dx = Math.abs(x - cx) - hw + r;
  const dy = Math.abs(y - cy) - hh + r;
  const outside = Math.hypot(Math.max(dx, 0), Math.max(dy, 0));
  const inside = Math.min(Math.max(dx, dy), 0);
  return outside + inside - r;
}

function sdfSegment(px, py, ax, ay, bx, by, radius) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const h = Math.max(0, Math.min(1, (pax * bax + pay * bay) / (bax * bax + bay * bay)));
  return Math.hypot(pax - bax * h, pay - bay * h) - radius;
}

// Crisp geometric academic serif "R" + math underline bar in normalized [-1, 1] space
function sdfLetterR(x, y) {
  // Stem
  let d = sdfBox(x, y, -0.24, -0.02, 0.068, 0.37, 0.015);
  // Top serif + bottom serif
  d = Math.min(d, sdfBox(x, y, -0.24, -0.375, 0.13, 0.026, 0.012));
  d = Math.min(d, sdfBox(x, y, -0.24, 0.34, 0.13, 0.026, 0.012));
  // Bowl outer minus inner
  const bowlOuter = Math.max(
    sdfBox(x, y, 0.0, -0.185, 0.28, 0.205, 0.195),
    -(x + 0.28),
  );
  const bowlInner = sdfBox(x, y, -0.025, -0.185, 0.175, 0.105, 0.095);
  const bowl = Math.max(bowlOuter, -bowlInner);
  d = Math.min(d, bowl);
  // Diagonal leg
  const leg = sdfSegment(x, y, 0.01, 0.01, 0.27, 0.33, 0.062);
  d = Math.min(d, leg);
  // Leg foot serif
  d = Math.min(d, sdfBox(x, y, 0.29, 0.34, 0.095, 0.026, 0.012));
  return d;
}

function clamp01(v) {
  return Math.max(0, Math.min(1, v));
}

function smoothstep(edge0, edge1, x) {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

const rgba = Buffer.alloc(SIZE * SIZE * 4);
const halfCanvas = SIZE / 2;
const iconHalf = SIZE * 0.415; // macOS HIG squircle inset

for (let py = 0; py < SIZE; py++) {
  for (let px = 0; px < SIZE; px++) {
    const cx = px + 0.5 - halfCanvas;
    const cy = py + 0.5 - halfCanvas;
    const dSq = sdfSquircle(cx, cy, iconHalf, 4.7);

    // Subtle macOS drop shadow below squircle
    const dShadow = sdfSquircle(cx, cy - 16, iconHalf * 0.995, 4.7);
    const shadowAlpha = dShadow < 32 ? (1 - smoothstep(-6, 32, dShadow)) * 0.24 : 0;

    const bgAlpha = 1 - smoothstep(-1.4, 1.4, dSq);

    let r = 0;
    let g = 0;
    let b = 0;
    let a = shadowAlpha;

    if (bgAlpha > 0) {
      const gradT = clamp01((py / SIZE) * 0.88 + (px / SIZE) * 0.18);
      // Deep obsidian ink gradient (#212836 -> #10131b)
      let br = 33 + (16 - 33) * gradT;
      let bg = 40 + (19 - 40) * gradT;
      let bb = 54 + (27 - 54) * gradT;

      // Top inner highlight rim
      const rim = Math.exp(-Math.pow((dSq + 3.5) / 2.6, 2)) * (cy < 0 ? 0.22 : 0.08);
      br += 255 * rim;
      bg += 255 * rim;
      bb += 255 * rim;

      // Normalized coordinates inside icon
      const nx = cx / iconHalf;
      const ny = cy / iconHalf;

      // Warm parchment letter R
      const dR = sdfLetterR(nx, ny);
      const rCov = 1 - smoothstep(-0.004, 0.004, dR);
      if (rCov > 0) {
        const lt = clamp01((ny + 0.5) * 0.9);
        const lr = 250 + (222 - 250) * lt;
        const lg = 248 + (216 - 248) * lt;
        const lb = 242 + (203 - 242) * lt;
        br = br * (1 - rCov) + lr * rCov;
        bg = bg * (1 - rCov) + lg * rCov;
        bb = bb * (1 - rCov) + lb * rCov;
      }

      // Academic sapphire accent rule beneath R
      const dBar = sdfBox(nx, ny, 0.02, 0.51, 0.39, 0.028, 0.024);
      const barCov = 1 - smoothstep(-0.004, 0.004, dBar);
      if (barCov > 0) {
        br = br * (1 - barCov) + 122 * barCov;
        bg = bg * (1 - barCov) + 168 * barCov;
        bb = bb * (1 - barCov) + 255 * barCov;
      }

      // Composite squircle over shadow
      const outA = bgAlpha + shadowAlpha * (1 - bgAlpha);
      r = outA > 0 ? (br * bgAlpha) / outA : 0;
      g = outA > 0 ? (bg * bgAlpha) / outA : 0;
      b = outA > 0 ? (bb * bgAlpha) / outA : 0;
      a = outA;
    }

    const idx = (py * SIZE + px) * 4;
    rgba[idx] = Math.round(Math.min(255, Math.max(0, r)));
    rgba[idx + 1] = Math.round(Math.min(255, Math.max(0, g)));
    rgba[idx + 2] = Math.round(Math.min(255, Math.max(0, b)));
    rgba[idx + 3] = Math.round(Math.min(255, Math.max(0, a * 255)));
  }
}

const outDir = path.resolve(process.cwd(), 'build');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon.png'), encodePNG(SIZE, SIZE, rgba));
console.log('Generated build/icon.png (1024x1024)');
