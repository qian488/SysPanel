// 生成应用图标：极简柔和风格的「数据条」图标
// 纯 Node 实现 PNG 编码 + ICO 封装，无需任何依赖
import { deflateSync } from "node:zlib";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePNG(width, height, rgba) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter none
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  }
  return Buffer.concat([
    sig,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---- 绘图 ----
const S = 1024; // 超采样画布
const OUT = 256;
const SS = 4; // 超采样倍率 -> 1024 = 256*4

function lerp(a, b, t) { return a + (b - a) * t; }
function mix(c1, c2, t) { return [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)]; }

// 圆角矩形覆盖率（简单超采样由外层处理），这里直接判断点是否在圆角矩形内
function inRoundRect(x, y, rx, ry, rw, rh, r) {
  if (x < rx || y < ry || x > rx + rw || y > ry + rh) return false;
  const cx = Math.min(Math.max(x, rx + r), rx + rw - r);
  const cy = Math.min(Math.max(y, ry + r), ry + rh - r);
  return (x - cx) ** 2 + (y - cy) ** 2 <= r * r;
}

const big = Buffer.alloc(S * S * 4); // 预乘 alpha 累积

// 背景：柔和斜向渐变 + 圆角
const cA = [252, 253, 255];
const cB = [226, 233, 246];
const RAD = 0.24 * S;
const pad = 0.02 * S;

// 四条数据条配置：[y 起始比例, 长度比例, 颜色]
const BARS = [
  [0.285, 0.46, [124, 158, 240]],
  [0.425, 0.62, [150, 140, 238]],
  [0.565, 0.34, [127, 205, 195]],
  [0.705, 0.54, [124, 172, 236]],
];
const BAR_H = 0.082 * S;
const BAR_R = BAR_H / 2;
const BAR_X = 0.235 * S;
const BAR_MAXW = 0.545 * S;

for (let y = 0; y < S; y++) {
  for (let x = 0; x < S; x++) {
    const i = (y * S + x) * 4;
    if (!inRoundRect(x + 0.5, y + 0.5, pad, pad, S - pad * 2, S - pad * 2, RAD)) continue;
    const t = (x / S) * 0.55 + (y / S) * 0.45;
    const bg = mix(cA, cB, t);
    let r = bg[0], g = bg[1], b = bg[2];

    // 左上柔光
    const gx = x / S - 0.22, gy = y / S - 0.16;
    const glow = Math.max(0, 1 - Math.sqrt(gx * gx + gy * gy) * 2.1);
    r = lerp(r, 255, glow * 0.5);
    g = lerp(g, 255, glow * 0.5);
    b = lerp(b, 255, glow * 0.5);

    // 数据条
    for (const [ry, len, col] of BARS) {
      const by = ry * S;
      const bw = len * BAR_MAXW;
      if (inRoundRect(x + 0.5, y + 0.5, BAR_X, by, bw, BAR_H, BAR_R)) {
        const ct = (x - BAR_X) / Math.max(bw, 1);
        const cc = mix(col, col.map((v) => Math.min(255, v + 26)), ct);
        r = cc[0]; g = cc[1]; b = cc[2];
      }
    }

    big[i] = r; big[i + 1] = g; big[i + 2] = b; big[i + 3] = 255;
  }
}

// 下采样到 256
function downscale(size) {
  const f = S / size;
  const out = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0, g = 0, b = 0, a = 0;
      const n = f * f;
      for (let sy = 0; sy < f; sy++) {
        for (let sx = 0; sx < f; sx++) {
          const si = ((y * f + sy) * S + (x * f + sx)) * 4;
          const aa = big[si + 3] / 255;
          r += big[si] * aa; g += big[si + 1] * aa; b += big[si + 2] * aa; a += aa;
        }
      }
      const oi = (y * size + x) * 4;
      if (a > 0) { out[oi] = r / a; out[oi + 1] = g / a; out[oi + 2] = b / a; }
      out[oi + 3] = (a / n) * 255;
    }
  }
  return out;
}

function writePng(path, size) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, encodePNG(size, size, downscale(size)));
  console.log("wrote", path);
}

const iconsDir = "src-tauri/icons";
writePng(`${iconsDir}/icon.png`, 256);
writePng(`${iconsDir}/128x128.png`, 128);
writePng(`${iconsDir}/32x32.png`, 32);
writePng(`${iconsDir}/128x128@2x.png`, 256);

// ICO：单条 256x256 PNG 内嵌
const png256 = encodePNG(OUT, OUT, downscale(OUT));
const header = Buffer.alloc(6);
header.writeUInt16LE(0, 0);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(1, 4);
const entry = Buffer.alloc(16);
entry[0] = 0; // 256
entry[1] = 0; // 256
entry[2] = 0;
entry[3] = 0;
entry.writeUInt16LE(1, 4);
entry.writeUInt16LE(32, 6);
entry.writeUInt32LE(png256.length, 8);
entry.writeUInt32LE(22, 12);
writeFileSync(`${iconsDir}/icon.ico`, Buffer.concat([header, entry, png256]));
console.log("wrote", `${iconsDir}/icon.ico`, png256.length, "bytes");
