import { Board, MAX_LINES } from "./board.js";
import { Classify, randomLines } from "./tools.js";
import { createCard } from "./works.js";
import { Net, getClientId } from "./net.js";
import { qrMatrix, drawQR } from "./qr.js";
import { $, toast, once } from "./ui.js";
import { circledSeq } from "./groups.js";
import { initRotate } from "./rotate.js";

const clientId = getClientId();
const net = new Net("teacher", clientId);

let works = [];
let selectedId = null;
let passwordEnabled = true;   // 由 /api/session 回填；未启用时不显示密码门与退出按钮

/* ---------------- 画板 ---------------- */
const board = new Board($("#cv"), {
  onNotify: toast,
  onChange: syncUI,
  /* 卡片拖回收集框时，把收集框高亮，提示松手即移除 */
  onTrayHover: (on) => {
    const list = $("#list");
    if (list) list.classList.toggle("tray-hot", !!on);
  }
});
board.setHint("点击「随机生成」，或直接在画板上拖拽<br>最多画出 2 条直线");

/* ---------------- 转一转：观察角的变化 ---------------- */
initRotate({ toast });

/* ---------------- 分类整理 ---------------- */
const classify = new Classify($("#classify"), {
  getWorks: () => works,
  onChange: syncUI
});
classify.onNotice = toast;

/* ---------------- UI 同步 ---------------- */
function syncUI() {
  const groups = board.mode === "groups";
  const expanded = board.mode === "lines" && board.hasSnapshot;

  $("#btnExtend").classList.toggle("on", board.extended);
  $("#btnRuler").classList.toggle("on", !!board.ruler);
  $("#btnUndo").disabled = board.undoStack.length === 0;
  $("#btnSave").disabled = board.isEmpty || classify.active || groups;
  $("#btnExtend").disabled = groups || classify.active;
  $("#btnRuler").disabled = groups || classify.active;
  $("#btnRandom").disabled = groups || classify.active;
  $("#btnClassify").disabled = groups;          // 画板分堆与旧「分类整理」互斥
  $("#btnSync").disabled = classify.active;      // 分堆结果正是靠它同步
  $("#btnQr").disabled = classify.active;

  const badge = $("#workBadge");
  if (board.current && !classify.active) {
    badge.style.display = "flex";
    $("#workName").textContent = board.current.name;
    $("#workFrom").textContent = board.current.from === "teacher" ? "（教师保存）"
      : board.current.from === "group" ? "（分堆展开）" : "（学生提交）";
  } else {
    badge.style.display = "none";
  }

  $("#btnClassify").classList.toggle("on", classify.active);
  $("#btnBack").style.display = classify.active ? "" : "none";
  $("#board").style.display = classify.active ? "none" : "";
  $("#btnBackGroups").classList.toggle("on", expanded);
  $("#btnFullscreen").classList.toggle("on", document.body.classList.contains("fs-on"));
  /* 左侧模式按钮：一键切换，按钮文字显示当前模式 */
  const modeBtn = $("#btnMode");
  if (modeBtn) {
    const dragging = board.mode === "groups";
    modeBtn.innerHTML = dragging
      ? '<span class="ico">📦</span>作品分类'
      : '<span class="ico">✏️</span>画直线';
    modeBtn.title = dragging
      ? "当前：作品分类（点一下回到画直线，分类结果会保留）"
      : "当前：画直线（点一下切到作品分类模式，直线现场会保留）";
  }
  /* 画板右上角工具：画笔/拖动切换 + 上色模式（分类模式下禁用） */
  const panBtn = $("#btnPan");
  if (panBtn) {
    panBtn.disabled = groups || classify.active;
    panBtn.classList.toggle("on", board.panMode);
    panBtn.innerHTML = board.panMode
      ? '<span class="ico">✋</span><span class="t">拖动</span>'
      : '<span class="ico">✏️</span><span class="t">画笔</span>';
  }
  const colorBtn = $("#btnColor");
  if (colorBtn) {
    colorBtn.disabled = groups || classify.active;
    colorBtn.classList.toggle("on", board.colorMode);
  }
}

