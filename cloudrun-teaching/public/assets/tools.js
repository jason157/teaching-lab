/**
 * tools.js —— 随机生成 与 分类整理
 */

import { LINE_COLORS } from "./board.js";
import { makeThumb, escapeHtml } from "./works.js";

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const rnd = (a, b) => a + Math.random() * (b - a);

/* ---------------- 随机生成 ---------------- */
/**
 * 这是「平行与垂直」的教具，随机不能真随机：
 * 垂直 20% + 平行 20% = 40%，随机十次至少有四次能问到这两种特殊位置关系，
 * 剩下 60% 是一般相交（夹角 30°~62°），用来做对比、避免学生只认得两种情况。
 *
 * 几何在「等比坐标」里算：画板宽高比 2.5:1，直接拿归一化坐标算角度会失真
 * （x 方向 1 个单位 = 2.5 倍 y 方向 1 个单位），屏幕上的 90° 就画不准了。
 * 等比坐标 (u, v)：u = x，v = y / ASPECT，此时 1 个单位在横竖方向等长。
 */
const ASPECT = 2.5;
const SQ_H = 1 / ASPECT;                       // 等比坐标下的「画板高」= 0.4
const BOX = { x0: 0.035, x1: 0.965, y0: 0.030, y1: SQ_H - 0.030 };
const MAXHALF = 0.32;                          // 单侧最长（等比单位，≈画板宽的 32%）

const sq = (x, y) => ({ x, y });               // 便于阅读：记号而已
const toNorm = (q) => ({ x: clamp(q.x, 0, 1), y: clamp(q.y * ASPECT, 0, 1) });

/** 过 p、方向 d 的无限直线被 BOX 裁出的参数区间 [t0,t1] */
function spanInBox(p, d) {
  let t0 = -1e9;
  let t1 = 1e9;
  if (Math.abs(d.x) > 1e-9) {
    const a = (BOX.x0 - p.x) / d.x;
    const b = (BOX.x1 - p.x) / d.x;
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  } else if (p.x < BOX.x0 || p.x > BOX.x1) return null;
  if (Math.abs(d.y) > 1e-9) {
    const a = (BOX.y0 - p.y) / d.y;
    const b = (BOX.y1 - p.y) / d.y;
    t0 = Math.max(t0, Math.min(a, b));
    t1 = Math.min(t1, Math.max(a, b));
  } else if (p.y < BOX.y0 || p.y > BOX.y1) return null;
  return t1 > t0 ? [t0, t1] : null;
}

/** 过点 p 的线段：两侧各伸出至少 minSide（顶点必然跨过 p，所以一定看得见交点） */
function segThrough(p, d, minSide) {
  const sp = spanInBox(p, d);
  if (!sp) return null;
  const [t0, t1] = sp;
  if (-t0 < minSide || t1 < minSide) return null;
  let a = -Math.min(-t0, MAXHALF) * rnd(0.62, 0.96);
  let b = Math.min(t1, MAXHALF) * rnd(0.62, 0.96);
  if (-a < minSide) a = -minSide;
  if (b < minSide) b = minSide;
  if (b - a < 0.16) return null;
  return [
    { x: p.x + d.x * a, y: p.y + d.y * a },
    { x: p.x + d.x * b, y: p.y + d.y * b }
  ];
}

/** 不限定经过某点的线段：在 BOX 内随机截一段，长度自然、不贴边 */
function segFree(p, d) {
  const sp = spanInBox(p, d);
  if (!sp) return null;
  const [t0, t1] = sp;
  const full = t1 - t0;
  if (full < 0.22) return null;
  const len = full * rnd(0.72, 0.98);
  const st = t0 + rnd(0, full - len);
  return [
    { x: p.x + d.x * st, y: p.y + d.y * st },
    { x: p.x + d.x * (st + len), y: p.y + d.y * (st + len) }
  ];
}

/** 互相垂直：两条线夹角严格 90°，交点落在画板中部，方便点出来标直角 */
function perpendicular() {
  for (let i = 0; i < 60; i++) {
    const th = rnd(0, Math.PI);
    const d1 = { x: Math.cos(th), y: Math.sin(th) };
    const d2 = { x: -Math.sin(th), y: Math.cos(th) };   // 严格的 90°
    const c = sq(rnd(0.40, 0.60), rnd(0.44, 0.56) * SQ_H);
    /* 让交点略微偏离两条线的中点，看起来不像一个刻板的正十字；
       off 沿对方的法线方向偏移，交点在两条线段上的参数仍是 0，不会被推出线段 */
    const off = rnd(0, 0.035);
    const p1 = { x: c.x + d2.x * off, y: c.y + d2.y * off };
    const p2 = { x: c.x - d1.x * off, y: c.y - d1.y * off };
    const s1 = segThrough(p1, d1, 0.06);
    const s2 = segThrough(p2, d2, 0.06);
    if (!s1 || !s2) continue;
    return [s1, s2];
  }
  return null;
}

