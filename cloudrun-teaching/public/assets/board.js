import { GroupLayer } from "./groups.js";
import { RULER_SCALE } from "./thumb.js";
export { RULER_SCALE };

/**
 * board.js —— 画板内核
 * 教师端与学生端共用同一份实现，保证同一件作品在两端形状完全一致。
 *
 * 关键约定：
 *  1. 坐标一律归一化到 [0,1]，画板内部宽高比恒为 ASPECT = 2.5 : 1，
 *     任何屏幕上渲染时只改变画板物理尺寸、不改变比例，作品不会被拉伸。
 *  2. 「延长」是带动画的：两条线段从各自端点缓缓生长到视野边界。
 *  3. 直线默认不显示端点；只有当指针靠近端点时才浮现一个小小的提示圈。
 *  4. 网格所有线同宽同色；缩放功能已移除，视图恒为 1 倍（保留换算层以复用几何代码）。
 *  5. 两线相交且夹角接近 90° 时，点击交点附近会标上直角符号——只标记真正的直角。
 *  6. 双模式：lines（直线/延长/三角尺）与 groups（作品缩略图分堆 + 自由画线圈选）。
 *     groups 的绘制与交互在 groups.js，本文件只做事件与渲染分派。
 *  7. 三角尺直角顶点靠近两线交点时自动吸附：顶点与交点重合、一条直角边与其中一条直线重合，
 *     另一条直角边即直角基准，便于直观比较两线夹角与直角的差别。
 */

export const ASPECT = 2.5;
export const LINE_COLORS = ["#2f7bf6", "#f5871f"];
export const MAX_LINES = 2;
const CELL_FILL = "#3b82f6";    // 上色模式固定蓝色
const CELL_BORDER = "#111111";  // 上色格子黑色边框

const EXT_DURATION = 560;
const RIGHT_ANGLE_TOL = 4;      // 度：夹角在 90°±4° 内才算垂直
const MARK_HIT = 26;            // 屏幕像素：点击交点附近的判定半径
const SNAP_ANGLE = 5;           // 度：与水平/竖直夹角小于它，画完自动拉平
const SNAP_GRID_PX = 7;         // 屏幕像素：拉平后离网格线这么近就吸附上去
const RULER_SNAP_PX = 38;       // 屏幕像素：三角尺直角顶点离两线交点这么近就吸附对齐

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3);

export class Board {
  constructor(canvas, opts = {}) {
    this.cv = canvas;
    this.ctx = canvas.getContext("2d");
    this.boardEl = canvas.parentElement;
    this.stageEl = this.boardEl.parentElement;
    this.onNotify = opts.onNotify || (() => {});
    this.onChange = opts.onChange || (() => {});
    this.onTrayHover = opts.onTrayHover || (() => {});
    this.onZoom = opts.onZoom || (() => {});
    this.maxHR = opts.maxHeightRatio || 0.66;
    this.mode = "lines";          // "lines" | "groups"
    this.fullscreen = false;
    const hintEl = this.boardEl.querySelector(".hint");
    this.baseHint = hintEl ? hintEl.innerHTML : "";
    this.lines = [];
    this.ruler = null;
    this.current = null;
    this.marks = [];         // 直角标记 { x, y, ang, su, sv, ids:[lineId,lineId] }
    this.rulerUsed = false;  // 本次是否用过三角尺（决定交点能否标注直角）
    this.lineSeq = 0;        // 直线身份证：换了一批直线，旧的直角标记就作废

    this.extTarget = 0;
    this.extAnim = 0;
    this.animFrom = 0;
    this.animStart = 0;
    this._raf = 0;

    /* 视图恒为 1 倍：缩放已移除，换算层保留以复用全部几何算法 */
    this.view = { scale: 1, cx: 0.5, cy: 0.5 };
    this.zoomAnim = null;
    this.zoomDir = 1;
    this.panMode = false;        // 拖动模式：拖动画板，把视野外的部分拖进来
    this.colorMode = false;      // 上色模式：按住拖动，划过的背景格子连续上色（固定蓝色 + 黑边）
    this.colorCells = new Map(); // 已被上色的格子：key "gx,gy" -> 颜色
    this.groups = new GroupLayer(this);

    this.undoStack = [];
    this.drag = null;
    this.hoverEnd = null;
    this.pointers = new Map();
    this.pinch = null;
    this.dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.W = 0;
    this.H = 0;

    this._bindPointer();
    this.resize();
    window.addEventListener("resize", () => this.resize());
  }

  /* ---------------- 尺寸与比例 ---------------- */
  resize() {
    const stageW = this.stageEl.clientWidth || 800;
    const maxH = this.fullscreen
      ? Math.max(240, window.innerHeight - 112)
      : Math.min(window.innerHeight * this.maxHR, 1000);
    let iw = stageW;
    let ih = iw / ASPECT;
    if (ih > maxH - 6) {
      ih = maxH - 6;
      iw = ih * ASPECT;
    }
    iw = Math.round(iw);
    ih = Math.round(ih);

    this.boardEl.style.width = iw + 6 + "px";
    this.boardEl.style.height = ih + 6 + "px";
    this.classifyEl = this.classifyEl || document.querySelector(".classify");
    if (this.classifyEl) this.classifyEl.style.height = ih + "px";

    this.W = iw;
    this.H = ih;
    this.cv.width = Math.round(iw * this.dpr);
    this.cv.height = Math.round(ih * this.dpr);
    this._clampView();
    this.render();
  }

  /* ---------------- 状态 ---------------- */
  get extended() { return this.extTarget === 1; }
  get isEmpty() {
    return this.mode === "groups" ? this.groups.isEmpty : this.lines.length === 0;
  }
  get hasSnapshot() { return !!(this.groups && this.groups.snapshot); }

  getState() {
    const s = {
      lines: JSON.parse(JSON.stringify(this.lines)),
      extended: !!this.extTarget,
      ruler: this.ruler ? JSON.parse(JSON.stringify(this.ruler)) : null,
      marks: JSON.parse(JSON.stringify(this.marks)),
      colorCells: Array.from(this.colorCells.entries()),
      mode: this.mode
    };
    if (this.mode === "groups") {
      const d = this.groups.exportData();
      s.pieces = d.pieces;
      s.strokes = d.strokes;
    }
    return s;
  }