/* ---------------- 全屏 ---------------- */
function setFullscreen(on) {
  document.body.classList.toggle("fs-on", on);
  board.setFullscreen(on);
  const btn = $("#btnFullscreen");
  btn.classList.toggle("on", on);
  btn.innerHTML = on ? '<span class="ico">⤡</span>退出全屏' : '<span class="ico">⤢</span>全屏';
  syncUI();
}

$("#btnFullscreen").addEventListener("click", () =>
  setFullscreen(!document.body.classList.contains("fs-on")));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && document.body.classList.contains("fs-on")) setFullscreen(false);
});

/* 展开作品后，右上角返回分堆现场 */
$("#btnBackGroups").addEventListener("click", () => {
  if (board.backToGroups()) toast("已回到分类结果，分堆位置保持不变", "ok");
});

/* ---------------- 收集框作品拖入画板 ---------------- */
const boardEl = $("#board");
boardEl.addEventListener("dragover", (e) => {
  e.preventDefault();
  e.dataTransfer.dropEffect = "copy";
  boardEl.classList.add("drop-hot");
});
boardEl.addEventListener("dragleave", (e) => {
  if (!boardEl.contains(e.relatedTarget)) boardEl.classList.remove("drop-hot");
});
boardEl.addEventListener("drop", (e) => {
  e.preventDefault();
  boardEl.classList.remove("drop-hot");
  const id = e.dataTransfer.getData("text/work-id");
  const w = works.find((x) => x.id === id);
  if (!w) return;
  if (classify.active) classify.exit();
  const r = $("#cv").getBoundingClientRect();
  const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
  const y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
  const autoSwitched = board.mode !== "groups";
  const piece = board.addPiece(w, x, y);   // addPiece 内部会在必要时自动切到 groups 模式
  const label = piece ? "，标为 " + circledSeq(piece.seq) : "";
  toast(autoSwitched
    ? "已切到作品分类模式并放入作品" + label + "，可拖动分堆"
    : "已放入画板" + label + "，可拖动分堆；双击展开作品", "ok");
});

/* ---------------- 收集框 ---------------- */
function renderTray() {
  const list = $("#list");
  list.innerHTML = "";
  const students = works.filter((w) => w.from !== "teacher");
  const teachers = works.filter((w) => w.from === "teacher");
  $("#cntStudent").textContent = students.length;
  $("#cntTeacher").textContent = teachers.length;

  if (!works.length) {
    list.innerHTML = '<div class="empty">还没有作品。学生在自己设备上点「交给老师」后，作品会出现在这里。</div>';
    return;
  }

  works.forEach((w, i) => {
    const card = createCard(w, i, { deletable: true });
    if (w.id === selectedId) card.classList.add("sel");
    card.addEventListener("click", () => {
      if (classify.active) {
        toast("分类模式下请直接把作品拖进框里", "warn");
        return;
      }
      /* 分堆模式下点卡片等同于拖入：不要打断已有的分类现场 */
      if (board.mode === "groups") {
        const piece = board.addPiece(w, 0.5, 0.5);
        toast("已加入分堆画板，标为 " + (piece ? circledSeq(piece.seq) : "?"), "ok");
        return;
      }
      loadWork(w);
    });
    const del = card.querySelector(".del");
    if (del) {
      del.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        await net.del("/api/works/" + encodeURIComponent(w.id));
      });
    }
    list.appendChild(card);
  });
}

function loadWork(w) {
  board.load({
    lines: w.lines,
    extended: w.extended,
    ruler: w.ruler,
    marks: w.marks,
    colorCells: w.colorCells
  }, {
    id: w.id,
    name: w.authorName || (w.from === "teacher" ? "教师作品" : "学生作品"),
    from: w.from
  });
  selectedId = w.id;
  renderTray();
  toast("已载入 " + (board.current.name));
}

function upsertWork(w) {
  const i = works.findIndex((x) => x.id === w.id);
  if (i >= 0) works[i] = w;
  else works.push(w);
  works.sort((a, b) => a.ts - b.ts);
  renderTray();
}

/* ---------------- 按钮 ---------------- */
$("#btnRandom").addEventListener("click", () => {
  if (classify.active || board.mode === "groups") return;
  board.pushUndo();
  const gen = randomLines();
  board.setLines(gen.lines);
  selectedId = null;
  syncUI();
  renderTray();
  toast(
    gen.kind === "perpendicular" ? "已生成两条互相垂直的直线"
      : gen.kind === "parallel" ? "已生成两条平行直线"
        : "已随机生成两条相交直线"
  );
});

