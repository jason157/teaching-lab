/**
 * thumb.js —— 作品缩略图的「同步绘制」内核
 *
 * 收集框卡片（img）和画板上的分堆卡片（canvas）共用这一套画法，
 * 保证同一件作品在两处、在教师端和学生端看起来完全一样。
 * 缩略图只由几何数据在本地重绘，不参与网络传输。
 *
 * 显示策略：不再把整块 [0,1] 画板原样塞进缩略图，而是先算出实际画出来的
 * 内容（直线/延长线/直角标记）的包围盒，再等比居中放大到几乎铺满缩略图。
 * 所有计算都在「画板单位」里做（宽 2.5、高 1），因此角度和垂直/平行关系
 * 不会被拉伸变形——这正是这个教学工具最需要保留的信息。
 */

export const RULER_SCALE = 0.29;      // 三角尺边长 = 短边的 29%
const THUMB_W = 250;
const THUMB_H = 100;                  // 2.5 : 1，与画板同比例
export const THUMB_SIZE = { w: THUMB_W, h: THUMB_H };

const BOARD_ASPECT = 2.5;             // 与 board.js 的 ASPECT 一致，避免循环依赖
const PAD = 0.055;                    // 四周留白比例：内容占约 89%，不贴边

const num = (v, d = 0) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : d;
};

/**
 * 把一条线转成画板单位下的线段。
 * extended 时按画板边界 [0,2.5]×[0,1] 裁剪无限延长线（Liang-Barsky）。
 */
function segmentInBoard(l, extended) {
  if (!l || !l.a || !l.b) return null;
  const a = { x: num(l.a.x) * BOARD_ASPECT, y: num(l.a.y) };
  const b = { x: num(l.b.x) * BOARD_ASPECT, y: num(l.b.y) };
  if (!extended) return [a, b];

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  /* 求「无限直线」与画板窗口的交：t 从 ±∞ 开始，才能把短线段延长到画板边界。
     若从 t0=0,t1=1 开始只会裁剪线段本身、永远不会延长（旧 bug：extend 后缩略图
     和未延长一模一样）。*/
  let t0 = -Infinity, t1 = Infinity;
  const p = [-dx, dx, -dy, dy];
  const q = [a.x, BOARD_ASPECT - a.x, a.y, 1 - a.y];
  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i]) < 1e-9) {
      if (q[i] < 0) return null;
    } else {
      const r = q[i] / p[i];
      if (p[i] < 0) {
        if (r > t1) return null;
        if (r > t0) t0 = r;
      } else {
        if (r < t0) return null;
        if (r < t1) t1 = r;
      }
    }
  }
  if (t1 <= t0) return null;
  return [
    { x: a.x + dx * t0, y: a.y + dy * t0 },
    { x: a.x + dx * t1, y: a.y + dy * t1 }
  ];
}

/** 算出真正被画出来的内容的包围盒（画板单位） */
function contentBox(state) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const include = (x, y) => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    x0 = Math.min(x0, x); y0 = Math.min(y0, y);
    x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  };

  const lines = Array.isArray(state.lines) ? state.lines : [];
  for (const l of lines) {
    const seg = segmentInBoard(l, !!state.extended);
    if (!seg) continue;
    include(seg[0].x, seg[0].y);
    include(seg[1].x, seg[1].y);
  }

  const marks = Array.isArray(state.marks) ? state.marks : [];
  for (const mk of marks) {
    if (!mk) continue;
    const mx = num(mk.x) * BOARD_ASPECT, my = num(mk.y);
    include(mx - 0.05, my - 0.05);
    include(mx + 0.05, my + 0.05);
  }

  /* 空作品（只有三角尺）时至少让尺子完整可见；完全空则退回整块画板 */
  if (x0 === Infinity) {
    const r = state.ruler;
    if (r && r.x != null) {
      const rx = num(r.x) * BOARD_ASPECT, ry = num(r.y);
      const s = Math.min(num(r.size, RULER_SCALE), RULER_SCALE);
      include(rx, ry); include(rx + s, ry); include(rx, ry + s);
    } else {
      return { x0: 0, y0: 0, x1: BOARD_ASPECT, y1: 1 };
    }
  }

  /* 极短的线/重合点给一个最小盒子，避免放大倍数爆炸 */
  if (x1 - x0 < 0.03) { const c = (x0 + x1) / 2; x0 = c - 0.015; x1 = c + 0.015; }
  if (y1 - y0 < 0.02) { const c = (y0 + y1) / 2; y0 = c - 0.01; y1 = c + 0.01; }
  return { x0, y0, x1, y1 };
}

/**
 * 在 ctx 的 (x, y, w, h) 矩形内画一件作品。
 * 内部所有「视觉尺寸」按 k = h / 100 等比缩放；几何内容则先包围盒居中放大。
 */