  load(state, current) {
    this.lines = JSON.parse(JSON.stringify(state.lines || []));
    this.extTarget = state.extended ? 1 : 0;
    this.extAnim = this.extTarget;
    this.ruler = state.ruler ? JSON.parse(JSON.stringify(state.ruler)) : null;
    /* 旧作品里存的是老尺寸，统一按当前常量，免得载入后又变回大尺子 */
    if (this.ruler) this.ruler.size = RULER_SCALE;
    this.marks = Array.isArray(state.marks) ? JSON.parse(JSON.stringify(state.marks)) : [];
    /* 直线在网络上不传 id（服务端只白名单几何字段），载入后重新发号，
       并把旧标记重新绑到这一对直线上——作品里的标记本来就是这两条线的 */
    this.lines.forEach((l) => { l.id = ++this.lineSeq; });
    const pair = this.lines.map((l) => l.id).slice(0, 2);
    this.marks.forEach((m) => { m.ids = pair.slice(); });
    this.rulerUsed = !!this.ruler;
    this.colorCells = new Map(Array.isArray(state.colorCells) ? state.colorCells : []);
    this.current = current || null;
    this.mode = "lines";
    this.undoStack = [];
    this.resetView();
    this.setHintForMode();
    this.render();
    this.onChange();
  }

  /* ---------------- 模式：直线 / 分堆 ---------------- */
  loadGroups(data, current) {
    this.mode = "groups";
    this.groups.loadData(data);
    this.lines = [];
    this.ruler = null;
    this.marks = [];
    this.extTarget = 0;
    this.extAnim = 0;
    this.current = current || null;
    this.undoStack = [];
    this.resetView();
    this.setHintForMode();
    this.render();
    this.onChange();
  }

  /** 从作品收集框拖一件作品进画板：自动进入分堆模式 */
  addPiece(work, x, y) {
    this.pushUndo();
    if (this.mode !== "groups") {
      this.mode = "groups";
      this.lines = [];
      this.ruler = null;
      this.marks = [];
      this.extTarget = 0;
      this.extAnim = 0;
      this.current = null;
    }
    const p = this.groups.addPiece(work, x, y);
    this.setHintForMode();
    this.render();
    this.onChange();
    return p;
  }

  /** 把画板上的作品卡片拖回收集框：只删画板卡片，不动收集框里的原作品 */
  removePiece(id) {
    if (this.mode !== "groups" || !this.groups) return false;
    if (!this.groups.removePiece(id)) return false;
    this.setHintForMode();
    this.render();
    this.onChange();
    return true;
  }

  /** 双击缩略图：分堆现场已由 groups 保存，这里载入这件作品进入直线模式 */
  enterLinesFromPiece(p) {
    this.mode = "lines";
    this.load(p.work, { id: p.workId || p.id, name: p.name || "作品", from: "group" });
    this.onChange();
  }

  /**
   * 显式切换画板模式：lines = 画直线，groups = 拖动作品到画板分堆。
   * 两套现场分别完整保存在 this.lines 与 this.groups 里，切换只改 mode，
   * 不再清空任何一边——切回来时上次的直线/分类结果都原样还在。
   */
  switchMode(mode) {
    if (mode !== "lines" && mode !== "groups") return;
    this.mode = mode;
    this.undoStack = [];
    this.drag = null;
    this.hoverEnd = null;
    this.resetView();
    this.setHintForMode();
    this.render();
    this.onChange();
  }

  /** 回到分堆现场 */
  enterGroups() { this.switchMode("groups"); }

  /** 切到画直线模式 */
  enterLines() { this.switchMode("lines"); }

  /**
   * 左栏模式按钮的一键切换：画直线 ⇄ 作品分类。
   * 两套现场各自常驻在 this.lines / this.groups，切换只改 mode，谁都不清空：
   *   - 切到分类：直线（含延长/三角尺/直角标记）原样留着；
   *   - 切回直线：分类作品与圈选结果原样留着，再切回分类还能看到上次的分类。
   * 返回切换后的模式名。
   */
  toggleMode() {
    this.mode = this.mode === "groups" ? "lines" : "groups";
    this.undoStack = [];
    this.drag = null;
    this.hoverEnd = null;
    this.resetView();
    this.setHintForMode();
    this.render();
    this.onChange();
    return this.mode;
  }

  openPiece(id) { return this.mode === "groups" && this.groups.openPiece(id); }
  backToGroups() { return this.groups.backToGroups(); }

  /** 全屏：只改画板尺寸上限；隐藏哪些 UI 由外层 CSS 负责 */
  setFullscreen(on) {
    this.fullscreen = !!on;
    this.resize();
  }

  setHintForMode() {
    const el = this.boardEl.querySelector(".hint");
    if (!el) return;
    if (this.mode === "groups") {
      el.innerHTML = "把作品拖到画板上 · 拖动卡片分堆<br>拖出画板即可移除 · 空白处画线圈选 · 双击展开作品";
    } else if (this.hasSnapshot) {
      el.innerHTML = "已展开作品：可延长、放三角尺、标直角<br>点右上角「返回分堆」回到分类结果";
    } else {
      el.innerHTML = this.baseHint;
    }
  }

  clear() {
    this.pushUndo();
    if (this.mode === "groups") {
      this.groups.clear();
      this.setHintForMode();
      this.render();
      this.onChange();
      return;
    }
    this.lines = [];
    this.ruler = null;
    this.marks = [];
    this.colorCells.clear();
    this.rulerUsed = false;
    this.current = null;
    this.extTarget = 0;
    this.extAnim = 0;
    this.resetView();
    this.render();
    this.onChange();
  }

  /**
   * 换一批直线（随机生成、外部注入）。
   * 新直线拿新身份，旧的直角标记立刻作废——
   * 否则随机生成一组新的两条线后，上一组的直角符号会赖在原地。
   */
  setLines(lines) {
    this.lines = Array.isArray(lines) ? lines : [];
    this.lines.forEach((l) => { l.id = ++this.lineSeq; });
    this.marks = [];
    this.current = null;
    this.extTarget = 0;
    this.extAnim = 0;
    this.mode = "lines";
    this.setHintForMode();
    this.render();
    this.onChange();
  }

  /* ---------------- 撤销 ---------------- */
  pushUndo() {
    this.undoStack.push(JSON.stringify({
      lines: this.lines,
      ext: this.extTarget,
      ruler: this.ruler,
      current: this.current,
      marks: this.marks,
      colorCells: Array.from(this.colorCells.entries()),
      mode: this.mode,
      groups: this.groups.exportState()
    }));
    if (this.undoStack.length > 30) this.undoStack.shift();
  }

  undo() {
    if (!this.undoStack.length) return false;
    const s = JSON.parse(this.undoStack.pop());
    this.lines = s.lines;
    this.extTarget = s.ext;
    this.extAnim = s.ext;
    this.ruler = s.ruler;
    this.current = s.current;
    this.marks = s.marks || [];
    this.colorCells = new Map(Array.isArray(s.colorCells) ? s.colorCells : []);
    this.mode = s.mode === "groups" ? "groups" : "lines";
    this.groups.importState(s.groups);
    this.setHintForMode();
    this.render();
    this.onChange();
    return true;
  }

