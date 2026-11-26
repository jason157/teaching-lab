/**
 * groups.js —— 画板「分堆分类」层
 *
 * 与 board.js 的直线模式并列，共用同一个 canvas：
 *   - pieces[]  从作品收集框拖进来的缩略图卡片，可拖到画板任意位置（分堆）
 *   - strokes[]  空白处的自由手绘线，用来圈住某一堆（可以画任意条、任意形状）
 *
 * 设计要点：这一层不改动 board.js 里任何几何/延长/三角尺/直角/吸附算法，
 * 只在 render 与 pointer 事件上做「模式分派」。展开某件作品时把分堆现场
 * 存进 snapshot，切回直线模式；返回时恢复现场并把展开后的编辑回写缩略图。
 *
 * 所有坐标归一化到 [0,1]；画板与缩略图同为 2.5:1，因此 size 同时是宽、高比例。
 */

import { drawWork } from "./thumb.js";

const PIECE_SIZE = 0.16875;                   // 卡片宽度占画板比例（上一版再放大 20%：0.140625 × 1.2）
const PIECE_RATIO = 4 / 3;                    // 卡片外形宽高比 4:3
const PIECE_H_RATIO = 2.5 / PIECE_RATIO;      // 高度归一化系数 1.875（画板本身 2.5:1）
const STROKE_COLOR = "#f5871f";
const MAX_PIECES = 40;
const MAX_STROKES = 80;
const MAX_POINTS = 400;
const DBL_MS = 600;          // 双击判定窗口，触屏双击常慢于鼠标，放宽到 600ms

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const clone = (o) => JSON.parse(JSON.stringify(o));
const uid = (p) => p + "_" + Math.random().toString(36).slice(2, 9);

const CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳";
/** 拖入序号显示成 ①②③…，超过 20 退回普通括号序号 */
export function circledSeq(n) {
  const i = Math.max(1, Math.round(Number(n) || 1)) - 1;
  return CIRCLED[i] || "(" + (i + 1) + ")";
}

