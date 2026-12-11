// 生成应用图标：多尺寸 ICO（PNG-in-ICO）+ 256px PNG。
// 图案与应用内 BrandMark 一致：圆角方块 + 品牌渐变 + 白色水滴。
// 纯 Node 实现（zlib + 手写 PNG/ICO 头），不依赖任何图像库。
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const OUT_DIR = path.dirname(fileURLToPath(import.meta.url))
const SIZES = [16, 24, 32, 48, 64, 128, 256]
const SS = 4 // 超采样倍数，用来做抗锯齿

const FROM = [0x0c, 0x6e, 0x66] // --accent
const TO = [0x3e, 0xd2, 0xbd] // --accent-2（深色主题）

// ---- 几何（坐标系对齐 SVG 的 44x44 画布）----
const RECT = { x: 2, y: 2, w: 40, h: 40, r: 14 }
const DROP_CX = 22
const DROP_CY = 23.7
const DROP_R = 7.6
const DROP_TOP = 11

function insideRoundedRect(x, y) {
  const { x: rx, y: ry, w, h, r } = RECT
  if (x < rx || y < ry || x > rx + w || y > ry + h) return false
  const cx = Math.min(Math.max(x, rx + r), rx + w - r)
  const cy = Math.min(Math.max(y, ry + r), ry + h - r)
  const dx = x - cx
  const dy = y - cy
  return dx * dx + dy * dy <= r * r || (x >= rx + r && x <= rx + w - r) || (y >= ry + r && y <= ry + h - r)
}

function insideDrop(x, y) {
  const dx = x - DROP_CX
  const dy = y - DROP_CY
  if (dx * dx + dy * dy <= DROP_R * DROP_R) return true
  // 顶部尖角：以顶点和圆两侧切点构成的三角形
  const halfBase = DROP_R * 0.92
  if (y < DROP_CY && y >= DROP_TOP) {
    const t = (y - DROP_TOP) / (DROP_CY - DROP_TOP)
    const half = halfBase * t
    return Math.abs(dx) <= half
  }
  return false
}

function gradientAt(x, y) {
  const t = Math.min(1, Math.max(0, (x + y - 4) / 80))
  return [
    Math.round(FROM[0] + (TO[0] - FROM[0]) * t),
    Math.round(FROM[1] + (TO[1] - FROM[1]) * t),
    Math.round(FROM[2] + (TO[2] - FROM[2]) * t),
  ]
}

// ---- 渲染一张 RGBA 位图 ----
function render(size) {
  const buf = Buffer.alloc(size * size * 4, 0)
  const scale = 44 / size // 每个像素在 44 空间里的尺寸
  const total = SS * SS

  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let rSum = 0
      let gSum = 0
      let bSum = 0
      let aSum = 0

      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const ux = (px + (sx + 0.5) / SS) * scale
          const uy = (py + (sy + 0.5) / SS) * scale
          if (!insideRoundedRect(ux, uy)) continue
          const [r, g, b] = insideDrop(ux, uy) ? [255, 255, 255] : gradientAt(ux, uy)
          rSum += r
          gSum += g
          bSum += b
          aSum += 1
        }
      }

      const idx = (py * size + px) * 4
      if (aSum === 0) continue
      buf[idx] = Math.round(rSum / aSum)
      buf[idx + 1] = Math.round(gSum / aSum)
      buf[idx + 2] = Math.round(bSum / aSum)
      buf[idx + 3] = Math.round((aSum / total) * 255)
    }
  }
  return buf
}

// ---- PNG 编码 ----
const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function chunk(type, data) {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length, 0)
  const typeBuf = Buffer.from(type, 'ascii')
  const crcBuf = Buffer.alloc(4)
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0)
  return Buffer.concat([len, typeBuf, data, crcBuf])
}

function encodePng(size, rgba) {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(size, 0)
  ihdr.writeUInt32BE(size, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // RGBA
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0

  const stride = size * 4
  const raw = Buffer.alloc((stride + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (stride + 1)] = 0 // filter: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride)
  }

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

// ---- 组装 ICO ----
function buildIco(images) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(images.length, 4)

  const entries = []
  let offset = 6 + 16 * images.length
  for (const { size, png } of images) {
    const e = Buffer.alloc(16)
    e[0] = size >= 256 ? 0 : size
    e[1] = size >= 256 ? 0 : size
    e[2] = 0
    e[3] = 0
    e.writeUInt16LE(1, 4)
    e.writeUInt16LE(32, 6)
    e.writeUInt32LE(png.length, 8)
    e.writeUInt32LE(offset, 12)
    entries.push(e)
    offset += png.length
  }

  return Buffer.concat([header, ...entries, ...images.map((i) => i.png)])
}

const images = SIZES.map((size) => ({ size, png: encodePng(size, render(size)) }))
fs.writeFileSync(path.join(OUT_DIR, 'icon.ico'), buildIco(images))
fs.writeFileSync(path.join(OUT_DIR, 'icon.png'), images.find((i) => i.size === 256).png)

console.log(`icon.ico: ${fs.statSync(path.join(OUT_DIR, 'icon.ico')).size} bytes / ${SIZES.length} sizes`)
console.log(`icon.png: ${fs.statSync(path.join(OUT_DIR, 'icon.png')).size} bytes`)