  /* ---------------- 延长 ---------------- */
  toggleExtend() {
    if (this.isEmpty) {
      this.onNotify("请先画出直线", "warn");
      return;
    }
    this.pushUndo();
    this.animFrom = this.extAnim;
    this.extTarget = this.extTarget ? 0 : 1;
    this.animStart = performance.now();
    this._animate();
    this.onChange();
  }

  _animate() {
    if (this._raf) return;
    const step = () => {
      const t = Math.min(1, (performance.now() - this.animStart) / EXT_DURATION);
      this.extAnim = this.animFrom + (this.extTarget - this.animFrom) * easeOutCubic(t);
      this.render();
      if (t < 1) {
        this._raf = requestAnimationFrame(step);
      } else {
        this._raf = 0;
        this.extAnim = this.extTarget;
        this.render();
      }
    };
    this._raf = requestAnimationFrame(step);
  }

  /* ---------------- 三角尺 ---------------- */
  toggleRuler() {
    this.pushUndo();
    if (this.ruler) {
      this.ruler = null;
      this.onNotify("已收起三角尺");
    } else {
      this.ruler = this._defaultRuler();
      this.rulerUsed = true;
      this._snapNotified = false;
      this.onNotify("三角尺已放上画板：拖动移动，拖圆点旋转；靠近交点会自动对齐");
    }
    this.render();
    this.onChange();
  }

  /** 屏幕上的尺子边长恒定：放大时同步缩小它在画板坐标系里的尺寸 */
  _rulerBase() {
    return Math.min(this.W, this.H) * RULER_SCALE;
  }

  _rulerS() {
    return this._rulerBase() / this.view.scale;
  }

  /** 放尺时自动算一个「整把尺都在画板内」的位置，避免一放上去就被边缘裁掉 */
  _defaultRuler() {
    const s = this._rulerS();
    const rot = -Math.PI / 5;
    const cos = Math.cos(rot);
    const sin = Math.sin(rot);
    const pts = [[0, 0], [s, 0], [0, s]];
    let minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
    for (const [u, v] of pts) {
      const x = u * cos - v * sin;
      const y = u * sin + v * cos;
      minX = Math.min(minX, x); maxX = Math.max(maxX, x);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    }
    const cx = this.W * 0.68;
    const cy = this.H * 0.5;
    let ox = cx - (minX + maxX) / 2;
    let oy = cy - (minY + maxY) / 2;
    ox = clamp(ox, 14 - minX, this.W - 14 - maxX);
    oy = clamp(oy, 14 - minY, this.H - 14 - maxY);
    return {
      x: ox / this.W,
      y: oy / this.H,
      rot,
      size: RULER_SCALE
    };
  }

  rulerGeometry() {
    const r = this.ruler;
    const s = this._rulerS();
    const ox = r.x * this.W;
    const oy = r.y * this.H;
    const cos = Math.cos(r.rot);
    const sin = Math.sin(r.rot);
    const tp = (u, v) => ({ x: ox + u * cos - v * sin, y: oy + u * sin + v * cos });
    const hd = s * 0.13;   // 旋转手柄离直角顶点的距离：按尺子边长成比例
    return { s, ox, oy, tp, handle: tp(-hd, -hd), A: tp(0, 0), B: tp(s, 0), C: tp(0, s) };
  }

