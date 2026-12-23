// Генерирует build/icon.ico (256x256): буква V на фоне #1E0F3C.
// ICO с 32-битным DIB, чистый Node.js без зависимостей.
const fs = require('fs');
const path = require('path');

const SIZE = 256;
const BG = [0x1E, 0x0F, 0x3C]; // #1E0F3C
const FG = [0xEF, 0xEA, 0xFF]; // светло-фиолетовый
const HALF_W = 15;            // полутолщина штриха V

function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1, dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  let t = ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = x1 + t * dx, cy = y1 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

// Геометрия буквы V (координаты в пикселях 256x256)
const A = [62, 52], B = [128, 208], C = [194, 52];

const bgra = Buffer.alloc(SIZE * SIZE * 4);
for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const d = Math.min(
      distToSegment(x + 0.5, y + 0.5, A[0], A[1], B[0], B[1]),
      distToSegment(x + 0.5, y + 0.5, C[0], C[1], B[0], B[1])
    );
    // антиалиасинг по краю штриха
    const cov = Math.max(0, Math.min(1, HALF_W + 0.5 - d));
    const i = (y * SIZE + x) * 4;
    bgra[i] = Math.round(FG[2] * cov + BG[2] * (1 - cov)); // B
    bgra[i + 1] = Math.round(FG[1] * cov + BG[1] * (1 - cov)); // G
    bgra[i + 2] = Math.round(FG[0] * cov + BG[0] * (1 - cov)); // R
    bgra[i + 3] = 255;
  }
}

// DIB: BITMAPINFOHEADER + XOR (низ-вверх BGRA) + AND-маска
const xorSize = SIZE * SIZE * 4;
const andRowSize = Math.ceil(SIZE / 32) * 4;
const andSize = andRowSize * SIZE;
const dibSize = 40 + xorSize + andSize;

const dib = Buffer.alloc(dibSize);
let o = 0;
dib.writeUInt32LE(40, o); o += 4;          // biSize
dib.writeInt32LE(SIZE, o); o += 4;         // biWidth
dib.writeInt32LE(SIZE * 2, o); o += 4;     // biHeight (XOR+AND)
dib.writeUInt16LE(1, o); o += 2;           // biPlanes
dib.writeUInt16LE(32, o); o += 2;          // biBitCount
dib.writeUInt32LE(0, o); o += 4;           // biCompression (BI_RGB)
dib.writeUInt32LE(xorSize + andSize, o); o += 4; // biSizeImage
dib.writeInt32LE(0, o); o += 4;            // biXPelsPerMeter
dib.writeInt32LE(0, o); o += 4;            // biYPelsPerMeter
dib.writeUInt32LE(0, o); o += 4;           // biClrUsed
dib.writeUInt32LE(0, o); o += 4;           // biClrImportant

// XOR-битмап построчно снизу вверх
for (let row = 0; row < SIZE; row++) {
  const srcY = SIZE - 1 - row;
  bgra.copy(dib, o, srcY * SIZE * 4, (srcY + 1) * SIZE * 4);
  o += SIZE * 4;
}
// AND-маска: нули (для 32bpp не используется)
// уже обнулена Buffer.alloc

const ico = Buffer.alloc(6 + 16 + dibSize);
ico.writeUInt16LE(0, 0);
ico.writeUInt16LE(1, 2);   // type = icon
ico.writeUInt16LE(1, 4);   // count
let p = 6;
ico.writeUInt8(0, p);      // width 256 -> 0
ico.writeUInt8(0, p + 1);  // height 256 -> 0
ico.writeUInt8(0, p + 2);
ico.writeUInt8(0, p + 3);
ico.writeUInt16LE(1, p + 4);
ico.writeUInt16LE(32, p + 6);
ico.writeUInt32LE(dibSize, p + 8);
ico.writeUInt32LE(22, p + 12); // смещение до изображения
ico.set(dib, 22);

const out = path.join(__dirname, '..', 'build', 'icon.ico');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, ico);
console.log('written', out, ico.length, 'bytes');
