import { Board } from "./board.js";
import { Net, getClientId, getDeviceId } from "./net.js";
import { $, toast, once } from "./ui.js";
import { createCard } from "./works.js";
import { randomLines } from "./tools.js";
import { initRotate } from "./rotate.js";

const clientId = getClientId();
const deviceId = getDeviceId();   // 长期设备 ID，替代 IP 作为学生身份
const net = new Net("student", clientId, deviceId);

const board = new Board($("#cv"), {
  onNotify: toast,
  onChange: syncUI,
  maxHeightRatio: 0.72
});
board.setHint("在画板上按住拖拽，即可画出直线<br>最多 2 条");

/* ---------------- 状态 ---------------- */
let classStarted = false;   // 画板与实时通道是否已启动
let pollTimer = null;       // 等老师开课的轮询
let teacherOff = 0;         // 连续几次「老师不在」，用于避免刷新时的误闪

/* ---------------- 我的作品（最多 5 件） ---------------- */
const MAX_MY_WORKS = 5;
/* 学生端已取消课堂口令，本地作品改用固定 key；旧的按口令存的本地作品顺手迁移过来 */
const storeKey = "line-lab-my-works-v2";
let myWorks = [];
let lastMySig = "";
try {
  let raw = localStorage.getItem(storeKey);
  if (raw === null) {
    const legacy = "line-lab-my-works-" +
      (new URLSearchParams(location.search).get("t") || "default");
    raw = localStorage.getItem(legacy) || localStorage.getItem("line-lab-my-works-default");
  }
  myWorks = JSON.parse(raw || "[]").slice(-MAX_MY_WORKS);
} catch (e) {
  myWorks = [];
}

function saveMyWorks() {
  try { localStorage.setItem(storeKey, JSON.stringify(myWorks)); } catch (e) { /* 隐私模式忽略 */ }
}

function applyMyWorks(arr) {
  const next = (Array.isArray(arr) ? arr : []).slice(-MAX_MY_WORKS);
  const sig = next.map((w) => w.id).join(",");
  if (sig === lastMySig) return;
  lastMySig = sig;
  myWorks = next;
  saveMyWorks();
  renderMyWorks();
}

function renderMyWorks() {
  const list = $("#myList");
  list.innerHTML = "";
  $("#myWorkCount").textContent = myWorks.length + "/" + MAX_MY_WORKS;
  if (!myWorks.length) {
    list.innerHTML = '<div class="empty">还没有作品<br>画好后点「交给老师」</div>';
    syncUI();
    return;
  }
  myWorks.forEach((w, i) => {
    const card = createCard(w, i, { deletable: false });
    card.addEventListener("click", () => {
      board.addPiece(w, 0.5, 0.5);
      syncUI();
      toast("已把作品放进画板，可拖动分类", "ok");
    });
    list.appendChild(card);
  });
  syncUI();
}

/* 把「我的作品」卡片拖到画板指定位置 */
function bindMyWorkDrop() {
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
    const w = myWorks.find((x) => x.id === id);
    if (!w) return toast("这件作品不在「我的作品」里", "warn");
    const r = $("#cv").getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
    const y = Math.max(0, Math.min(1, (e.clientY - r.top) / r.height));
    board.addPiece(w, x, y);
    syncUI();
    toast("已放入画板，可拖动分堆", "ok");
  });
}

function syncUI() {
  const groups = board.mode === "groups";
  $("#btnExtend").classList.toggle("on", board.extended);
  $("#btnRuler").classList.toggle("on", !!board.ruler);
  $("#btnUndo").disabled = board.undoStack.length === 0;
  $("#btnExtend").disabled = groups;
  $("#btnRuler").disabled = groups;
  $("#btnSubmit").disabled = groups || board.isEmpty || myWorks.length >= MAX_MY_WORKS;
  $("#btnSubmit").title = groups ? "老师同步的分类结果不需要交回；点缩略图展开后可继续操作"
    : (myWorks.length >= MAX_MY_WORKS ? "每位同学最多提交 5 件作品" : "");
  const badge = $("#workBadge");
  badge.style.display = board.current ? "flex" : "none";
  if (board.current) $("#workName").textContent = board.current.name;
  $("#btnRandom").disabled = groups;
  $("#btnBackGroups").classList.toggle("on", board.mode === "lines" && board.hasSnapshot);
  $("#btnFullscreen").classList.toggle("on", document.body.classList.contains("fs-on"));
  const modeBtn = $("#btnMode");
  if (modeBtn) {
    modeBtn.innerHTML = groups
      ? '<span class="ico">📦</span>我的分类'
      : '<span class="ico">✏️</span>画直线';
  }
  /* 画板右上角工具：画笔/拖动切换 + 上色模式（分类模式下禁用） */
  const panBtn = $("#btnPan");
  if (panBtn) {
    panBtn.disabled = groups;
    panBtn.classList.toggle("on", board.panMode);
    panBtn.innerHTML = board.panMode
      ? '<span class="ico">✋</span><span class="t">拖动</span>'
      : '<span class="ico">✏️</span><span class="t">画笔</span>';
  }
  const colorBtn = $("#btnColor");
  if (colorBtn) {
    colorBtn.disabled = groups;
    colorBtn.classList.toggle("on", board.colorMode);
  }
}