  /**
   * 三角尺靠近两条直线的交点时自动吸附：
   *  - 直角顶点 A 精确落到交点上；
   *  - 旋转到「一条直角边与其中一条直线重合」的角度。
   * 这样另一条直角边就是直角基准，学生能直观看出两线夹角与直角的差别。
   *
   * 返回吸附后的 { x, y, rot }（x/y 归一化、rot 为画板像素空间角度）；
   * 不满足条件（没放尺、不足两条线、平行、交点在板外、离得太远）返回 null。
   */
  _snapRulerToCross() {
    if (!this.ruler || this.lines.length < 2) return null;
    const it = this._intersection();
    if (!it) return null;                       // 平行或重合
    if (it.x < 0 || it.x > this.W || it.y < 0 || it.y > this.H) return null;

    const g = this.rulerGeometry();
    if (Math.hypot(g.A.x - it.x, g.A.y - it.y) > RULER_SNAP_PX) return null;

    /* 两条直线的方向角（画板像素空间）。直线无方向，后面用 ±π 覆盖两端。 */
    const dirs = [];
    for (const l of this.lines) {
      const a = this._bp(l.a);
      const b = this._bp(l.b);
      if (Math.hypot(b.x - a.x, b.y - a.y) < 1e-6) continue;
      dirs.push(Math.atan2(b.y - a.y, b.x - a.x));
    }
    if (!dirs.length) return null;

    /* 候选角：AB 边贴线（偏移 0）或 AC 边贴线（偏移 π/2），每条线两个朝向。
       取与当前朝向最接近的一个，避免吸附瞬间尺子突然翻转。 */
    const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));
    let rot = this.ruler.rot;
    let best = Infinity;
    for (const d of dirs) {
      for (const off of [0, Math.PI / 2]) {
        for (const flip of [0, Math.PI]) {
          const cand = d + off + flip;
          const dist = Math.abs(wrap(cand - this.ruler.rot));
          if (dist < best) { best = dist; rot = cand; }
        }
      }
    }

    return { x: it.x / this.W, y: it.y / this.H, rot };
  }

  /* ---------------- 坐标换算 ---------------- */
  /** 归一化 → 画板像素（不含缩放，用于绘制） */
  _bp(p) { return { x: p.x * this.W, y: p.y * this.H }; }

  /** 归一化 → 屏幕像素（含缩放，用于命中判定） */
  _sp(p) {
    const s = this.view.scale;
    return {
      x: ((p.x - this.view.cx) * s + 0.5) * this.W,
      y: ((p.y - this.view.cy) * s + 0.5) * this.H
    };
  }

  /** 屏幕像素（画板内坐标）→ 归一化 */
  _toWorld(sx, sy) {
    const s = this.view.scale;
    return {
      x: (sx / this.W - 0.5) / s + this.view.cx,
      y: (sy / this.H - 0.5) / s + this.view.cy
    };
  }

  /**
   * 无限延长。
   * 画布是无限大的，所以不裁到画板 0~W / 0~H——那样线头会停在画板边缘，
   * 缩小时一眼就看见「断了」。改成裁到**当前视野**再往外放 4px：
   * 线一直画到看不见的地方，缩小后继续往画板外延伸，永远没有线头。
   */
  extendSeg(l) {
    const p1 = this._bp(l.a);
    const p2 = this._bp(l.b);
    const dx = p2.x - p1.x;
    const dy = p2.y - p1.y;
    if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return [p1, p2];

    const v = this._viewRect();
    const pad = 4 / this.view.scale;      // 屏幕外多留一点，避免抗锯齿露出端头
    const x0 = v.x0 - pad;
    const x1 = v.x1 + pad;
    const y0 = v.y0 - pad;
    const y1 = v.y1 + pad;

    let tMin = -1e9;
    let tMax = 1e9;
    if (Math.abs(dx) > 1e-6) {
      const a = (x0 - p1.x) / dx;
      const b = (x1 - p1.x) / dx;
      tMin = Math.max(tMin, Math.min(a, b));
      tMax = Math.min(tMax, Math.max(a, b));
    }
    if (Math.abs(dy) > 1e-6) {
      const a = (y0 - p1.y) / dy;
      const b = (y1 - p1.y) / dy;
      tMin = Math.max(tMin, Math.min(a, b));
      tMax = Math.min(tMax, Math.max(a, b));
    }
    if (tMax <= tMin) return [p1, p2];
    return [
      { x: p1.x + dx * tMin, y: p1.y + dy * tMin },
      { x: p1.x + dx * tMax, y: p1.y + dy * tMax }
    ];
  }

  /* ---------------- 视图（缩放 / 平移） ---------------- */

  /** 拖动模式下允许视图平移到画板外，把远处视野外的直线交点拖进来看 */
  _clampView() {
    const s = this.view.scale;
    if (this.panMode) {
      /* 画布是无限大的：拖动模式放宽到画板外一大圈，足以看到延长的直线在远处相交 */
      const span = 2.5;
      this.view.cx = clamp(this.view.cx, 0.5 - span, 0.5 + span);
      this.view.cy = clamp(this.view.cy, 0.5 - span, 0.5 + span);
      return;
    }
    if (s <= 1 + 1e-4) {
      /* 非拖动模式、1 倍及以下：整块画板居中，四周露出桌面 */
      this.view.cx = 0.5;
      this.view.cy = 0.5;
      return;
    }
    const hx = 0.5 / s;
    this.view.cx = clamp(this.view.cx, hx, 1 - hx);
    this.view.cy = clamp(this.view.cy, hx, 1 - hx);
  }

  resetView() {
    this.view = { scale: 1, cx: 0.5, cy: 0.5 };
    this.zoomAnim = null;
    if (this.panMode) this.setPanMode(false);
    this.onZoom();
  }

  /** 拖动模式：按住画板可把视野外的部分拖进来；开启时自动关掉上色模式 */
  setPanMode(on) {
    this.panMode = !!on;
    if (this.panMode) this.colorMode = false;
    this.drag = null;
    this.hoverEnd = null;
    this.cv.style.cursor = this.panMode ? "grab" : "crosshair";
    if (!this.panMode) { this.view.cx = 0.5; this.view.cy = 0.5; }
    this.render();
    this.onZoom();
  }

  /** 上色模式：点击背景格子随机上色；开启时自动关掉拖动模式 */
  setColorMode(on) {
    this.colorMode = !!on;
    if (this.colorMode) {
      this.panMode = false;
      this.view.cx = 0.5;
      this.view.cy = 0.5;
    }
    this.drag = null;
    this.hoverEnd = null;
    this.cv.style.cursor = this.colorMode ? "pointer" : "crosshair";
    this.render();
    this.onZoom();
  }

  /** 画板像素坐标 → 格号（与渲染网格共用 _gridStep，保证上色落在看得见的格子里） */
  _cellOf(b) {
    const step = this._gridStep();
    return { gx: Math.floor(b.x / step), gy: Math.floor(b.y / step) };
  }

  /**
   * 给一个格子上色（固定蓝色）。格子已上过色则跳过，避免拖拽时反复写同一格。
   * 返回本次是否新增了格子，便于拖拽时只在有变化时才重绘。
   */
  _paintOne(gx, gy) {
    const key = gx + "," + gy;
    if (this.colorCells.has(key)) return false;
    this.colorCells.set(key, CELL_FILL);
    return true;
  }

  /**
   * 在上色模式下按住并拖动：把上一次位置到当前位置之间「划过的所有格子」都上色。
   * 用 Bresenham 直线算法补齐两格之间的整数格号，快速拖动也不会跳格。
   */
  paintStroke(from, to) {
    let { gx: x0, gy: y0 } = from;
    const { gx: x1, gy: y1 } = to;
    const dx = Math.abs(x1 - x0);
    const dy = Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx - dy;
    let changed = false;
    for (;;) {
      if (this._paintOne(x0, y0)) changed = true;
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 > -dy) { err -= dy; x0 += sx; }
      if (e2 < dx) { err += dx; y0 += sy; }
    }
    return changed;
  }

  /* ---------------- 几何 ---------------- */
  /** 两条直线的交点 + 夹角（角度在画板像素空间计算，与屏幕一致） */
  _intersection() {
    if (this.lines.length < 2) return null;
    const [l1, l2] = this.lines;
    const P1 = this._bp(l1.a);
    const P2 = this._bp(l1.b);
    const P3 = this._bp(l2.a);
    const P4 = this._bp(l2.b);
    const d1 = { x: P2.x - P1.x, y: P2.y - P1.y };
    const d2 = { x: P4.x - P3.x, y: P4.y - P3.y };
    const n1 = Math.hypot(d1.x, d1.y);
    const n2 = Math.hypot(d2.x, d2.y);
    if (n1 < 1e-6 || n2 < 1e-6) return null;
    const den = d1.x * d2.y - d1.y * d2.x;
    if (Math.abs(den) < 1e-6) return null;   // 平行或重合
    const t = ((P3.x - P1.x) * d2.y - (P3.y - P1.y) * d2.x) / den;
    const x = P1.x + d1.x * t;
    const y = P1.y + d1.y * t;
    const cos = Math.abs((d1.x * d2.x + d1.y * d2.y) / (n1 * n2));
    const angle = (Math.acos(Math.min(1, cos)) * 180) / Math.PI;
    return { x, y, angle, ang: Math.atan2(d1.y, d1.x) };
  }

  /** 直角符号画在哪个象限：选墨迹较多的那一侧 */
  _markQuadrant(ix, iy, ang) {
    let cx = 0;
    let cy = 0;
    for (const l of this.lines) {
      const a = this._bp(l.a);
      const b = this._bp(l.b);
      cx += a.x + b.x;
      cy += a.y + b.y;
    }
    cx /= 4;
    cy /= 4;
    const dx = cx - ix;
    const dy = cy - iy;
    const cos = Math.cos(-ang);
    const sin = Math.sin(-ang);
    const u = dx * cos - dy * sin;
    const v = dx * sin + dy * cos;
    return { su: u >= 0 ? 1 : -1, sv: v >= 0 ? 1 : -1 };
  }

  hasMarkNear(ix, iy, tol) {
    return this.marks.some((m) =>
      Math.hypot(m.x * this.W - ix, m.y * this.H - iy) < (tol || 14));
  }

  /**
   * 直角标记跟着这一对直线走。
   *  - 拖动直线（平移）：交点跟着挪、夹角不变 → 标记一起被拖走；
   *  - 拖动端点或另一条线：夹角一旦离开 90°±4° → 标记自动消失；
   *  - 随机生成 / 清空 / 载入别的作品：直线换了身份 → 标记作废。
   * 每次渲染前跑一遍，标记就不会变成「贴在旧位置的一枚图章」。
   */
  _syncMarks() {
    if (!this.marks.length) return;
    if (this.lines.length < 2) { this.marks = []; return; }

    const ids = this.lines.map((l) => l.id);
    const it = this._intersection();
    const kept = [];
    for (const m of this.marks) {
      /* 没有绑定信息、或绑定的直线已经不在了 → 作废 */
      if (!Array.isArray(m.ids) || m.ids.length !== 2) continue;
      if (!(ids.indexOf(m.ids[0]) >= 0 && ids.indexOf(m.ids[1]) >= 0)) continue;
      if (!it) continue;
      if (Math.abs(it.angle - 90) > RIGHT_ANGLE_TOL) continue;
      m.x = it.x / this.W;
      m.y = it.y / this.H;
      m.ang = it.ang;
      kept.push(m);
    }
    this.marks = kept;
  }

  /**
   * 点击交点附近：标上直角符号（或在已有标记时取消）。
   * 只有真正的直角才标——这是教学工具，给 60° 的两条线打直角符号会教错学生。
   */
  tapIntersectionNear(p) {
    if (this.lines.length < 2) return false;
    const it = this._intersection();
    if (!it) return false;

    const sp = this._sp({ x: it.x / this.W, y: it.y / this.H });
    const dp = this._sp(p);
    if (Math.hypot(sp.x - dp.x, sp.y - dp.y) > MARK_HIT) return false;

    if (this.hasMarkNear(it.x, it.y)) {
      this.pushUndo();
      this.marks = this.marks.filter((m) =>
        Math.hypot(m.x * this.W - it.x, m.y * this.H - it.y) >= 14);
      this.render();
      this.onChange();
      this.onNotify("已取消直角标记");
      return true;
    }

    const inside = it.x >= 0 && it.x <= this.W && it.y >= 0 && it.y <= this.H;
    if (!inside) {
      this.onNotify("交点不在画板内，先点「延长」再看", "warn");
      return true;
    }
    if (!this.rulerUsed) {
      this.onNotify("先用三角尺量一量，再点交点处标注", "warn");
      return true;
    }

    if (Math.abs(it.angle - 90) > RIGHT_ANGLE_TOL) {
      this.onNotify("两线相交，夹角约 " + Math.round(it.angle) + "°，不是直角", "warn");
      return true;
    }

    this.pushUndo();
    const q = this._markQuadrant(it.x, it.y, it.ang);
    this.marks.push({
      x: it.x / this.W,
      y: it.y / this.H,
      ang: it.ang,
      su: q.su,
      sv: q.sv,
      ids: this.lines.map((l) => l.id).slice(0, 2)   // 绑定到这两条直线
    });
    this.render();
    this.onChange();
    this.onNotify("两条直线互相垂直（90°），已标上直角符号", "ok");
    return true;
  }

  /* ---------------- 渲染 ---------------- */
  render() {
    const ctx = this.ctx;
    const dpr = this.dpr;
    const s = this.view.scale;

    /* 直角标记先跟直线对一次账：直线动了它就跟着挪，直线换了它就消失 */
    this._syncMarks();

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, this.W, this.H);

    /* 世界层：受缩放影响 */
    ctx.save();
    ctx.setTransform(
      dpr * s, 0, 0, dpr * s,
      dpr * (this.W / 2 - this.view.cx * this.W * s),
      dpr * (this.H / 2 - this.view.cy * this.H * s)
    );
    const view = this._viewRect();
    if (this.mode === "groups") {
      this.groups.render(ctx);
      ctx.restore();
      this._hint();
      return;
    }
    /* 画布是无限大的：可见范围一律铺白，网格铺满整个视野 */
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(view.x0, view.y0, view.w, view.h);
    this._grid(view);
    /* 上色格画在网格之上：固定蓝色半透明填充 + 黑边框，边框不被网格线冲淡；
       直线在更后面绘制，所以颜色格不会盖住学生画的线。 */
    this._colorCells(view);
    for (const l of this.lines) this._line(l);
    this._ruler();
    /* 直角标记是「结论」，画在尺子之上，免得量完之后还被尺子盖住 */
    this._rightAngles();
    ctx.restore();

    /* 屏幕层：不受缩放影响 */
    this._endpointHints();
    this._hint();
  }

  /**
   * 当前视野在「画板像素坐标系」里的范围。
   * scale < 1 时比画板大（看得到画板以外的地方），scale > 1 时比画板小。
   * 画布当成无限大，所以网格要按这个范围铺，而不是只铺 0~W / 0~H。
   */
  _viewRect() {
    const s = this.view.scale;
    const hw = this.W / 2 / s;
    const hh = this.H / 2 / s;
    const x0 = this.view.cx * this.W - hw;
    const y0 = this.view.cy * this.H - hh;
    return { x0, y0, x1: x0 + hw * 2, y1: y0 + hh * 2, w: hw * 2, h: hh * 2 };
  }

  /** 网格步长：画网格、吸附都用它，保证吸的是「看得见的那条线」 */
  _gridStep() {
    const s = this.view.scale;
    const base = Math.max(22, Math.round(this.W / 26));
    let step = base;
    while (step * s > 54) step /= 2;
    while (step * s < 20) step *= 2;
    if (step < 3) step = 3;
    return step;
  }

  /**
   * 画完一条线后的自动矫正：
   *  - 与水平/竖直夹角 < 5° → 直接拉平 / 拉直（角度必须在像素空间算，
   *    画板是 2.5:1，用归一化坐标算角度会算歪）；
   *  - 拉平之后，如果这条线离某条网格线很近（7 屏幕像素内），顺手吸附上去。
   * 返回 "h"（拉成水平）、"v"（拉成竖直）或 null（不动）。
   */
  _snapNewLine(l) {
    const A = this._bp(l.a);
    const B = this._bp(l.b);
    const dx = B.x - A.x;
    const dy = B.y - A.y;
    if (Math.hypot(dx, dy) < 1) return null;

    const deg = (Math.atan2(Math.abs(dy), Math.abs(dx)) * 180) / Math.PI;   // 0~90
    let horizontal = null;
    if (deg <= SNAP_ANGLE) horizontal = true;
    else if (90 - deg <= SNAP_ANGLE) horizontal = false;
    if (horizontal === null) return null;

    const step = this._gridStep();
    const tol = SNAP_GRID_PX / this.view.scale;
    if (horizontal) {
      const mid = (A.y + B.y) / 2;
      const grid = Math.round(mid / step) * step;
      const y = Math.abs(grid - mid) <= tol ? grid : mid;
      l.a.y = l.b.y = clamp(y / this.H, 0, 1);
    } else {
      const mid = (A.x + B.x) / 2;
      const grid = Math.round(mid / step) * step;
      const x = Math.abs(grid - mid) <= tol ? grid : mid;
      l.a.x = l.b.x = clamp(x / this.W, 0, 1);
    }
    return horizontal ? "h" : "v";
  }

  /** 上过色的背景格子：固定蓝色半透明填充 + 黑色描边，画在网格之上 */
  _colorCells(rect) {
    if (!this.colorCells || !this.colorCells.size) return;
    const ctx = this.ctx;
    const s = this.view.scale;
    const step = this._gridStep();
    const R = rect || this._viewRect();
    ctx.save();
    ctx.lineWidth = 1.4 / s;   // 屏幕上边框粗细恒定
    ctx.strokeStyle = CELL_BORDER;
    for (const [key] of this.colorCells) {
      const [gx, gy] = key.split(",").map(Number);
      const x0 = gx * step;
      const y0 = gy * step;
      /* 视野外的格子直接跳过，省得平移远了还画一堆 */
      if (x0 + step < R.x0 || x0 > R.x1 || y0 + step < R.y0 || y0 > R.y1) continue;
      ctx.fillStyle = CELL_FILL;
      ctx.globalAlpha = 0.55;  // 半透明：压住网格但还能透出底纹
      ctx.fillRect(x0, y0, step, step);
      ctx.globalAlpha = 1;     // 边框保持实心黑
      ctx.strokeRect(x0, y0, step, step);
    }
    ctx.restore();
  }

  /**
   * 统一网格：所有线同宽同色，不画细分线、不画加深主线、不做缩放闪色，
   * 因此不会出现「有的粗、有的细」。半像素对齐保证任何 dpr 下都锐利。
   */
  _grid(rect) {
    const ctx = this.ctx;
    const s = this.view.scale;
    const R = rect || this._viewRect();
    const step = this._gridStep();
    const x0 = R.x0 - 1, x1 = R.x1 + 1;
    const y0 = R.y0 - 1, y1 = R.y1 + 1;
    const wx0 = this.view.cx * this.W;
    const wy0 = this.view.cy * this.H;
    const snapX = (x) =>
      ((Math.round((x - wx0) * s + this.W / 2) + 0.5) - this.W / 2) / s + wx0;
    const snapY = (y) =>
      ((Math.round((y - wy0) * s + this.H / 2) + 0.5) - this.H / 2) / s + wy0;

    ctx.save();
    ctx.lineCap = "butt";
    ctx.strokeStyle = "#b9d2e8";
    ctx.lineWidth = 1 / s;
    ctx.beginPath();
    for (let x = Math.floor(x0 / step) * step; x <= x1; x += step) {
      const px = snapX(x);
      ctx.moveTo(px, y0);
      ctx.lineTo(px, y1);
    }
    for (let y = Math.floor(y0 / step) * step; y <= y1; y += step) {
      const py = snapY(y);
      ctx.moveTo(x0, py);
      ctx.lineTo(x1, py);
    }
    ctx.stroke();
    ctx.restore();
  }

  _segOf(l) {
    const base = [this._bp(l.a), this._bp(l.b)];
    const t = this.extAnim;
    if (t <= 0.001) return base;
    const ext = this.extendSeg(l);
    const e = easeOutCubic(clamp(t, 0, 1));
    return [
      { x: base[0].x + (ext[0].x - base[0].x) * e, y: base[0].y + (ext[0].y - base[0].y) * e },
      { x: base[1].x + (ext[1].x - base[1].x) * e, y: base[1].y + (ext[1].y - base[1].y) * e }
    ];
  }

  _line(l) {
    const ctx = this.ctx;
    const s = this.view.scale;
    const base = [this._bp(l.a), this._bp(l.b)];
    const t = clamp(this.extAnim, 0, 1);

    ctx.save();
    ctx.strokeStyle = l.color;
    ctx.lineWidth = 3.6 / s;   // 屏幕上恒定粗细
    ctx.lineCap = "round";

    /* 学生真正画出来的那一段永远是实线 */
    ctx.beginPath();
    ctx.moveTo(base[0].x, base[0].y);
    ctx.lineTo(base[1].x, base[1].y);
    ctx.stroke();

    /* 延长出去的部分用虚线，和原线段一眼区分；动画期间虚线同步生长 */
    if (t > 0.001) {
      const ext = this.extendSeg(l);
      const e = easeOutCubic(t);
      const a = {
        x: base[0].x + (ext[0].x - base[0].x) * e,
        y: base[0].y + (ext[0].y - base[0].y) * e
      };
      const b = {
        x: base[1].x + (ext[1].x - base[1].x) * e,
        y: base[1].y + (ext[1].y - base[1].y) * e
      };
      ctx.setLineDash([10 / s, 8 / s]);
      ctx.lineCap = "butt";
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(base[0].x, base[0].y);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(base[1].x, base[1].y);
      ctx.lineTo(b.x, b.y);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** 直角符号：边长在屏幕上恒定，白色描边打底保证压在线上也看得清 */
  _rightAngles() {
    if (!this.marks.length) return;
    const ctx = this.ctx;
    const s = this.view.scale;
    const k = 23 / s;
    ctx.save();
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    for (const mk of this.marks) {
      const p = this._bp({ x: mk.x, y: mk.y });
      const u = { x: Math.cos(mk.ang), y: Math.sin(mk.ang) };
      const v = { x: -Math.sin(mk.ang), y: Math.cos(mk.ang) };
      const su = mk.su || 1;
      const sv = mk.sv || 1;
      const A = { x: p.x + u.x * k * su, y: p.y + u.y * k * su };
      const C = { x: p.x + v.x * k * sv, y: p.y + v.y * k * sv };
      const B = { x: A.x + v.x * k * sv, y: A.y + v.y * k * sv };

      ctx.beginPath();
      ctx.moveTo(A.x, A.y);
      ctx.lineTo(B.x, B.y);
      ctx.lineTo(C.x, C.y);
      ctx.strokeStyle = "rgba(255,255,255,.92)";
      ctx.lineWidth = 6 / s;
      ctx.stroke();

      ctx.strokeStyle = "#0f3d6b";
      ctx.lineWidth = 3 / s;
      ctx.stroke();

      /* 交点处一个小实心点，强调「这里就是垂足」 */
      ctx.beginPath();
      ctx.arc(p.x, p.y, 2.6 / s, 0, Math.PI * 2);
      ctx.fillStyle = "#0f3d6b";
      ctx.fill();
    }
    ctx.restore();
  }

  /* 端点提示圈：只在指针靠近某个端点时出现，平时不显示 */
  _endpointHints() {
    if (!this.hoverEnd) return;
    const l = this.lines[this.hoverEnd.i];
    if (!l) return;
    const p = this._sp(this.hoverEnd.end === "a" ? l.a : l.b);
    const ctx = this.ctx;
    ctx.save();
    ctx.beginPath();
    ctx.arc(p.x, p.y, 6, 0, Math.PI * 2);
    ctx.fillStyle = "rgba(255,255,255,.9)";
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = l.color;
    ctx.stroke();
    ctx.restore();
  }

  _ruler() {
    if (!this.ruler) return;
    const ctx = this.ctx;
    const g = this.rulerGeometry();
    const s = g.s;
    const lw = 1 / this.view.scale;
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(g.A.x, g.A.y);
    ctx.lineTo(g.B.x, g.B.y);
    ctx.lineTo(g.C.x, g.C.y);
    ctx.closePath();
    ctx.fillStyle = "rgba(226,244,252,.7)";
    ctx.fill();
    ctx.strokeStyle = "#5aa9dd";
    ctx.lineWidth = 2.2 * lw;
    ctx.lineJoin = "round";
    ctx.stroke();

    ctx.strokeStyle = "rgba(90,169,221,.72)";
    ctx.lineWidth = 1.2 * lw;
    const ticks = 8;
    /* 刻度长度按边长取比例，尺子缩小后刻度不会显得又长又挤 */
    const tickLong = s * 0.062;
    const tickShort = s * 0.036;
    for (let i = 1; i < ticks; i++) {
      const t = (i / ticks) * s;
      const len = i % 2 === 0 ? tickLong : tickShort;
      const p1 = g.tp(t, 0);
      const p2 = g.tp(t, len);
      ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
      const q1 = g.tp(0, t);
      const q2 = g.tp(len, t);
      ctx.beginPath(); ctx.moveTo(q1.x, q1.y); ctx.lineTo(q2.x, q2.y); ctx.stroke();
    }

    ctx.beginPath();
    ctx.arc(g.A.x, g.A.y, s * 0.10, this.ruler.rot, this.ruler.rot + Math.PI / 2);
    ctx.strokeStyle = "rgba(90,169,221,.85)";
    ctx.stroke();

    const hr = Math.max(4, s * 0.058);
    ctx.beginPath();
    ctx.arc(g.handle.x, g.handle.y, hr, 0, Math.PI * 2);
    ctx.fillStyle = "#fff";
    ctx.fill();
    ctx.strokeStyle = "#2e7bf6";
    ctx.lineWidth = 2 * lw;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(g.handle.x, g.handle.y, Math.max(2, hr * 0.36), 0, Math.PI * 2);
    ctx.fillStyle = "#2e7bf6";
    ctx.fill();
    ctx.restore();
  }

  _hint() {
    const hint = this.boardEl.querySelector(".hint");
    if (!hint) return;
    const show = this.isEmpty;
    hint.style.opacity = show ? "1" : "0";
  }

  setHint(html) {
    this.baseHint = html;
    this.setHintForMode();
  }

  /* ---------------- 命中 ---------------- */
  /** 指针 → 归一化坐标（含视图逆变换） */
  _pos(e) {
    const r = this.cv.getBoundingClientRect();
    const sx = ((e.clientX - r.left) / r.width) * this.W;
    const sy = ((e.clientY - r.top) / r.height) * this.H;
    return this._toWorld(sx, sy);
  }

  /** 指针 → 画板像素（不含缩放） */
  _bpos(e) {
    const r = this.cv.getBoundingClientRect();
    return {
      x: ((e.clientX - r.left) / r.width) * this.W,
      y: ((e.clientY - r.top) / r.height) * this.H
    };
  }

  _distToSeg(p, a, b) {
    const A = this._sp(a);
    const B = this._sp(b);
    const P = this._sp(p);
    const vx = B.x - A.x;
    const vy = B.y - A.y;
    const len2 = vx * vx + vy * vy;
    let t = len2 ? ((P.x - A.x) * vx + (P.y - A.y) * vy) / len2 : 0;
    t = clamp(t, 0, 1);
    const dx = P.x - (A.x + t * vx);
    const dy = P.y - (A.y + t * vy);
    return Math.hypot(dx, dy);
  }

  _hitLine(p) {
    for (let i = this.lines.length - 1; i >= 0; i--) {
      const l = this.lines[i];
      let d;
      if (this.extAnim > 0.02) {
        /* 延长后看到的是「一直伸到视野外」的那一段，点这一段也应抓得住 */
        const seg = this._segOf(l);
        d = this._distToSeg(
          p,
          { x: seg[0].x / this.W, y: seg[0].y / this.H },
          { x: seg[1].x / this.W, y: seg[1].y / this.H }
        );
      } else {
        d = this._distToSeg(p, l.a, l.b);
      }
      if (d < 11) return i;
    }
    return -1;
  }

  _hitEnd(p) {
    for (let i = this.lines.length - 1; i >= 0; i--) {
      const a = this._sp(this.lines[i].a);
      const b = this._sp(this.lines[i].b);
      const P = this._sp(p);
      if (Math.hypot(P.x - a.x, P.y - a.y) < 15) return { i, end: "a" };
      if (Math.hypot(P.x - b.x, P.y - b.y) < 15) return { i, end: "b" };
    }
    return null;
  }

  _hitRuler(p) {
    if (!this.ruler) return false;
    const g = this.rulerGeometry();
    const dx = p.x * this.W - g.ox;
    const dy = p.y * this.H - g.oy;
    const cos = Math.cos(-this.ruler.rot);
    const sin = Math.sin(-this.ruler.rot);
    const u = dx * cos - dy * sin;
    const v = dx * sin + dy * cos;
    const tol = 4 / this.view.scale;
    return u >= -tol && v >= -tol && u + v <= g.s + tol;
  }

  _nearHandle(p) {
    if (!this.ruler) return false;
    const g = this.rulerGeometry();
    const tol = 17 / this.view.scale;
    return Math.hypot(p.x * this.W - g.handle.x, p.y * this.H - g.handle.y) < tol;
  }

  /* ---------------- 指针 ---------------- */
  _bindPointer() {
    const cv = this.cv;

    cv.addEventListener("contextmenu", (e) => e.preventDefault());

    cv.addEventListener("pointerdown", (e) => {
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      const p = this._pos(e);
      const b = this._bpos(e);
      try { cv.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }

      if (this.mode === "groups") {
        this.groups.pointerDown(e, p, b);
        return;
      }

      /* 拖动模式：按住任意位置拖动画板，把视野外的直线交点拖进来看。
         用屏幕像素坐标记录，避免用世界坐标时 view 变化带来的反馈 */
      if (this.panMode) {
        this.drag = { type: "pan", last: b };
        this.cv.style.cursor = "grabbing";
        return;
      }

      /* 上色模式：按住拖动连续上色，不做任何线条交互。
         整次拖拽只压一次撤销栈，划过的格子在一次 pointerdown→up 里全部上色。 */
      if (this.colorMode) {
        this.pushUndo();
        const cell = this._cellOf(b);
        this.paintStroke(cell, cell);
        this.drag = { type: "paint", last: cell };
        this.render();
        this.onChange();
        return;
      }

      /* 交点附近优先当成「要点直角」：三角尺的旋转手柄常常正好压在交点上，
         若让手柄先命中，教师的点击就变成转尺子，标不上直角。
         先按标记处理，只有真的拖动了（超过阈值）才转成本来该做的事。 */
      if (this.lines.length >= 2) {
        const it = this._intersection();
        if (it) {
          const sp = this._sp({ x: it.x / this.W, y: it.y / this.H });
          if (Math.hypot(sp.x - b.x, sp.y - b.y) <= MARK_HIT) {
            let promote = null;
            if (this._nearHandle(p)) {
              promote = { type: "rot" };
            } else if (this._hitRuler(p)) {
              promote = { type: "ruler", ox: p.x - this.ruler.x, oy: p.y - this.ruler.y };
              this._snapNotified = false;
            }
            /* 直线画完即固定：交点附近不再提升到「拖端点 / 拖整条线」 */
            this.drag = { type: "markTap", p, b, promote };
            return;
          }
        }
      }

      if (this._nearHandle(p)) { this.drag = { type: "rot" }; return; }
      if (this._hitRuler(p)) {
        this.drag = { type: "ruler", ox: p.x - this.ruler.x, oy: p.y - this.ruler.y };
        this._snapNotified = false;
        return;
      }

      /* 直线画完即固定，不再支持拖动端点或整条线（需求4） */

      if (this.lines.length < MAX_LINES) {
        this.pushUndo();
        this.drag = { type: "new" };
        /* 缩小时指针可能落在纸外的桌面上：起笔点一律夹回纸面内 */
        const sp0 = { x: clamp(p.x, 0, 1), y: clamp(p.y, 0, 1) };
        this.lines.push({
          a: sp0,
          b: { ...sp0 },
          color: LINE_COLORS[this.lines.length % 2],
          id: ++this.lineSeq
        });
        this.current = null;
        this.marks = [];
        this.onChange();
        this.render();
      } else {
        this.onNotify("最多只能画 2 条直线", "warn");
      }
    });

    cv.addEventListener("pointermove", (e) => {
      if (this.pointers.has(e.pointerId)) {
        this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      const p = this._pos(e);

      if (this.mode === "groups") {
        this.groups.pointerMove(e, p, this._bpos(e));
        return;
      }

      if (!this.drag) {
        /* 直线已固定，不再对端点/线条显示可拖动光标 */
        if (this.panMode) cv.style.cursor = "grab";
        else if (this.colorMode) cv.style.cursor = "pointer";
        else cv.style.cursor = "crosshair";
        return;
      }

      if (this.drag.type === "pan") {
        const b = this._bpos(e);
        /* 屏幕像素位移 → 归一化世界位移（scale 恒为 1），方向与拖拽相反 */
        this.view.cx -= (b.x - this.drag.last.x) / this.W / this.view.scale;
        this.view.cy -= (b.y - this.drag.last.y) / this.H / this.view.scale;
        this._clampView();
        this.drag.last = b;
        this.render();
        return;
      }

      if (this.drag.type === "paint") {
        const cell = this._cellOf(this._bpos(e));
        if (this.paintStroke(this.drag.last, cell)) {
          this.render();
          this.onChange();
        }
        this.drag.last = cell;
        return;
      }

      if (this.drag.type === "markTap") {
        const b = this._bpos(e);
        if (Math.hypot(b.x - this.drag.b.x, b.y - this.drag.b.y) > 8) {
          const pr = this.drag.promote;
          if (!pr) { this.drag = null; return; }
          if (pr.needUndo) this.pushUndo();
          const next = { ...pr };
          delete next.needUndo;
          if (next.type === "line") next.last = p;
          this.drag = next;
        }
        return;
      }

      if (this.drag.type === "new") {
        const l = this.lines[this.lines.length - 1];
        if (l) {
          l.b = { x: clamp(p.x, 0, 1), y: clamp(p.y, 0, 1) };
          this.render();
        }
        return;
      }
      if (this.drag.type === "ruler") {
        this.ruler.x = clamp(p.x - this.drag.ox, 0.02, 0.98);
        this.ruler.y = clamp(p.y - this.drag.oy, 0.02, 0.98);
        const snap = this._snapRulerToCross();
        if (snap) {
          this.ruler.x = snap.x;
          this.ruler.y = snap.y;
          this.ruler.rot = snap.rot;
          if (!this._snapNotified) {
            this._snapNotified = true;
            this.onNotify("三角尺直角顶点已对齐交点，一条直角边与直线重合", "ok");
          }
        } else {
          this._snapNotified = false;
        }
        this.render();
        return;
      }
      if (this.drag.type === "rot") {
        const ox = this.ruler.x * this.W;
        const oy = this.ruler.y * this.H;
        this.ruler.rot = Math.atan2(p.y * this.H - oy, p.x * this.W - ox) + Math.PI * 0.75;
        this.render();
      }
    });

    const finish = (e) => {
      this.pointers.delete(e.pointerId);
      if (this.mode === "groups") {
        this.groups.pointerUp(e);
        return;
      }

      if (this.drag && this.drag.type === "markTap") {
        const p = this._pos(e);
        this.drag = null;
        this.tapIntersectionNear(p);
        this.render();
        return;
      }

      if (this.drag && this.drag.type === "new") {
        const l = this.lines[this.lines.length - 1];
        if (l && Math.hypot((l.b.x - l.a.x) * this.W, (l.b.y - l.a.y) * this.H) < 12) {
          this.lines.pop();
          this.onNotify("直线太短了，拖动一下试试", "warn");
        } else if (l) {
          /* 画歪一点点就自动拉平：老师不必为了「画直」反复微调 */
          const snap = this._snapNewLine(l);
          if (snap === "h") this.onNotify("接近水平，已自动调整为正水平线", "ok");
          else if (snap === "v") this.onNotify("接近竖直，已自动调整为正竖直线", "ok");
        }
      }
      if (this.drag) this.onChange();
      this.drag = null;
      if (this.panMode) this.cv.style.cursor = "grab";
      this.render();
    };

    cv.addEventListener("pointerup", finish);
    cv.addEventListener("pointercancel", (e) => {
      this.pointers.delete(e.pointerId);
      this.pinch = null;
      this.drag = null;
      if (this.mode === "groups") this.groups.pointerCancel();
      this.render();
    });
    cv.addEventListener("pointerleave", () => {
      if (this.hoverEnd) { this.hoverEnd = null; this._renderWithHints(); }
    });
  }

  _renderWithHints() {
    this.render();
    this._endpointHints();
  }
}
