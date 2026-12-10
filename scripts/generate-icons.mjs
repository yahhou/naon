// One-off generator for the app/PWA icons in public/icons/.
// The artwork is the AnimalQuest character sprite (bob: Characters.png,
// 16×16 with transparency), blown up with nearest-neighbour so the pixel art
// stays crisp, over the same warm gradient the old icon used.
// PNGs are decoded/encoded by hand, so no image dependencies are needed.
// Usage: node scripts/generate-icons.mjs
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';

const OUT_DIR = path.resolve('public/icons');
const SPRITE_PATH = path.resolve('AnimalQuest', 'Characters.png');

// ---------- PNG encoding ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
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
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });

  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- PNG decoding (8-bit, non-interlaced) ----------
/** Decode a PNG into { width, height, data: RGBA8 }. */
function decodePNG(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let pos = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('ascii', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8) throw new Error('only 8-bit PNGs are supported');
      colorType = data[9];
      if (data[12] !== 0) throw new Error('interlaced PNGs are not supported');
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    pos += 12 + len;
  }
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 4 ? 2 : colorType === 0 ? 1 : 0;
  if (channels === 0) throw new Error(`unsupported PNG color type ${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const prev = Buffer.alloc(stride);
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const cur = Buffer.from(raw.subarray(y * (stride + 1) + 1, y * (stride + 1) + 1 + stride));
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? cur[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      let v = cur[x];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[x] = v & 0xff;
    }
    for (let x = 0; x < width; x++) {
      const si = x * channels;
      const di = (y * width + x) * 4;
      if (channels === 4) {
        out[di] = cur[si];
        out[di + 1] = cur[si + 1];
        out[di + 2] = cur[si + 2];
        out[di + 3] = cur[si + 3];
      } else if (channels === 3) {
        out[di] = cur[si];
        out[di + 1] = cur[si + 1];
        out[di + 2] = cur[si + 2];
        out[di + 3] = 255;
      } else if (channels === 2) {
        out[di] = out[di + 1] = out[di + 2] = cur[si];
        out[di + 3] = cur[si + 1];
      } else {
        out[di] = out[di + 1] = out[di + 2] = cur[si];
        out[di + 3] = 255;
      }
    }
    cur.copy(prev);
  }
  return { width, height, data: out };
}

// ---------- Icon artwork ----------
const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));

const BG_TOP = [0x33, 0x2c, 0x24];
const BG_BOTTOM = [0x14, 0x11, 0x0d];

const sprite = decodePNG(fs.readFileSync(SPRITE_PATH));

/**
 * Draw bob over the warm gradient.
 * Sprite pixels snap to whole cells (nearest-neighbour) so the pixel art is
 * never blurred; maskable icons shrink him into the safe zone.
 */
function renderIcon(size, { maskable = false } = {}) {
  const rgba = Buffer.alloc(size * size * 4);
  // 通常は枠の 78%、maskable は安全領域 (中央 60% 程度) に収める。
  const fill = maskable ? 0.58 : 0.78;
  const cell = Math.max(1, Math.round((size * fill) / Math.max(sprite.width, sprite.height)));
  const drawW = sprite.width * cell;
  const drawH = sprite.height * cell;
  const offsetX = Math.round((size - drawW) / 2);
  const offsetY = Math.round((size - drawH) / 2);

  for (let y = 0; y < size; y++) {
    const [bgR, bgG, bgB] = mix(BG_TOP, BG_BOTTOM, size > 1 ? y / (size - 1) : 0);
    const sy = Math.floor((y - offsetY) / cell);
    for (let x = 0; x < size; x++) {
      let r = bgR;
      let g = bgG;
      let b = bgB;
      const sx = Math.floor((x - offsetX) / cell);
      if (sx >= 0 && sx < sprite.width && sy >= 0 && sy < sprite.height) {
        const i = (sy * sprite.width + sx) * 4;
        const a = sprite.data[i + 3] / 255;
        if (a > 0) {
          r = Math.round(r * (1 - a) + sprite.data[i] * a);
          g = Math.round(g * (1 - a) + sprite.data[i + 1] * a);
          b = Math.round(b * (1 - a) + sprite.data[i + 2] * a);
        }
      }
      const o = (y * size + x) * 4;
      rgba[o] = r;
      rgba[o + 1] = g;
      rgba[o + 2] = b;
      rgba[o + 3] = 255;
    }
  }
  return encodePNG(size, size, rgba);
}

fs.mkdirSync(OUT_DIR, { recursive: true });
console.log(`sprite: ${sprite.width}×${sprite.height} from ${path.relative(process.cwd(), SPRITE_PATH)}`);

const targets = [
  ['icon-192.png', 192, {}],
  ['icon-512.png', 512, {}],
  ['icon-maskable-512.png', 512, { maskable: true }],
  ['apple-touch-icon.png', 180, {}],
];

for (const [name, size, opts] of targets) {
  fs.writeFileSync(path.join(OUT_DIR, name), renderIcon(size, opts));
  console.log('wrote', name, size + 'px');
}