/* ---------------- 转一转：与教师端同一套观察角实验 ---------------- */
initRotate({ toast });

/* ---------------- 全屏 ---------------- */
function setFullscreen(on) {
  document.body.classList.toggle("fs-on", on);
  board.setFullscreen(on);
  const btn = $("#btnFullscreen");
  btn.classList.toggle("on", on);
  btn.innerHTML = on ? '<span class="ico">⤡</span>退出全屏' : '<span class="ico">⤢</span>全屏';
  syncUI();
}

$("#btnMode").addEventListener("click", () => {
  const to = board.toggleMode();
  toast(to === "groups"
    ? "已切到分类模式，可把下方「我的作品」拖进画板"
    : "已回到画直线模式，上次的分类结果仍在", "ok");
  syncUI();
});

/* 画笔 ⇄ 拖动：拖动模式可把视野外的直线交点拖进来看 */
$("#btnPan").addEventListener("click", () => {
  if (board.mode === "groups") return;
  const on = !board.panMode;
  board.setPanMode(on);
  toast(on ? "拖动模式：按住画板拖动，可查看视野外的交点" : "已回到画笔模式", "ok");
  syncUI();
});

/* 上色模式：按住并拖动，划过的背景格子连续上蓝色 */
$("#btnColor").addEventListener("click", () => {
  if (board.mode === "groups") return;
  const on = !board.colorMode;
  board.setColorMode(on);
  toast(on ? "上色模式：按住画板拖动，划过的格子都会上蓝色" : "已退出上色模式", "ok");
  syncUI();
});

/* 随机生成：与教师端共用 tools.js 的生成策略 */
$("#btnRandom").addEventListener("click", () => {
  if (board.mode === "groups") return toast("先切回画直线模式再随机生成", "warn");
  board.pushUndo();
  const gen = randomLines();
  board.setLines(gen.lines);
  syncUI();
  toast(
    gen.kind === "perpendicular" ? "已生成两条互相垂直的直线"
      : gen.kind === "parallel" ? "已生成两条平行直线"
        : "已随机生成两条相交直线"
  );
});

$("#btnFullscreen").addEventListener("click", () =>
  setFullscreen(!document.body.classList.contains("fs-on")));
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && document.body.classList.contains("fs-on")) setFullscreen(false);
});

/* 展开作品后，右上角返回分堆现场 */
$("#btnBackGroups").addEventListener("click", () => {
  if (board.backToGroups()) toast("已回到分类结果，分堆位置保持不变", "ok");
});

$("#btnExtend").addEventListener("click", () => board.toggleExtend());
$("#btnRuler").addEventListener("click", () => board.toggleRuler());
$("#btnUndo").addEventListener("click", () => {
  if (!board.undo()) toast("没有可撤销的操作");
});

$("#btnClear").addEventListener("click", () => {
  const wasGroups = board.mode === "groups";
  board.clear();
  toast(wasGroups ? "分堆已清空" : "画板已清空");
});

$("#btnSubmit").addEventListener("click", once(700, async () => {
  if (board.mode === "groups") return toast("分类结果不用交回；想交作业请点缩略图展开或清屏后画直线", "warn");
  if (board.isEmpty) return toast("先在画板上画出两条直线", "warn");
  if (myWorks.length >= MAX_MY_WORKS) return toast("每位同学最多提交 5 件作品", "warn");
  const s = board.getState();
  try {
    const r = await net.post("/api/works", {
      lines: s.lines,
      extended: s.extended,
      ruler: s.ruler,
      marks: s.marks,
      colorCells: s.colorCells
    });
    if (r && r.work) applyMyWorks(myWorks.concat(r.work));
    /* 交完即清屏，学生可以接着画下一件 */
    board.clear();
    syncUI();
    toast("已交给老师，画板已清空 ✓（我的作品 " + myWorks.length + "/" + MAX_MY_WORKS + "）", "ok");
  } catch (e) {
    toast(e && e.status === 403 ? "老师已离开，等老师重新打开教师端再交" : "提交失败，检查网络后重试", "warn");
  }
}));

/* ---------------- 准入：等老师开课 ---------------- */
function showWait(title, text, small, spin) {
  $("#waitTitle").textContent = title;
  $("#waitText").innerHTML = text;
  $("#waitSmall").textContent = small || "";
  $(".waitring").style.display = spin === false ? "none" : "";
  $("#waitGate").classList.add("on");
}

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
}

async function checkSession() {
  try { return await net.get("/api/session"); } catch (e) { return null; }
}