$("#btnExtend").addEventListener("click", () => board.toggleExtend());
$("#btnRuler").addEventListener("click", () => board.toggleRuler());
$("#btnUndo").addEventListener("click", () => {
  if (!board.undo()) toast("没有可撤销的操作");
  else toast("已撤销");
});

$("#btnClear").addEventListener("click", () => {
  const wasGroups = board.mode === "groups";
  board.clear();
  selectedId = null;
  renderTray();
  toast(wasGroups ? "分堆已清空" : "画板已清空");
});

$("#btnSave").addEventListener("click", once(700, async () => {
  if (board.mode === "groups") return toast("分堆结果请用「作品同步」推给学生", "warn");
  if (board.isEmpty) return toast("画板还是空的，先画两条直线吧", "warn");
  const s = board.getState();
  try {
    await net.post("/api/works", {
      from: "teacher",
      authorName: "教师",
      lines: s.lines,
      extended: s.extended,
      ruler: s.ruler,
      marks: s.marks,
      colorCells: s.colorCells
    });
    /* 保存即交出这份板书，画板清空，方便接着画下一件 */
    board.clear();
    selectedId = null;
    renderTray();
    toast("已保存到作品收集框，画板已清空 ✓", "ok");
  } catch (e) {
    toast("保存失败，检查网络", "warn");
  }
}));

$("#btnSync").addEventListener("click", once(700, async () => {
  if (classify.active) return toast("先退出分类整理再同步", "warn");
  if (board.isEmpty) return toast("画板还是空的，先载入一件作品或拖入几件作品", "warn");
  const s = board.getState();
  const payload = s.mode === "groups"
    ? {
        mode: "groups",
        pieces: s.pieces,
        strokes: s.strokes,
        lines: [],
        authorName: "分类结果"
      }
    : {
        lines: s.lines,
        extended: s.extended,
        ruler: s.ruler,
        marks: s.marks,
        colorCells: s.colorCells,
        authorName: board.current ? board.current.name : "教师作品"
      };
  try {
    const r = await net.post("/api/sync", payload);
    toast((s.mode === "groups" ? "分类结果" : "作品") + "已同步到 " +
      (r.broadcast || 0) + " 个学生端 ✓", "ok");
  } catch (e) {
    toast("同步失败，检查网络", "warn");
  }
}));

$("#btnClearTray").addEventListener("click", async () => {
  if (!works.length) return;
  await net.del("/api/works");
  toast("收集框已清空");
});

/* ---------------- 模式切换 / 分类整理 ---------------- */
const pop = $("#popClassify");

$("#btnClassify").addEventListener("click", (e) => {
  e.stopPropagation();
  if (classify.active) {
    classify.exit();
    return;
  }
  pop.classList.toggle("on");
});

/* 左侧模式按钮：一键切换。
   画直线 → 拖动作品：保留直线现场；拖动作品 → 画直线：清掉分堆并恢复直线现场。 */
$("#btnMode").addEventListener("click", (e) => {
  e.stopPropagation();
  pop.classList.remove("on");
  const to = board.toggleMode();
  toast(to === "groups"
    ? "已切到作品分类模式，可拖入作品分堆（直线现场已保留）"
    : "已回到画直线模式，上次的分类结果仍保留", "ok");
});

/* 画笔 ⇄ 拖动：拖动模式可把视野外的直线交点拖进来看 */
$("#btnPan").addEventListener("click", () => {
  if (board.mode === "groups" || classify.active) return;
  const on = !board.panMode;
  board.setPanMode(on);
  toast(on ? "拖动模式：按住画板拖动，可查看视野外的交点" : "已回到画笔模式", "ok");
  syncUI();
});

/* 上色模式：按住并拖动，划过的背景格子连续上蓝色 */
$("#btnColor").addEventListener("click", () => {
  if (board.mode === "groups" || classify.active) return;
  const on = !board.colorMode;
  board.setColorMode(on);
  toast(on ? "上色模式：按住画板拖动，划过的格子都会上蓝色" : "已退出上色模式", "ok");
  syncUI();
});

document.addEventListener("click", (e) => {
  if (!pop.contains(e.target) && !e.target.closest("#btnClassify")) pop.classList.remove("on");
});