/** 互相平行：同一方向、间隔 0.09~0.18（等比单位），永不共点 */
function parallel() {
  for (let i = 0; i < 60; i++) {
    const th = rnd(0, Math.PI);
    const d = { x: Math.cos(th), y: Math.sin(th) };
    const n = { x: -d.y, y: d.x };                     // 法线方向
    const gap = rnd(0.09, 0.18) / 2;
    const c = sq(rnd(0.46, 0.54), rnd(0.46, 0.54) * SQ_H);
    const p1 = { x: c.x + n.x * gap, y: c.y + n.y * gap };
    const p2 = { x: c.x - n.x * gap, y: c.y - n.y * gap };
    const s1 = segFree(p1, d);
    const s2 = segFree(p2, d);
    if (!s1 || !s2) continue;
    return [s1, s2];
  }
  return null;
}

/** 一般相交：夹角 30°~62°，既不平行也不垂直 */
function crossing() {
  for (let i = 0; i < 60; i++) {
    const th1 = rnd(0, Math.PI);
    const delta = ((rnd(30, 62) * Math.PI) / 180) * (Math.random() < 0.5 ? -1 : 1);
    const th2 = th1 + delta;
    const d1 = { x: Math.cos(th1), y: Math.sin(th1) };
    const d2 = { x: Math.cos(th2), y: Math.sin(th2) };
    const c = sq(rnd(0.40, 0.60), rnd(0.44, 0.56) * SQ_H);
    /* 沿各自方向挪一点，交点位置不变，但线段看起来不是正中对开 */
    const s1 = segThrough({ x: c.x + d1.x * rnd(-0.05, 0.05), y: c.y + d1.y * rnd(-0.05, 0.05) }, d1, 0.05);
    const s2 = segThrough({ x: c.x + d2.x * rnd(-0.05, 0.05), y: c.y + d2.y * rnd(-0.05, 0.05) }, d2, 0.05);
    if (!s1 || !s2) continue;
    return [s1, s2];
  }
  return null;
}

/* 兜底的固定样例：几何一定成立，保证 40% 的比例不会被「生成失败」吃掉 */
const FALLBACK = {
  perpendicular: [
    [sq(0.14, 0.5 * SQ_H), sq(0.86, 0.5 * SQ_H)],
    [sq(0.5, 0.04), sq(0.5, SQ_H - 0.04)]
  ],
  parallel: [
    [sq(0.12, 0.30), sq(0.86, 0.30)],
    [sq(0.14, 0.30 + 0.13), sq(0.88, 0.30 + 0.13)]
  ],
  crossing: [
    [sq(0.16, 0.62), sq(0.82, 0.36)],
    [sq(0.44, 0.06), sq(0.58, SQ_H - 0.04)]
  ]
};

const pack = (pair) => [
  { a: toNorm(pair[0][0]), b: toNorm(pair[0][1]), color: LINE_COLORS[0] },
  { a: toNorm(pair[1][0]), b: toNorm(pair[1][1]), color: LINE_COLORS[1] }
];

/**
 * 随机生成两条直线，返回 { lines, kind }，kind ∈ "perpendicular" | "parallel" | "cross"。
 *
 * 概率不是独立掷骰子：纯 40% 独立概率下，「随机十次里出现不足四次」的概率高达 52%，
 * 课堂上老师连点十次很可能只碰到两三次特殊位置关系。所以用「抽签袋」——
 * 每袋 10 张（垂直 2、平行 2、一般相交 6），洗匀后一张张抽，抽空再洗。
 * 这样任意连着的十次一定正好 4 次是垂直/平行，长期比例也稳定在 40%。
 */
let bag = [];
function drawKind() {
  if (!bag.length) {
    bag = [
      "perpendicular", "perpendicular",
      "parallel", "parallel",
      "cross", "cross", "cross", "cross", "cross", "cross"
    ];
    for (let i = bag.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = bag[i];
      bag[i] = bag[j];
      bag[j] = t;
    }
  }
  return bag.pop();
}

