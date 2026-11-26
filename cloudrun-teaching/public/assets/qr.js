/**
 * qr.js —— 极简二维码生成器（零依赖，约 300 行）
 *
 * 只做一件事：把一段短文本（本项目里就是一个局域网地址）编码成模块矩阵，
 * 交给 canvas 画出来。这样教师端可以在完全离线的教室里显示二维码让学生扫码，
 * 不需要任何第三方库或在线接口。
 *
 * 规格取舍：
 *  - 字节模式（UTF-8）：地址是 ASCII，字节模式最省事也最稳。
 *  - 纠错等级 M（约 15% 容错）：投在屏幕上被扫，M 足够，且比 H 省容量。
 *  - 版本 1~6：M 级最多 106 字节，一个形如 http://192.168.100.100:8080/student
 *    的地址不到 40 字节，版本 3~4 就够。限制在 v6 以内可以省掉「版本信息区」那一整块。
 */

/* 版本 → [每块纠错码字数, 组1块数, 组1数据码字数, 组2块数, 组2数据码字数]（纠错等级 M） */
const EC_M = {
  1: [10, 1, 16, 0, 0],
  2: [16, 1, 28, 0, 0],
  3: [26, 1, 44, 0, 0],
  4: [18, 2, 32, 0, 0],
  5: [24, 2, 43, 0, 0],
  6: [16, 4, 27, 0, 0]
};

/* 校准图案的中心坐标 */
const ALIGN = {
  1: [],
  2: [6, 18],
  3: [6, 22],
  4: [6, 26],
  5: [6, 30],
  6: [6, 34]
};

/* ---------------- GF(256) ---------------- */
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(function buildGF() {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

const gmul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

/** 生成 n 次生成多项式，返回降幂系数（g[0] 恒为 1） */
function genPoly(n) {
  let g = [1]; // 升幂
  for (let i = 0; i < n; i++) {
    const ng = new Array(g.length + 1).fill(0);
    for (let j = 0; j < g.length; j++) {
      ng[j] ^= gmul(g[j], EXP[i]);
      ng[j + 1] ^= g[j];
    }
    g = ng;
  }
  return g.reverse();
}

/** Reed-Solomon：给 data 追加 n 个纠错码字 */
function rsEncode(data, n) {
  const g = genPoly(n);
  const buf = data.concat(new Array(n).fill(0));
  for (let i = 0; i < data.length; i++) {
    const coef = buf[i];
    if (!coef) continue;
    for (let j = 0; j < g.length; j++) buf[i + j] ^= gmul(g[j], coef);
  }
  return buf.slice(data.length);
}

/* ---------------- 数据编码 ---------------- */
function dataCodewords(bytes, version) {
  const [ecLen, g1n, g1d, g2n, g2d] = EC_M[version];
  const totalData = g1n * g1d + g2n * g2d;
  const bits = [];
  const push = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };

  push(0b0100, 4);          // 字节模式
  push(bytes.length, 8);    // 长度（版本 1~9 固定 8 位）
  for (const b of bytes) push(b, 8);

  for (let i = 0; i < 4 && bits.length < totalData * 8; i++) bits.push(0); // 终止符
  while (bits.length % 8) bits.push(0);

  const out = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    out.push(v);
  }
  const PAD = [0xec, 0x11];
  for (let k = 0; out.length < totalData; k++) out.push(PAD[k % 2]);

  /* 分块 + 纠错 + 交织 */
  const blocks = [];
  let off = 0;
  for (let i = 0; i < g1n; i++) { blocks.push(out.slice(off, off + g1d)); off += g1d; }
  for (let i = 0; i < g2n; i++) { blocks.push(out.slice(off, off + g2d)); off += g2d; }
  const ecs = blocks.map((b) => rsEncode(b, ecLen));

  const merged = [];
  const maxLen = Math.max(...blocks.map((b) => b.length));
  for (let i = 0; i < maxLen; i++) for (const b of blocks) if (i < b.length) merged.push(b[i]);
  for (let i = 0; i < ecLen; i++) for (const e of ecs) merged.push(e[i]);
  return merged;
}