pop.addEventListener("click", (e) => {
  const item = e.target.closest(".pi");
  if (!item) return;
  pop.classList.remove("on");
  classify.enter(Number(item.dataset.n));
  toast("已拆分成 " + item.dataset.n + " 个框，把下面的作品拖进来");
});

$("#btnBack").addEventListener("click", () => classify.exit());

/* ---------------- 学生端二维码 ---------------- */
let infoCache = null;
let lastUrl = "";

async function refreshQr(force) {
  if (!infoCache || force) infoCache = await net.get("/api/info");
  const urls = infoCache.studentUrls || [];
  /* 固定 /student 链接，学生可提前打开等待老师上线 */
  const url = urls[0] || location.origin + infoCache.studentPath;
  lastUrl = url;
  $("#qrUrl").textContent = url;
  $("#qrAlt").textContent = urls.length > 1
    ? "其他网卡地址：" + urls.slice(1).join("   ")
    : "也可以直接复制上面的链接发给学生。";
  try {
    drawQR($("#qrCanvas"), qrMatrix(url), 264);
  } catch (e) {
    $("#qrUrl").textContent = "地址过长，无法生成二维码：" + url;
  }
}

async function openQrModal() {
  $("#qrModal").classList.add("on");
  $("#qrUrl").textContent = "正在获取地址…";
  $("#qrAlt").textContent = "";
  try {
    await refreshQr(false);
  } catch (e) {
    $("#qrUrl").textContent = "获取地址失败，请刷新页面重试";
    $("#qrAlt").textContent = e && e.message ? e.message : "";
  }
}

function closeQrModal() {
  $("#qrModal").classList.remove("on");
}

$("#btnQr").addEventListener("click", openQrModal);
$("#btnQrClose").addEventListener("click", closeQrModal);
$("#qrModal").addEventListener("click", (e) => {
  if (e.target === $("#qrModal")) closeQrModal();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") closeQrModal();
});

$("#btnCopyUrl").addEventListener("click", async () => {
  if (!lastUrl) return toast("地址还没取到", "warn");
  try {
    await navigator.clipboard.writeText(lastUrl);
    toast("学生端链接已复制", "ok");
  } catch (e) {
    /* 非 https 下剪贴板可能不可用，退化成手动选择 */
    const el = $("#qrUrl");
    const r = document.createRange();
    r.selectNodeContents(el);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    toast("已选中地址，按 Ctrl/⌘+C 复制", "warn");
  }
});

/* ---------------- 实时通道 ---------------- */
net.on("hello", (d) => {
  works = (d.works || []).slice().sort((a, b) => a.ts - b.ts);
  renderTray();
});
net.on("presence", (d) => { $("#onlineStudents").textContent = d.students || 0; });
net.on("work:new", (d) => { if (d.work) upsertWork(d.work); });
net.on("work:remove", (d) => {
  works = works.filter((w) => w.id !== d.id);
  if (selectedId === d.id) selectedId = null;
  renderTray();
});
net.on("works:reset", () => {
  works = [];
  selectedId = null;
  renderTray();
});
net.on("link", (d) => {
  const chip = $("#linkChip");
  chip.textContent = d.online ? "已连接" : "重连中…";
  chip.style.color = d.online ? "#2f8f86" : "#b47a25";
});

net.on("teacher:evicted", () => {
  $("#evicted").classList.add("on");
});

$("#btnReclaim").addEventListener("click", async () => {
  try {
    await net.post("/api/claim", { role: "teacher", clientId });
    $("#evicted").classList.remove("on");
    toast("已收回教师端 ✓", "ok");
  } catch (e) {
    toast("收回失败，请刷新页面", "warn");
  }
});

/* ---------------- 轮询兜底（SSE 被代理缓冲时也能收作品/看在线人数） ---------------- */
let pollTimer = null;
let lastWorksSig = "";

function applyState(s) {
  if (!s || !Array.isArray(s.works)) return;
  if (s.online) $("#onlineStudents").textContent = s.online.students || 0;
  const sig = s.works.map((w) => w.id).join(",");
  if (sig === lastWorksSig) return;          // 没变化就不重绘，免得刷掉选中态
  lastWorksSig = sig;
  works = s.works.slice().sort((a, b) => a.ts - b.ts);
  renderTray();
}