export function randomLines() {
  const kind = drawKind();
  if (kind === "perpendicular") {
    return { lines: pack(perpendicular() || FALLBACK.perpendicular), kind };
  }
  if (kind === "parallel") {
    return { lines: pack(parallel() || FALLBACK.parallel), kind };
  }
  return { lines: pack(crossing() || FALLBACK.crossing), kind };
}

const COLS = { 2: 2, 3: 3, 4: 2, 5: 3 };

export class Classify {
  constructor(el, opts = {}) {
    this.el = el;
    this.onChange = opts.onChange || (() => {});
    this.getWorks = opts.getWorks || (() => []);
    this.active = false;
    this.n = 0;
    this.frames = [];
    this._bindOnce();
  }

  enter(n) {
    this.n = n;
    this.frames = [];
    for (let i = 1; i <= n; i++) {
      this.frames.push({ id: "f" + i + "_" + Math.random().toString(36).slice(2, 6), name: "第" + i + "类", ids: [] });
    }
    this.active = true;
    this.el.classList.add("on");
    const grid = this.el.querySelector(".frames");
    grid.style.setProperty("--cols", COLS[n] || 2);
    this.render();
    this.onChange();
  }

  exit() {
    this.active = false;
    this.el.classList.remove("on");
    this.onChange();
  }

  removeWork(id) {
    this.frames.forEach((f) => {
      f.ids = f.ids.filter((x) => x !== id);
    });
    if (this.active) this.render();
  }

  _bindOnce() {
    this.el.addEventListener("dragover", (ev) => {
      const frame = ev.target.closest(".frame");
      if (!frame) return;
      ev.preventDefault();
      this.el.querySelectorAll(".frame.hot").forEach((f) => f.classList.remove("hot"));
      frame.classList.add("hot");
    });
    this.el.addEventListener("dragleave", (ev) => {
      const frame = ev.target.closest(".frame");
      if (frame) frame.classList.remove("hot");
    });
    this.el.addEventListener("drop", (ev) => {
      const frameEl = ev.target.closest(".frame");
      if (!frameEl) return;
      ev.preventDefault();
      frameEl.classList.remove("hot");
      const id = ev.dataTransfer.getData("text/work-id");
      const frame = this.frames.find((f) => f.id === frameEl.dataset.fid);
      if (!frame || !id) return;
      if (frame.ids.includes(id)) {
        this.onNotice && this.onNotice("这类里已经有这件作品了", "warn");
        return;
      }
      frame.ids.push(id);
      this.render();
      this.onNotice && this.onNotice("已放入「" + frame.name + "」");
    });
  }

  render() {
    const grid = this.el.querySelector(".frames");
    const works = this.getWorks();
    grid.innerHTML = "";

    for (const f of this.frames) {
      const el = document.createElement("div");
      el.className = "frame";
      el.dataset.fid = f.id;
      el.innerHTML =
        '<div class="fh">' +
        '<div class="name" contenteditable="true" spellcheck="false">' + escapeHtml(f.name) + "</div>" +
        '<div class="cnt">' + f.ids.length + " 件</div>" +
        "</div>" +
        '<div class="fb">' + (f.ids.length ? "" : '<div class="empty">把下方作品拖到这里</div>') + "</div>";

      const body = el.querySelector(".fb");
      for (const id of f.ids) {
        const w = works.find((x) => x.id === id);
        if (!w) continue;
        const mini = document.createElement("div");
        mini.className = "card mini";
        mini.draggable = true;
        mini.dataset.id = w.id;
        mini.innerHTML =
          '<img src="' + makeThumb(w) + '" alt="">' +
          '<div class="cap"><span>' + escapeHtml(w.authorName) + "</span></div>" +
          '<button class="del" title="移出">×</button>';
        mini.addEventListener("dragstart", (ev) => ev.dataTransfer.setData("text/work-id", w.id));
        mini.querySelector(".del").addEventListener("click", (ev) => {
          ev.stopPropagation();
          f.ids = f.ids.filter((x) => x !== w.id);
          this.render();
        });
        body.appendChild(mini);
      }

      const nameEl = el.querySelector(".name");
      nameEl.addEventListener("blur", () => {
        f.name = nameEl.textContent.trim() || "未命名";
        nameEl.textContent = f.name;
      });
      nameEl.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") { ev.preventDefault(); nameEl.blur(); }
      });

      grid.appendChild(el);
    }
  }
}