/* ---------------- 矩阵构建 ---------------- */
function buildBase(version) {
  const size = version * 4 + 17;
  const mod = new Uint8Array(size * size);
  const fn = new Uint8Array(size * size); // 1 = 功能区（不参与数据填充/掩码）

  const set = (x, y, v) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    mod[y * size + x] = v ? 1 : 0;
    fn[y * size + x] = 1;
  };

  /* 三个定位图案（含一格宽的分隔符） */
  const finder = (cx, cy) => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const inner = dx >= 0 && dx <= 6 && dy >= 0 && dy <= 6;
        let v = 0;
        if (inner) {
          const ring = dx === 0 || dx === 6 || dy === 0 || dy === 6;
          const core = dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4;
          v = ring || core ? 1 : 0;
        }
        set(cx + dx, cy + dy, v);
      }
    }
  };
  finder(0, 0);
  finder(size - 7, 0);
  finder(0, size - 7);

  /* 时序图案 */
  for (let i = 8; i < size - 8; i++) {
    set(i, 6, i % 2 === 0);
    set(6, i, i % 2 === 0);
  }

  /* 校准图案 */
  const centers = ALIGN[version] || [];
  for (const cy of centers) {
    for (const cx of centers) {
      if ((cx === 6 && cy === 6) || (cx === 6 && cy === size - 7) || (cx === size - 7 && cy === 6)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }
    }
  }

  /* 固定深色模块 */
  set(8, size - 8, 1);

  /* 预留格式信息区（两处，共 30 个模块） */
  for (let x = 0; x <= 8; x++) if (x !== 6) set(x, 8, 0);
  for (let y = 0; y <= 8; y++) if (y !== 6) set(8, y, 0);
  for (let i = 0; i < 8; i++) set(size - 1 - i, 8, 0);
  for (let i = 0; i < 7; i++) set(8, size - 1 - i, 0);

  return { size, mod, fn };
}

/** 按之字形把码字比特铺进矩阵 */
function placeData(mod, fn, size, codewords) {
  const total = codewords.length * 8;
  let bit = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5; // 跳过时序列
    for (let v = 0; v < size; v++) {
      const y = upward ? size - 1 - v : v;
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        if (fn[y * size + x]) continue;
        const b = bit < total ? (codewords[bit >> 3] >> (7 - (bit & 7))) & 1 : 0;
        mod[y * size + x] = b;
        bit++;
      }
    }
    upward = !upward;
  }
}

function maskBit(mask, x, y) {
  switch (mask) {
    case 0: return (x + y) % 2 === 0;
    case 1: return y % 2 === 0;
    case 2: return x % 3 === 0;
    case 3: return (x + y) % 3 === 0;
    case 4: return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
    case 5: return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6: return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    case 7: return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
    default: return false;
  }
}

function applyMask(mod, fn, size, mask) {
  const out = Uint8Array.from(mod);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      if (fn[y * size + x]) continue;
      if (maskBit(mask, x, y)) out[y * size + x] ^= 1;
    }
  }
  return out;
}

/** 15 位格式信息：纠错等级（M=00）+ 掩码号，BCH(15,5)，再异或 0x5412 */
function formatBits(mask) {
  const data = (0b00 << 3) | mask;
  let d = data << 10;
  for (let i = 14; i >= 10; i--) {
    if ((d >>> i) & 1) d ^= 0x537 << (i - 10);
  }
  return ((data << 10) | (d & 0x3ff)) ^ 0x5412;
}

function writeFormat(mod, size, mask) {
  const f = formatBits(mask);
  const bit = (i) => (f >> i) & 1;

  /* 第一份：围绕左上定位图案 */
  for (let i = 0; i <= 5; i++) mod[i * size + 8] = bit(i);
  mod[7 * size + 8] = bit(6);
  mod[8 * size + 8] = bit(7);
  mod[8 * size + 7] = bit(8);
  for (let i = 9; i <= 14; i++) mod[8 * size + (14 - i)] = bit(i);

  /* 第二份：右上 + 左下 */
  for (let i = 0; i <= 7; i++) mod[8 * size + (size - 1 - i)] = bit(i);
  for (let i = 8; i <= 14; i++) mod[(size - 15 + i) * size + 8] = bit(i);
}