export function drawWork(ctx, x, y, w, h, state) {
  const s = state && typeof state === "object" ? state : {};
  const k = h / THUMB_H;
  const W = w;
  const H = h;
  const grid = 10 * k;

  /* 延长状态：固定用整块画板 [0,2.5]×[0,1] 作为取景框，不做内容包围盒放大。
     否则 contentBox 会把延长到边界的虚线也算进去、再一起放大回铺满缩略图，
     导致「延长前/后」看起来一模一样，缩略图无法体现延长。
     固定画板取景后：未延长是中间短线段，延长后实线+虚线真正画到边缘，一目了然。 */
  const box = s.extended
    ? { x0: 0, y0: 0, x1: BOARD_ASPECT, y1: 1 }
    : contentBox(s);
  const bw = box.x1 - box.x0;
  const bh = box.y1 - box.y0;
  /* 等比缩放：宽高用同一个 scale，角度不会变形 */
  const scale = Math.min((W * (1 - 2 * PAD)) / bw, (H * (1 - 2 * PAD)) / bh);
  const ox = (W - bw * scale) / 2 - box.x0 * scale;
  const oy = (H - bh * scale) / 2 - box.y0 * scale;
  /* 归一化坐标 → 缩略图像素；x 乘 2.5 是画板真实宽高比 */
  const mapN = (nx, ny) => ({ x: num(nx) * BOARD_ASPECT * scale + ox, y: num(ny) * scale + oy });
  const mapB = (p) => ({ x: p.x * scale + ox, y: p.y * scale + oy });

  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.rect(0, 0, W, H);
  ctx.clip();

  ctx.fillStyle = "#fbfeff";
  ctx.fillRect(0, 0, W, H);

  /* 网格是背景，固定密度，不跟着内容放大 */
  ctx.strokeStyle = "#e6eff9";
  ctx.lineWidth = Math.max(0.5, 1 * k);
  for (let gx = grid; gx < W; gx += grid) {
    ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, H); ctx.stroke();
  }
  for (let gy = grid; gy < H; gy += grid) {
    ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(W, gy); ctx.stroke();
  }

  /* 和画板一致：原线段实线，延长出去的部分虚线 */
  for (const l of Array.isArray(s.lines) ? s.lines : []) {
    const seg = segmentInBoard(l, !!s.extended);
    if (!seg) continue;
    const A = mapB({ x: num(l.a.x) * BOARD_ASPECT, y: num(l.a.y) });
    const B = mapB({ x: num(l.b.x) * BOARD_ASPECT, y: num(l.b.y) });
    const a = mapB(seg[0]);
    const b = mapB(seg[1]);
    ctx.strokeStyle = l.color || "#2f7bf6";
    ctx.lineWidth = 3.2 * k;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(A.x, A.y);
    ctx.lineTo(B.x, B.y);
    ctx.stroke();

    if (s.extended) {
      ctx.setLineDash([6 * k, 5 * k]);
      ctx.lineCap = "butt";
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(A.x, A.y); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(B.x, B.y); ctx.lineTo(b.x, b.y); ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  /* 直角标记：位置随内容放大，符号本身保持清晰可读的固定大小 */
  for (const mk of Array.isArray(s.marks) ? s.marks : []) {
    if (!mk) continue;
    const P = mapN(mk.x, mk.y);
    const r = 7 * k;
    const u = { x: Math.cos(num(mk.ang)), y: Math.sin(num(mk.ang)) };
    const v = { x: -Math.sin(num(mk.ang)), y: Math.cos(num(mk.ang)) };
    const su = mk.su === -1 ? -1 : 1;
    const sv = mk.sv === -1 ? -1 : 1;
    const A = { x: P.x + u.x * r * su, y: P.y + u.y * r * su };
    const C = { x: P.x + v.x * r * sv, y: P.y + v.y * r * sv };
    const B = { x: A.x + v.x * r * sv, y: A.y + v.y * r * sv };
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(A.x, A.y); ctx.lineTo(B.x, B.y); ctx.lineTo(C.x, C.y);
    ctx.strokeStyle = "rgba(255,255,255,.9)";
    ctx.lineWidth = 3.4 * k;
    ctx.stroke();
    ctx.strokeStyle = "#0f3d6b";
    ctx.lineWidth = 1.5 * k;
    ctx.stroke();
    ctx.restore();
  }

  /* 三角尺是辅助工具，不参与包围盒计算，但位置和尺寸跟着同一套变换 */
  if (s.ruler && s.ruler.x != null) {
    const r = s.ruler;
    const P = mapN(r.x, r.y);
    const size = Math.min(num(r.size, RULER_SCALE), RULER_SCALE) * scale;
    ctx.save();
    ctx.translate(P.x, P.y);
    ctx.rotate(num(r.rot));
    ctx.beginPath();
    ctx.moveTo(0, 0); ctx.lineTo(size, 0); ctx.lineTo(0, size); ctx.closePath();
    ctx.fillStyle = "rgba(226,244,252,.7)";
    ctx.fill();
    ctx.strokeStyle = "#5aa9dd";
    ctx.lineWidth = 1.4 * k;
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}