/** 只保留白名单几何字段，避免把运行时的 id / DOM 引用带进同步与撤销栈 */
function cleanWork(w) {
  const src = w && typeof w === "object" ? w : {};
  const lines = (Array.isArray(src.lines) ? src.lines : []).slice(0, 2).map((l) => {
    const a = l && l.a ? l.a : { x: 0, y: 0 };
    const b = l && l.b ? l.b : { x: 0, y: 0 };
    return {
      a: { x: +Number(a.x || 0).toFixed(5), y: +Number(a.y || 0).toFixed(5) },
      b: { x: +Number(b.x || 0).toFixed(5), y: +Number(b.y || 0).toFixed(5) },
      color: typeof l.color === "string" ? l.color.slice(0, 16) : "#2f7bf6"
    };
  });
  let ruler = null;
  if (src.ruler && typeof src.ruler === "object") {
    const r = src.ruler;
    ruler = {
      x: +Number(r.x || 0).toFixed(5),
      y: +Number(r.y || 0).toFixed(5),
      rot: Number(r.rot) || 0,
      size: Number(r.size) || 0.29
    };
  }
  const marks = (Array.isArray(src.marks) ? src.marks : []).slice(0, 8).map((m) => ({
    x: +Number(m.x || 0).toFixed(5),
    y: +Number(m.y || 0).toFixed(5),
    ang: Number(m.ang) || 0,
    su: m.su === -1 ? -1 : 1,
    sv: m.sv === -1 ? -1 : 1
  }));
  return { lines, extended: !!src.extended, ruler, marks };
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

export class GroupLayer {
  constructor(board) {
    this.b = board;
    this.pieces = [];
    this.strokes = [];
    this.snapshot = null;     // { pieces, strokes, pieceId } —— 展开作品前的分堆现场
    this.drag = null;
    this.hoverId = null;
    this.lastTap = null;
    this.pieceSeq = 0;        // 拖入序号：第 1 件标 1，第 2 件标 2，依次递增
    this.trayHover = false;   // 是否压在作品收集框上（只影响收集框高亮）
    this.removeHover = false; // 松手是否会删除：拖出画板任意位置都算
  }

  get isEmpty() { return !this.pieces.length && !this.strokes.length; }
  get hasSnapshot() { return !!this.snapshot; }

  /* ---------------- 状态导入导出 ---------------- */
  exportState() {
    return clone({
      pieces: this.pieces, strokes: this.strokes,
      snapshot: this.snapshot, pieceSeq: this.pieceSeq
    });
  }

  importState(s) {
    const d = s || {};
    /* 旧版本数据是 2.5:1 卡片，撤销恢复时把 y 重新夹到 4:3 的合法范围 */
    this.pieces = (Array.isArray(d.pieces) ? clone(d.pieces) : []).map((p, i) => ({
      ...p,
      seq: Math.max(1, Number(p.seq) || i + 1),
      y: clamp(Number(p.y) || 0, 0, 1 - (Number(p.size) || PIECE_SIZE) * PIECE_H_RATIO)
    }));
    this.strokes = Array.isArray(d.strokes) ? clone(d.strokes) : [];
    this.snapshot = d.snapshot ? clone(d.snapshot) : null;
    this.pieceSeq = Math.max(
      Number(d.pieceSeq) || 0,
      ...this.pieces.map((p) => p.seq),
      ...(this.snapshot && Array.isArray(this.snapshot.pieces)
        ? this.snapshot.pieces.map((p) => Number(p.seq) || 0) : [0])
    );
    this.drag = null;
    this.lastTap = null;
    this._endTrayHover();
  }

  /** 给「作品同步」用：只发几何，缩略图由两端本地重绘 */
  exportData() {
    return {
      pieces: this.pieces.map((p) => ({
        id: p.id,
        workId: p.workId,
        name: p.name,
        seq: p.seq || 0,
        x: +p.x.toFixed(5),
        y: +p.y.toFixed(5),
        size: +p.size.toFixed(5),
        work: cleanWork(p.work)
      })),
      strokes: this.strokes.map((s) => ({
        id: s.id,
        color: s.color,
        pts: s.pts.map((pt) => ({ x: +pt.x.toFixed(5), y: +pt.y.toFixed(5) }))
      }))
    };
  }

  /** 给「收到同步」用：全部字段做范围校验，防止异常数据把画板搞坏 */
  loadData(data) {
    const d = data || {};
    this.pieces = (Array.isArray(d.pieces) ? d.pieces : []).slice(0, MAX_PIECES).map((p, i) => {
      const size = clamp(Number(p.size) || PIECE_SIZE, 0.08, 0.6);
      return {
        id: String(p.id || uid("p")).slice(0, 32),
        workId: String(p.workId || "").slice(0, 32),
        name: String(p.name || "作品").slice(0, 16),
        seq: Math.max(1, Number(p.seq) || i + 1),
        x: clamp(Number(p.x) || 0, 0, 1 - size),
        y: clamp(Number(p.y) || 0, 0, 1 - size * PIECE_H_RATIO),
        size,
        work: cleanWork(p.work)
      };
    });
    this.strokes = (Array.isArray(d.strokes) ? d.strokes : []).slice(0, MAX_STROKES).map((s) => ({
      id: String(s.id || uid("s")).slice(0, 32),
      color: /^#[0-9a-fA-F]{3,8}$/.test(s.color) ? s.color : STROKE_COLOR,
      pts: (Array.isArray(s.pts) ? s.pts : []).slice(0, MAX_POINTS).map((pt) => ({
        x: clamp(Number(pt.x) || 0, 0, 1),
        y: clamp(Number(pt.y) || 0, 0, 1)
      }))
    }));
    this.snapshot = null;
    this.drag = null;
    this.lastTap = null;
    this.pieceSeq = Math.max(0, ...this.pieces.map((p) => p.seq));
    this._endTrayHover();
  }

  clear() {
    this.pieces = [];
    this.strokes = [];
    this.snapshot = null;
    this.drag = null;
    this.lastTap = null;
    this.pieceSeq = 0;
    this._endTrayHover();
  }

  /* ---------------- 作品卡片 ---------------- */
  addPiece(work, x, y) {
    if (this.pieces.length >= MAX_PIECES) {
      this.b.onNotify("画板上最多放 " + MAX_PIECES + " 件作品", "warn");
      return null;
    }
    const size = PIECE_SIZE;
    const p = {
      id: uid("p"),
      workId: String(work.id || "").slice(0, 32),
      name: String(work.authorName || (work.from === "teacher" ? "教师作品" : "学生作品")).slice(0, 16),
      /* 只标拖入序号，不再显示提交人 */
      seq: ++this.pieceSeq,
      x: clamp(x - size / 2, 0, 1 - size),
      y: clamp(y - (size * PIECE_H_RATIO) / 2, 0, 1 - size * PIECE_H_RATIO),
      size,
      work: cleanWork(work)
    };
    this.pieces.push(p);
    return p;
  }

  /** 把卡片拖出画板：只删画板上的这件，收集框/我的作品里的原件保留 */
  removePiece(id) {
    const i = this.pieces.findIndex((x) => x.id === id);
    if (i < 0) return false;
    this.pieces.splice(i, 1);
    if (this.snapshot) {
      if (this.snapshot.pieceId === id) this.snapshot = null;
      else this.snapshot.pieces = this.snapshot.pieces.filter((x) => x.id !== id);
    }
    this.drag = null;
    this.lastTap = null;
    this._endTrayHover();
    return true;
  }

  /** 指针是否落在作品收集框内（用 elementFromPoint，指针捕获时依然准确） */
  _trayAt(clientX, clientY) {
    const el = document.elementFromPoint(clientX, clientY);
    const tray = el && el.closest ? el.closest("[data-board-tray]") : null;
    return !!(tray && tray.offsetParent !== null);
  }

  /** 更新删除提示：压在收集框上只高亮收集框；拖出画板任意位置都算松手删除 */
  _setRemoveState(overTray, outside) {
    const nextTray = !!overTray;
    this.removeHover = nextTray || !!outside;
    if (nextTray === this.trayHover) return;
    this.trayHover = nextTray;
    this.b.onTrayHover(nextTray);
  }

  /** 指针是否离开了画板（用 board 外框，包含边框） */
  _outsideBoard(clientX, clientY) {
    const r = this.b.boardEl.getBoundingClientRect();
    return clientX < r.left || clientX > r.right || clientY < r.top || clientY > r.bottom;
  }

  _endTrayHover() {
    this.trayHover = false;
    this.removeHover = false;
    this.b.onTrayHover(false);
  }

  hitPiece(p) {
    for (let i = this.pieces.length - 1; i >= 0; i--) {
      const q = this.pieces[i];
      if (p.x >= q.x && p.x <= q.x + q.size &&
          p.y >= q.y && p.y <= q.y + q.size * PIECE_H_RATIO) return q;
    }
    return null;
  }

  /** 双击展开：先留一份分堆现场，再切到直线模式载入这件作品 */
  openPiece(id) {
    const p = this.pieces.find((x) => x.id === id);
    if (!p) return false;
    this.snapshot = { pieces: clone(this.pieces), strokes: clone(this.strokes), pieceId: id };
    this.b.enterLinesFromPiece(p);
    return true;
  }

  /** 返回分堆：恢复现场，并把展开期间的延长/三角尺等结果回写该缩略图 */
  backToGroups() {
    if (!this.snapshot) return false;
    const snap = this.snapshot;
    const s = this.b.getState();
    const pieces = clone(snap.pieces);
    const p = pieces.find((x) => x.id === snap.pieceId);
    if (p) {
      p.work = cleanWork({
        lines: s.lines, extended: s.extended, ruler: s.ruler, marks: s.marks
      });
    }
    this.pieces = pieces;
    this.strokes = clone(snap.strokes);
    this.snapshot = null;
    this.drag = null;
    this.b.enterGroups();
    return true;
  }

  /* ---------------- 渲染 ---------------- */
  render(ctx) {
    const b = this.b;
    const W = b.W, H = b.H;
    const view = b._viewRect();
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(view.x0, view.y0, view.w, view.h);
    b._grid(view);

    for (const s of this.strokes) {
      const pts = s.pts || [];
      if (!pts.length) continue;
      ctx.save();
      ctx.strokeStyle = s.color || STROKE_COLOR;
      ctx.lineWidth = 3.4 / b.view.scale;
      ctx.lineJoin = "round";
      ctx.lineCap = "round";
      if (pts.length === 1) {
        ctx.beginPath();
        ctx.arc(pts[0].x * W, pts[0].y * H, 2.2, 0, Math.PI * 2);
        ctx.fillStyle = s.color || STROKE_COLOR;
        ctx.fill();
      } else {
        ctx.beginPath();
        ctx.moveTo(pts[0].x * W, pts[0].y * H);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x * W, pts[i].y * H);
        ctx.stroke();
      }
      ctx.restore();
    }

    for (const p of this.pieces) {
      const active = !!this.drag && this.drag.type === "piece" && this.drag.id === p.id;
      this._drawPiece(ctx, p, active, active && this.removeHover);
    }
  }

  _drawPiece(ctx, p, active, willRemove) {
    const W = this.b.W, H = this.b.H;
    const x = p.x * W, y = p.y * H;
    const w = p.size * W, h = p.size * H * PIECE_H_RATIO;
    ctx.save();
    ctx.shadowColor = "rgba(31,80,130,.20)";
    ctx.shadowBlur = active ? 18 : 9;
    ctx.shadowOffsetY = active ? 5 : 3;
    ctx.fillStyle = "#fff";
    roundRect(ctx, x, y, w, h, 9);
    ctx.fill();
    ctx.shadowColor = "transparent";

    /* 卡片是 4:3，作品等比铺满整张卡片，不再另起一行写序号。
       drawWork 内部按内容包围盒居中放大，x/y 用同一个比例，角度不会变形。 */
    const pad = 2;
    drawWork(ctx, x + pad, y + pad,
      Math.max(10, w - pad * 2), Math.max(10, h - pad * 2), p.work || {});

    /* 圆圈序号直接叠在缩略图左上角，白色描边保证在任何底色上都看清 */
    const fs = Math.max(15, Math.round(h * 0.21));
    ctx.save();
    ctx.font = '700 ' + fs + 'px "PingFang SC","Microsoft YaHei",sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.max(3, fs * 0.24);
    ctx.strokeStyle = "rgba(255,255,255,.96)";
    const label = circledSeq(p.seq || 1);
    const lx = x + 8 + fs * 0.62, ly = y + 8 + fs * 0.62;
    ctx.strokeText(label, lx, ly);
    ctx.fillStyle = willRemove ? "#c0392b" : "#1465c0";
    ctx.fillText(label, lx, ly);

    if (willRemove) {
      ctx.font = '600 11px "PingFang SC","Microsoft YaHei",sans-serif';
      ctx.textAlign = "right";
      ctx.textBaseline = "bottom";
      ctx.lineWidth = 3;
      ctx.strokeText("松手移除", x + w - 8, y + h - 7);
      ctx.fillStyle = "#c0392b";
      ctx.fillText("松手移除", x + w - 8, y + h - 7);
    }
    ctx.restore();

    ctx.strokeStyle = willRemove ? "#c0392b" : (active ? "#2e7bf6" : "#a9cdf3");
    ctx.lineWidth = active ? 3 : 1.6;
    if (willRemove) ctx.setLineDash([6, 4]);
    roundRect(ctx, x, y, w, h, 9);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  /* ---------------- 指针 ---------------- */
  pointerDown(e, p, bp) {
    const W = this.b.W, H = this.b.H;
    const hit = this.hitPiece(p);
    const now = performance.now();

    /* 自定义双击：兼容触屏，且拖动过就不会误触发 */
    if (hit && this.lastTap && this.lastTap.id === hit.id &&
        now - this.lastTap.t < DBL_MS &&
        Math.hypot((p.x - this.lastTap.x) * W, (p.y - this.lastTap.y) * H) < 12) {
      this.lastTap = null;
      this.drag = null;
      this.openPiece(hit.id);
      return;
    }

    if (hit) {
      this.lastTap = { id: hit.id, t: now, x: p.x, y: p.y };
      this.b.pushUndo();
      this.drag = { type: "piece", id: hit.id, ox: p.x - hit.x, oy: p.y - hit.y };
      /* 被抓起的卡片置顶 */
      this.pieces = this.pieces.filter((q) => q.id !== hit.id).concat(hit);
      this.b.render();
      return;
    }

    this.lastTap = null;
    if (this.strokes.length >= MAX_STROKES) this.strokes.shift();
    this.b.pushUndo();
    const st = {
      id: uid("s"),
      color: STROKE_COLOR,
      pts: [{ x: clamp(p.x, 0, 1), y: clamp(p.y, 0, 1) }]
    };
    this.strokes.push(st);
    this.drag = { type: "stroke", id: st.id };
    this.b.render();
  }

  pointerMove(e, p, bp) {
    if (!this.drag) {
      const hit = this.hitPiece(p);
      const id = hit ? hit.id : null;
      if (id !== this.hoverId) { this.hoverId = id; }
      this.b.cv.style.cursor = hit ? "grab" : "crosshair";
      return;
    }
    if (this.drag.type === "piece") {
      const q = this.pieces.find((x) => x.id === this.drag.id);
      if (q) {
        q.x = clamp(p.x - this.drag.ox, 0, 1 - q.size);
        q.y = clamp(p.y - this.drag.oy, 0, 1 - q.size * PIECE_H_RATIO);
      }
      /* 拖出画板任意位置（含收集框、工具栏、页面空白处）松手即移除；
         只有压在收集框上时才额外高亮收集框 */
      this._setRemoveState(
        this._trayAt(e.clientX, e.clientY),
        this._outsideBoard(e.clientX, e.clientY)
      );
      this.b.render();
      return;
    }
    if (this.drag.type === "stroke") {
      const s = this.strokes.find((x) => x.id === this.drag.id);
      if (s && s.pts.length < MAX_POINTS) {
        const last = s.pts[s.pts.length - 1];
        const px = clamp(p.x, 0, 1), py = clamp(p.y, 0, 1);
        if (Math.hypot((px - last.x) * this.b.W, (py - last.y) * this.b.H) >= 2.5) {
          s.pts.push({ x: px, y: py });
          this.b.render();
        }
      }
    }
  }

  pointerUp(e) {
    const willRemove = !!(this.drag && this.drag.type === "piece" && this.removeHover);
    const pieceId = willRemove ? this.drag.id : null;
    if (this.drag && this.drag.type === "stroke") {
      const s = this.strokes.find((x) => x.id === this.drag.id);
      if (s && s.pts.length < 2) this.strokes = this.strokes.filter((x) => x.id !== s.id);
    }
    this.drag = null;
    this._endTrayHover();
    if (pieceId && this.b.removePiece(pieceId)) {
      this.b.onNotify("已从画板移除，原作品仍保留在作品栏里", "ok");
      return;
    }
    this.b.cv.style.cursor = "crosshair";
    this.b.render();
    this.b.onChange();
  }

  /** 指针取消（切窗口、触屏中断）时不要留下悬停态 */
  pointerCancel() {
    this.drag = null;
    this.lastTap = null;
    this._endTrayHover();
  }
}
