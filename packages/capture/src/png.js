/**
 * 最小 PNG 编解码：仅支持 8 位、非隔行、颜色类型 0/2/4/6。
 * 用途：把截帧位图落盘为无损 PNG，并在自测里把 PNG 读回像素。
 * 不引入第三方图像库，避免 Electron ABI 与安装问题。
 */
import zlib from 'node:zlib';

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const CHANNELS = { 0: 1, 2: 3, 4: 2, 6: 4 };

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ -1) >>> 0;
}

function chunk(type, payload) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(payload.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), payload]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

/**
 * @param {{width:number,height:number,data:Uint8Array}} bitmap RGBA
 * @returns {Buffer}
 */
export function encodePng(bitmap) {
  const { width, height, data } = bitmap;
  if (!width || !height || data.length < width * height * 4) {
    throw new Error('encodePng: 需要 RGBA 位图');
  }
  const raw = Buffer.alloc((width * 3 + 1) * height);
  let p = 0;
  for (let y = 0; y < height; y++) {
    raw[p++] = 0;
    let src = y * width * 4;
    for (let x = 0; x < width; x++) {
      raw[p++] = data[src];
      raw[p++] = data[src + 1];
      raw[p++] = data[src + 2];
      src += 4;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  return Buffer.concat([
    SIGNATURE,
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0))
  ]);
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/**
 * @param {Buffer} buf
 * @returns {{width:number,height:number,data:Buffer}} RGBA
 */
export function decodePng(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE)) throw new Error('decodePng: 不是 PNG');
  let off = 8;
  let width = 0;
  let height = 0;
  let colorType = 6;
  let bitDepth = 8;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      if (data[12] !== 0) throw new Error('decodePng: 不支持隔行扫描');
      if (bitDepth !== 8) throw new Error(`decodePng: 不支持 ${bitDepth} 位深度`);
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') {
      break;
    }
    off += 12 + len;
  }
  const channels = CHANNELS[colorType];
  if (!channels) throw new Error(`decodePng: 不支持颜色类型 ${colorType}`);

  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(width * height * 4, 255);
  let pos = 0;
  let prev = Buffer.alloc(stride);
  const row = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[pos++];
    raw.copy(row, 0, pos, pos + stride);
    pos += stride;
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? row[i - channels] : 0;
      const up = prev[i];
      const upLeft = i >= channels ? prev[i - channels] : 0;
      let value = row[i];
      if (filter === 1) value += left;
      else if (filter === 2) value += up;
      else if (filter === 3) value += (left + up) >> 1;
      else if (filter === 4) value += paeth(left, up, upLeft);
      row[i] = value & 0xff;
    }
    let dst = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (channels === 4) {
        out[dst] = row[x * 4];
        out[dst + 1] = row[x * 4 + 1];
        out[dst + 2] = row[x * 4 + 2];
        out[dst + 3] = row[x * 4 + 3];
      } else if (channels === 3) {
        out[dst] = row[x * 3];
        out[dst + 1] = row[x * 3 + 1];
        out[dst + 2] = row[x * 3 + 2];
      } else if (channels === 2) {
        out[dst] = out[dst + 1] = out[dst + 2] = row[x * 2];
        out[dst + 3] = row[x * 2 + 1];
      } else {
        out[dst] = out[dst + 1] = out[dst + 2] = row[x];
      }
      dst += 4;
    }
    prev = Buffer.from(row);
  }
  return { width, height, data: out };
}

/** 从 PNG 缩略到最长边 maxEdge，返回 RGBA 位图；用于截图裁剪后的落盘尺寸控制 */
export function resizeBitmap(bitmap, maxEdge) {
  const { width, height, data } = bitmap;
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  if (scale >= 1) return { width, height, data };
  const w = Math.max(1, Math.round(width * scale));
  const h = Math.max(1, Math.round(height * scale));
  const out = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor((y * height) / h);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * height) / h));
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor((x * width) / w);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * width) / w));
      let r = 0;
      let g = 0;
      let b = 0;
      let n = 0;
      for (let sy = y0; sy < y1; sy++) {
        for (let sx = x0; sx < x1; sx++) {
          const i = (sy * width + sx) * 4;
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
          n++;
        }
      }
      const o = (y * w + x) * 4;
      out[o] = Math.round(r / n);
      out[o + 1] = Math.round(g / n);
      out[o + 2] = Math.round(b / n);
      out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}