function pollUntilClass() {
  stopPolling();
  pollTimer = setInterval(async () => {
    const s = await checkSession();
    if (!s) return;                       // 网络抖动：继续等
    if (s.teacherOnline) {
      stopPolling();
      startClass();
    }
  }, 3000);
}

async function startClass() {
  if (classStarted) return;
  classStarted = true;
  $("#waitGate").classList.remove("on");

  /* 先由服务端按 IP + 进入时间判定本次是否为「新学生端」（首次 / 距上次超过 1 小时）。
     必须等 claim 返回后再启动轮询，否则第一次拉取会在 fresh 确定前执行。
     查询失败时保守按新学生端处理（空白），避免误显示旧内容。 */
  let freshStudent = true;
  try {
    const r = await net.post("/api/claim", { role: "student", clientId });
    if (r && r.name) $("#myName").textContent = r.name;
    if (r && typeof r.fresh === "boolean") freshStudent = r.fresh;
  } catch (e) { /* 学生端不占用名额，失败也能继续用画板 */ }

  net.connect();
  bindMyWorkDrop();
  renderMyWorks();
  startPolling(freshStudent);
  syncUI();
}

/* ---------------- 轮询兜底 ----------------
   Cloudflare Tunnel / 部分反代会缓冲 SSE 响应体，事件一个都送不到浏览器。
   靠 /api/state 拿「老师是否在场 + 最近一次板书同步」，保证课堂不哑。 */
let statePoll = null;
let lastSyncId = "";

function applySync(w) {
  if (!w || !w.id || w.id === lastSyncId) return;
  lastSyncId = w.id;
  if (w.mode === "groups") {
    board.loadGroups(
      { pieces: w.pieces, strokes: w.strokes },
      { id: w.id, name: w.authorName || "分类结果", from: "teacher" }
    );
    toast("老师同步了分类结果，可以拖动作品重新分类啦", "ok");
  } else {
    board.load(
      { lines: w.lines, extended: w.extended, ruler: w.ruler, marks: w.marks, colorCells: w.colorCells },
      { id: w.id, name: w.authorName || "教师作品", from: "teacher" }
    );
    toast("老师同步了「" + (w.authorName || "作品") + "」，可以自由操作啦", "ok");
  }
}

function startPolling(freshStudent) {
  if (statePoll) return;
  /* 历史同步的处理取决于本次进入是否为「新学生端」：
     新学生端（首次 / 超过 1 小时未进入）→ 把已存在的同步记为「进入基线」跳过，画板从空白开始；
     老学生端（1 小时内重进）→ 直接恢复这份同步内容（保持课堂连续性）。
     两种情况都只影响进入时已存在的那一份；之后老师新发起的同步（id 不同）正常显示。 */
  let firstPoll = true;
  const tick = async () => {
    try {
      const s = await net.get("/api/state");
      if (s.online) updateTeacherState(Number(s.online.teachers) > 0);
      if (Array.isArray(s.myWorks)) applyMyWorks(s.myWorks);
      if (s.sync && s.sync.work) {
        const wid = s.sync.work.id;
        if (firstPoll && freshStudent) {
          /* 新学生端：历史同步记为已见基线，保持画板空白，不 apply */
          if (wid) lastSyncId = wid;
          firstPoll = false;
        } else {
          /* 老学生端：进入即恢复历史同步；新学生端进入之后的同步也走这里 */
          applySync(s.sync.work);
          firstPoll = false;
        }
      } else {
        firstPoll = false;
      }
    } catch (e) { /* 网络抖动，下轮再试 */ }
  };
  tick();
  statePoll = setInterval(tick, 2000);
}

/* ---------------- 实时通道 ---------------- */
net.on("hello", (d) => {
  if (d.name) $("#myName").textContent = d.name;
  if (d.online && typeof d.online.teachers === "number") {
    updateTeacherState(d.online.teachers > 0);
  }
});
net.on("presence", (d) => {
  updateTeacherState(Number(d.teachers) > 0);
});
net.on("board:sync", (d) => {
  applySync(d.work);
});
net.on("link", (d) => {
  const chip = $("#linkChip");
  chip.textContent = d.online ? "已连接" : "重连中…";
  chip.style.color = d.online ? "#2f8f86" : "#b47a25";
});

function updateTeacherState(online) {
  if (online) {
    teacherOff = 0;
    $("#offbar").classList.remove("on");
    return;
  }
  teacherOff += 1;
  if (teacherOff >= 2) $("#offbar").classList.add("on");
}

/* ---------------- 启动 ---------------- */
(async function boot() {
  const s = await checkSession();
  if (!s || !s.teacherOnline) {
    /* 学生端不需要口令：页面可以先打开，等老师上线后自动进入 */
    showWait(
      "课堂还没开始",
      "正在等老师打开教师端…<br>页面会自动继续，不用刷新",
      "这个链接可以提前发给学生",
      true
    );
    pollUntilClass();
    return;
  }
  startClass();
})();