/* ---------------- 掩码评估（4 条标准罚分） ---------------- */
function penalty(m, size) {
  let p = 0;
  const at = (x, y) => m[y * size + x];

  /* N1：同色连续 5 个以上 */
  for (let y = 0; y < size; y++) {
    let run = 1;
    for (let x = 1; x < size; x++) {
      if (at(x, y) === at(x - 1, y)) run++;
      else { if (run >= 5) p += 3 + (run - 5); run = 1; }
    }
    if (run >= 5) p += 3 + (run - 5);
  }
  for (let x = 0; x < size; x++) {
    let run = 1;
    for (let y = 1; y < size; y++) {
      if (at(x, y) === at(x, y - 1)) run++;
      else { if (run >= 5) p += 3 + (run - 5); run = 1; }
    }
    if (run >= 5) p += 3 + (run - 5);
  }

  /* N2：2×2 同色块 */
  for (let y = 0; y < size - 1; y++) {
    for (let x = 0; x < size - 1; x++) {
      const v = at(x, y);
      if (v === at(x + 1, y) && v === at(x, y + 1) && v === at(x + 1, y + 1)) p += 3;
    }
  }

  /* N3：形似定位图案的 1:1:3:1:1 序列 */
  const P1 = [1, 0, 1, 1, 1, 0, 1, 0, 0, 0, 0];
  const P2 = [0, 0, 0, 0, 1, 0, 1, 1, 1, 0, 1];
  const scan = (get) => {
    for (let a = 0; a + 11 <= size; a++) {
      let m1 = true;
      let m2 = true;
      for (let k = 0; k < 11; k++) {
        const v = get(a + k);
        if (v !== P1[k]) m1 = false;
        if (v !== P2[k]) m2 = false;
        if (!m1 && !m2) break;
      }
      if (m1) p += 40;
      if (m2) p += 40;
    }
  };
  for (let y = 0; y < size; y++) scan((i) => at(i, y));
  for (let x = 0; x < size; x++) scan((i) => at(x, i));

  /* N4：黑白比例偏离 50% */
  let dark = 0;
  for (let i = 0; i < m.length; i++) dark += m[i];
  const ratio = (dark * 100) / (size * size);
  p += Math.floor(Math.abs(ratio - 50) / 5) * 10;

  return p;
}

/* ---------------- 对外接口 ---------------- */

/**
 * 把文本编码成二维码矩阵。
 * @returns {{ size:number, get:(x:number,y:number)=>number, version:number, mask:number }}
 */
export function qrMatrix(text) {
  const bytes = Array.from(new TextEncoder().encode(String(text)));

  let version = 0;
  for (let v = 1; v <= 6; v++) {
    const [, g1n, g1d, g2n, g2d] = EC_M[v];
    const cap = g1n * g1d + g2n * g2d;
    if (4 + 8 + bytes.length * 8 <= cap * 8) { version = v; break; }
  }
  if (!version) throw new Error("内容过长，超过 106 字节");

  const cw = dataCodewords(bytes, version);
  const { size, mod, fn } = buildBase(version);
  placeData(mod, fn, size, cw);

  let best = null;
  let bestScore = Infinity;
  let bestMask = 0;
  for (let mask = 0; mask < 8; mask++) {
    const m = applyMask(mod, fn, size, mask);
    writeFormat(m, size, mask);
    const score = penalty(m, size);
    if (score < bestScore) { bestScore = score; best = m; bestMask = mask; }
  }

  return {
    size,
    version,
    mask: bestMask,
    get: (x, y) => best[y * size + x]
  };
}

/**
 * 把矩阵画进一个 canvas（自动按 dpr 清晰渲染，含 4 格静默区）。
 * @param {HTMLCanvasElement} canvas
 * @param {{size:number,get:Function}} qr
 * @param {number} cssSize 显示边长（CSS 像素）
 */
export function drawQR(canvas, qr, cssSize) {
  const quiet = 4;
  const n = qr.size + quiet * 2;
  const dpr = Math.min(window.devicePixelRatio || 1, 3);
  canvas.width = Math.round(cssSize * dpr);
  canvas.height = Math.round(cssSize * dpr);
  canvas.style.width = cssSize + "px";
  canvas.style.height = cssSize + "px";

  const g = canvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = "#ffffff";
  g.fillRect(0, 0, cssSize, cssSize);

  const cell = cssSize / n;
  g.fillStyle = "#10233a";
  for (let y = 0; y < qr.size; y++) {
    for (let x = 0; x < qr.size; x++) {
      if (!qr.get(x, y)) continue;
      const px = (x + quiet) * cell;
      const py = (y + quiet) * cell;
      g.fillRect(Math.floor(px), Math.floor(py), Math.ceil(cell), Math.ceil(cell));
    }
  }
}