function startPolling() {
  if (pollTimer) return;
  const tick = async () => {
    try { applyState(await net.get("/api/state")); } catch (e) { /* 网络抖动，下轮再试 */ }
  };
  tick();
  pollTimer = setInterval(tick, 2000);
}

/* ---------------- 启动（先过密码门） ---------------- */
const gate = $("#gate");
let started = false;

function showGate(msg) {
  gate.classList.add("on");
  $("#gateErr").textContent = msg || "";
  setTimeout(() => { try { $("#pwInput").focus(); } catch (e) { /* ignore */ } }, 80);
}

function startApp() {
  if (started) return;
  started = true;
  net.post("/api/claim", { role: "teacher", clientId }).catch(() => {
    toast("无法连接服务，请确认服务已启动", "warn");
  });
  net.connect();
  startPolling();
  syncUI();
  renderTray();
}

$("#gateForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const pw = $("#pwInput").value;
  if (!pw.trim()) {
    $("#gateErr").textContent = "请输入教师密码";
    return;
  }
  const btn = $("#gateBtn");
  btn.disabled = true;
  btn.textContent = "验证中…";
  try {
    const r = await net.post("/api/login", { password: pw });
    if (r && r.token) net.setToken(r.token);
    $("#pwInput").value = "";
    $("#gateErr").textContent = "";
    gate.classList.remove("on");
    startApp();
    toast("教师端已打开，学生可以扫码进入了", "ok");
  } catch (err) {
    $("#gateErr").textContent = (err && err.message) || "密码不正确";
    const panel = gate.querySelector(".gpanel");
    panel.classList.remove("shake");
    void panel.offsetWidth;
    panel.classList.add("shake");
    $("#pwInput").select();
  } finally {
    btn.disabled = false;
    btn.textContent = "进入教师端";
  }
});

/* 会话过期 / 被别处接管时退回密码门。
   先复查一次 session，避免偶发 403 把刚登录成功的页面误弹回去。 */
net.on("auth", async (d) => {
  let s = null;
  try { s = await net.get("/api/session"); } catch (e) { /* ignore */ }
  if (s && s.teacher) return;
  /* 未启用密码保护：凭据失效时静默续期，不弹密码门 */
  if (s && s.passwordEnabled === false) {
    try {
      const r = await net.post("/api/login", { password: "" });
      if (r && r.token) { net.setToken(r.token); return; }
    } catch (e) { /* 落到下面走密码门 */ }
  }
  if (started) {
    started = false;
    try { if (net.es) net.es.close(); } catch (e) { /* ignore */ }
  }
  net.setToken("");
  showGate("登录状态没能保存：" + ((d && d.error) || "会话已失效") +
    "。请重新输入密码；若反复出现，请清除本站 Cookie 或用无痕窗口打开。");
});

const btnLogout = $("#btnLogout");
if (btnLogout) btnLogout.addEventListener("click", async () => {
  try { await net.post("/api/logout"); } catch (e) { /* ignore */ }
  net.setToken("");
  try { if (net.es) net.es.close(); } catch (e) { /* ignore */ }
  location.reload();
});

(async function boot() {
  let s = null;
  try {
    s = await net.get("/api/session");
  } catch (e) {
    s = null;
  }
  passwordEnabled = !s || s.passwordEnabled !== false;
  if (!passwordEnabled) {
    /* 未启用密码保护：静默换取一个教师会话令牌（无需密码），直接进入，不显示登录页。
       令牌只用于让后端的教师鉴权照常工作，学生端仍无法冒充教师。 */
    try {
      const r = await net.post("/api/login", { password: "" });
      if (r && r.token) net.setToken(r.token);
    } catch (e) { /* 即使失败也继续，后续请求会自动重试 */ }
    gate.classList.remove("on");
    const logout = $("#btnLogout");
    if (logout) logout.style.display = "none";
    const foot = document.querySelector("#app .foot > div:last-child");
    if (foot) foot.innerHTML = "<code>/teacher</code> 未启用密码保护 · 可随时通过服务端配置开启";
    startApp();
  } else if (s && s.teacher) {
    gate.classList.remove("on");
    startApp();
  } else {
    showGate("");
  }
  syncUI();
  renderTray();
})();
