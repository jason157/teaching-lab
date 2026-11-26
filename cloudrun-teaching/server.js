/**
 * 直线之间的位置关系 · 实验室
 * 零依赖服务端：静态资源 + REST + SSE 实时通道
 *
 * 启动：node server.js   （可用 PORT=9000 node server.js 改端口）
 */
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");

// 默认端口 3000（CloudRun 就绪探针固定检查 3000）。
// 裸机部署可通过环境变量 PORT 覆盖：例如 PORT=8081，由 nginx 反代到公网 8080。
const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, "public");
const MAX_BODY = 512 * 1024;    // 单条消息上限（分堆同步会带多件作品与手绘线）
const MAX_WORKS = 200;           // 收集框上限，防止无限增长

/**
 * 线上部署时必设：学生端二维码里的对外地址。
 * 例如 PUBLIC_BASE_URL=https://lines.example.com
 * 不设则退回「枚举本机网卡 IP」，只适合教室局域网（云主机会给成 10.x 内网地址，学生扫不开）。
 */
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, "");
/**
 * 学生端二维码的完整对外链接（可含访问凭据 sharecode）。
 * 线上发布若启用了访问控制，二维码链接必须自带 sharecode，否则学生扫码会被网关拦成「链接不完整」。
 * 设置了它就直接作为二维码地址，优先级最高。
 */
const STUDENT_URL = (process.env.STUDENT_URL || "").trim();

/* ---------------- 安全相关 ---------------- */
/**
 * 教师端密码保护开关（通过环境变量配置，随时可开 / 关）：
 *   TEACHER_PASSWORD 为空或未设置 → 关闭密码保护，教师端免登录直接进入；
 *   TEACHER_PASSWORD 设为任意非空字符串 → 开启保护，用该值作为教师密码。
 * 改配置后重启服务 / 重新部署即可生效。
 */
const TEACHER_PASSWORD = String(process.env.TEACHER_PASSWORD || "").trim();
const PASSWORD_ENABLED = TEACHER_PASSWORD.length > 0;
const SESSION_TTL = 12 * 60 * 60 * 1000;   // 教师端登录有效期：12 小时
const LOGIN_MAX_FAIL = 5;                  // 同一 IP 允许的连续失败次数
const LOGIN_LOCK_MS = 60 * 1000;           // 超过后锁 1 分钟
/** 学生端「重新进入」判定阈值：距上次进入超过这个间隔，视为新学生（画板从空白开始） */
const STUDENT_REJOIN_MS = 60 * 60 * 1000;  // 1 小时
/* 走 HTTPS 时建议打开：cookie 只随 https 发送 */
const COOKIE_SECURE = process.env.COOKIE_SECURE === "1";
/**
 * cookie 名按协议分开。Chrome 禁止「http 响应覆盖同名 Secure cookie」：
 * 用户先用 https 登录、再改用 http 访问同一台主机时，旧 Secure cookie 会一直挡着，
 * 登录接口 200 但后续请求全 403，看起来就像「输了密码又被弹回来」。
 */
const COOKIE_T = COOKIE_SECURE ? "lt_t_s" : "lt_t_h";
const LEGACY_T = "lt_t";                   // 兼容早期版本写入的 cookie

/* ------------------------------------------------------------------ */
/* 状态                                                                */
/* ------------------------------------------------------------------ */
const token = (bytes) => crypto.randomBytes(bytes).toString("base64url");

const state = {
  works: [],                      // 按提交时间升序
  students: new Map(),            // studentKey -> { order, name }
  nextStudentOrder: 1,
  teacherClientId: null,          // 当前占用教师端的 clientId
  teacherSince: 0,
  teacherSession: null,           // { token, ip, ts }：通过密码登录后签发
  classToken: token(9),           // 仅兼容旧接口返回；学生端准入已不再校验口令
  loginFails: new Map(),          // ip -> { n, until }：密码爆破防护
  studentJoins: new Map(),        // 学生标识 -> 上次进入时刻，用于判定「新学生端」(超过 1 小时算新)
  lastSync: null,                 // 最近一次「作品同步」的内容，供轮询兜底
  teacherSeen: 0,                 // 最近一次教师请求的时刻（SSE 被吞时判定在场）
  clients: new Set()              // { res, role, clientId, ip, alive }
};

function normalizeIp(raw) {
  if (!raw) return "unknown";
  let ip = raw;
  if (ip.startsWith("::ffff:")) ip = ip.slice(7);
  if (ip === "::1") ip = "127.0.0.1";
  return ip;
}

function clientIp(req) {
  const raw = req.socket.remoteAddress || "";
  const fromLocal = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].indexOf(raw) >= 0;
  /* Cloudflare Tunnel 从本机连入 nginx，nginx 的 XFF 只会是 127.0.0.1；
     真实客户端 IP 在 CF-Connecting-IP 里。只在本机来源时采信，防止外网伪造。 */
  if (fromLocal && process.env.TRUST_PROXY === "1") {
    const cf = req.headers["cf-connecting-ip"];
    if (cf) return normalizeIp(String(cf).split(",")[0].trim());
  }
  // 只有在明确部署在反向代理后面时才信任 X-Forwarded-For，避免被伪造
  if (process.env.TRUST_PROXY === "1") {
    const fwd = req.headers["x-forwarded-for"];
    if (fwd) return normalizeIp(String(fwd).split(",")[0].trim());
  }
  return normalizeIp(raw);
}

/**
 * 学生身份标识：优先取前端用 localStorage 生成的长期设备 ID（随请求头 / SSE 参数上行）。
 * 同一设备重开页面 ID 不变，不同设备即使共用出口 IP 也能区分——解决同网学生被合并成一个人的问题。
 * 设备 ID 做了字符白名单与长度限制，防止伪造超长值撑爆内存；缺失/非法时才回退到 IP（兼容旧前端直接调接口）。
 */
function studentKey(req, url) {
  let raw = "";
  if (req.headers["x-lab-device"]) raw = String(req.headers["x-lab-device"]);
  if (url && url.searchParams.get("device")) raw = url.searchParams.get("device");
  raw = String(raw || "").trim();
  if (/^dev_[A-Za-z0-9_-]{4,64}$/.test(raw)) return raw;
  return "ip:" + clientIp(req);
}

function getStudent(key) {
  let s = state.students.get(key);
  if (!s) {
    const order = state.nextStudentOrder++;
    s = { order, name: "学生" + order + "组" };
    state.students.set(key, s);
  }
  return s;
}

/* ------------------------------------------------------------------ */
/* 鉴权                                                                */
/* ------------------------------------------------------------------ */
function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    try { out[k] = decodeURIComponent(v); } catch (e) { out[k] = v; }
  }
  return out;
}

function setCookie(res, name, value, maxAgeSec) {
  const c = name + "=" + encodeURIComponent(value) +
    "; Path=/; HttpOnly; SameSite=Lax" +
    (COOKIE_SECURE ? "; Secure" : "") +
    (maxAgeSec === 0 ? "; Max-Age=0" : maxAgeSec ? "; Max-Age=" + maxAgeSec : "");
  const prev = res.getHeader("Set-Cookie");
  res.setHeader("Set-Cookie", prev ? [].concat(prev, c) : c);
}

/** 定长比较，避免按字符提前返回泄露密码长度/前缀 */
function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  if (x.length !== y.length) return false;
  return crypto.timingSafeEqual(x, y);
}

/**
 * 会话凭据有三个来源，任一命中即可：
 *  1. fetch 请求头 X-Lab-Token / X-Lab-Class（前端把登录返回的 token 存在 sessionStorage）
 *  2. SSE 的 ?tk= / ?ct=（EventSource 不能自定义请求头）
 *  3. cookie（兼容直接刷新、以及关闭 JS 存储的情况）
 * 这样即使浏览器因为 Secure/隐私策略拒收 cookie，登录也不会陷入死循环。
 */
function teacherTokens(req, url) {
  const jar = parseCookies(req);
  const out = [];
  if (req.headers["x-lab-token"]) out.push(String(req.headers["x-lab-token"]));
  if (url && url.searchParams.get("tk")) out.push(url.searchParams.get("tk"));
  for (const n of [COOKIE_T, LEGACY_T]) if (jar[n]) out.push(jar[n]);
  return out;
}

/** 教师端是否已通过密码登录 */
function isTeacher(req, url) {
  const s = state.teacherSession;
  if (!s) return false;
  if (Date.now() - s.ts > SESSION_TTL) { state.teacherSession = null; return false; }
  const ok = teacherTokens(req, url).indexOf(s.token) >= 0;
  if (ok) state.teacherSeen = Date.now();
  return ok;
}

/**
 * 学生端二维码里的地址：固定为 /student，不带任何口令。
 * 链接可以提前发给学生；只有教师端在线时才真正开课。
 * 优先级：PUBLIC_BASE_URL（显式指定） > 当前请求的公网域名 > 局域网 IP。
 * 走 Cloudflare 快速隧道时域名每次重启都会变，跟着 Host 走就不会印出过期二维码。
 */
function studentUrls(req) {
  const suffix = "/student";
  if (STUDENT_URL) return [STUDENT_URL];
  if (PUBLIC_BASE_URL) return [PUBLIC_BASE_URL + suffix];

  const rawHost = req.headers.host || "";
  const hostOnly = rawHost.split(":")[0];
  const viaCloudflare = !!(req.headers["cf-connecting-ip"] || req.headers["cf-ray"]);
  const fwdProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  const proto = viaCloudflare ? "https" : (fwdProto || "http");
  const local = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::1|\[)/.test(hostOnly);
  if (rawHost && !local) return [proto + "://" + rawHost + suffix];

  const ips = lanIps();
  const list = ips.length ? ips : [hostOnly || "localhost"];
  return list.map((ip) => "http://" + ip + ":" + PORT + suffix);
}

/* ------------------------------------------------------------------ */
/* SSE                                                                 */
/* ------------------------------------------------------------------ */
function sseSend(client, type, data) {
  if (!client || !client.alive) return;
  try {
    client.res.write("event: " + type + "\ndata: " + JSON.stringify(data) + "\n\n");
  } catch (e) {
    client.alive = false;
  }
}

function broadcast(type, data, predicate) {
  for (const c of state.clients) {
    if (!c.alive) continue;
    if (predicate && !predicate(c)) continue;
    sseSend(c, type, data);
  }
}

/** 只统计不广播：轮询接口不能每 2 秒给所有 SSE 连接推一条 presence */
function presenceCounts() {
  const studentKeys = new Set();
  for (const c of state.clients) {
    if (!c.alive) continue;
    if (c.role === "student") studentKeys.add(c.key || c.ip);
  }
  return { students: studentKeys.size, teachers: teacherPresent() ? 1 : 0 };
}

function presence() {
  const payload = presenceCounts();
  broadcast("presence", payload);
  return payload;
}

/** 当前真正持有教师端的连接（按 clientId 判定，与 role 字段无关） */
function aliveTeacher() {
  if (!state.teacherClientId) return null;
  for (const c of state.clients) {
    if (c.alive && c.clientId === state.teacherClientId) return c;
  }
  return null;
}

/**
 * 老师「在场」的判定：SSE 连接活着，或最近 15 秒内有过带教师凭据的请求。
 * Cloudflare Tunnel 会吞掉 SSE 响应体，但轮询照常到达服务端，
 * 没有这个兜底学生端会一直停在「课堂还没开始」。
 */
const TEACHER_SEEN_MS = 15000;
function teacherPresent() {
  if (aliveTeacher()) return true;
  return !!state.teacherSeen && Date.now() - state.teacherSeen < TEACHER_SEEN_MS;
}

/* ------------------------------------------------------------------ */
/* 工具                                                                */
/* ------------------------------------------------------------------ */
function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("payload too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch (e) {
        reject(new Error("invalid json"));
      }
    });
    req.on("error", reject);
  });
}

const NUM = (v) => typeof v === "number" && isFinite(v) && v >= -0.05 && v <= 1.05;

const clampNum = (v, lo, hi, d) =>
  typeof v === "number" && isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d;

/** 一件作品的几何白名单：收集框卡片、分堆卡片、同步负载共用 */
function sanitizeGeometry(input) {
  const src = input && typeof input === "object" ? input : {};
  const lines = Array.isArray(src.lines) ? src.lines.slice(0, 2) : [];
  const clean = [];
  for (const l of lines) {
    if (!l || !l.a || !l.b) continue;
    if (!NUM(l.a.x) || !NUM(l.a.y) || !NUM(l.b.x) || !NUM(l.b.y)) continue;
    clean.push({
      a: { x: +l.a.x.toFixed(5), y: +l.a.y.toFixed(5) },
      b: { x: +l.b.x.toFixed(5), y: +l.b.y.toFixed(5) },
      color: typeof l.color === "string" ? l.color.slice(0, 16) : "#2f7bf6"
    });
  }
  let ruler = null;
  if (src.ruler && typeof src.ruler === "object") {
    const r = src.ruler;
    if (NUM(r.x) && NUM(r.y) && typeof r.rot === "number" && isFinite(r.rot)) {
      ruler = { x: r.x, y: r.y, rot: r.rot, size: typeof r.size === "number" ? r.size : 0.29 };
    }
  }
  const marks = [];
  if (Array.isArray(src.marks)) {
    for (const m of src.marks.slice(0, 8)) {
      if (!m || !NUM(m.x) || !NUM(m.y)) continue;
      if (typeof m.ang !== "number" || !isFinite(m.ang)) continue;
      marks.push({
        x: +m.x.toFixed(5),
        y: +m.y.toFixed(5),
        ang: m.ang,
        su: m.su === -1 ? -1 : 1,
        sv: m.sv === -1 ? -1 : 1
      });
    }
  }
  /* 上色格子：["gx,gy", "#rrggbb"]，限流 300 格，只收整数格号与 6 位十六进制色 */
  const colorCells = [];
  if (Array.isArray(src.colorCells)) {
    for (const c of src.colorCells.slice(0, 300)) {
      if (!Array.isArray(c) || c.length !== 2) continue;
      const key = String(c[0]).slice(0, 24);
      if (!/^-?\d+,-?\d+$/.test(key)) continue;
      const color = String(c[1]);
      if (!/^#[0-9a-fA-F]{6}$/.test(color)) continue;
      colorCells.push([key, color]);
    }
  }
  return { lines: clean, extended: !!src.extended, ruler, marks, colorCells };
}

/**
 * 作品白名单。只有「作品同步」接口允许带分堆分类结果（allowGroups=true）：
 *   pieces  —— 画板上的作品缩略图卡片（含各自几何，缩略图由两端本地重绘）
 *   strokes —— 圈选分堆的自由手绘线
 * 缩略图图片从不上传；数量、点数、坐标范围都做限流，防止异常负载拖垮内存态服务。
 */
function sanitizeWork(input, authorId, allowGroups) {
  const src = input && typeof input === "object" ? input : {};
  const g = sanitizeGeometry(src);
  const out = {
    id: "w_" + Math.random().toString(36).slice(2, 9),
    authorId,
    authorName: String(src.authorName || "学生").slice(0, 12),
    from: src.from === "teacher" ? "teacher" : "student",
    lines: g.lines,
    extended: g.extended,
    ruler: g.ruler,
    marks: g.marks,
    colorCells: g.colorCells,
    ts: Date.now()
  };
  if (!allowGroups || src.mode !== "groups") return out;

  out.mode = "groups";
  out.pieces = (Array.isArray(src.pieces) ? src.pieces : []).slice(0, 40).map((p) => {
    const q = p && typeof p === "object" ? p : {};
    const size = clampNum(q.size, 0.08, 0.6, 0.16875);
    return {
      id: String(q.id || "").slice(0, 32),
      workId: String(q.workId || "").slice(0, 32),
      name: String(q.name || "作品").slice(0, 16),
      seq: Math.max(1, Math.min(999, Math.round(clampNum(q.seq, 1, 999, 1)))),
      x: +clampNum(q.x, 0, 1 - size, 0).toFixed(5),
      y: +clampNum(q.y, 0, 1 - size, 0).toFixed(5),
      size: +size.toFixed(5),
      work: sanitizeGeometry(q.work)
    };
  });
  out.strokes = (Array.isArray(src.strokes) ? src.strokes : []).slice(0, 60).map((t) => {
    const q = t && typeof t === "object" ? t : {};
    return {
      id: String(q.id || "").slice(0, 32),
      color: /^#[0-9a-fA-F]{3,8}$/.test(q.color) ? q.color : "#f5871f",
      pts: (Array.isArray(q.pts) ? q.pts : []).slice(0, 300).map((pt) => ({
        x: +clampNum(pt && pt.x, 0, 1, 0).toFixed(5),
        y: +clampNum(pt && pt.y, 0, 1, 0).toFixed(5)
      }))
    };
  });
  return out;
}

/** 枚举本机局域网 IPv4，用于生成「学生端二维码」里的地址 */
function lanIps() {
  const out = [];
  const nets = os.networkInterfaces();
  const prefer = ["en0", "en1", "bridge0", "wl0", "wlan0", "eth0"];
  const names = Object.keys(nets).sort((a, b) => {
    const ia = prefer.indexOf(a);
    const ib = prefer.indexOf(b);
    return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  });
  for (const name of names) {
    for (const ni of nets[name] || []) {
      if (ni.family !== "IPv4" || ni.internal) continue;
      if (out.indexOf(ni.address) < 0) out.push(ni.address);
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 静态资源                                                            */
/* ------------------------------------------------------------------ */
const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".json": "application/json; charset=utf-8"
};

const ROUTES = {
  "/": "index.html",
  "/teacher": "teacher.html",
  "/index.html": "index.html"
};

function serveStatic(req, res, filePath, status) {
  fs.readFile(filePath, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("404 Not Found");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const isAsset = filePath.indexOf(path.sep + "assets" + path.sep) >= 0;
    const isIcon = ext === ".ico";
    /* 静态资源统一 no-cache：每次强制回源做 ETag 校验，内容变了立刻拿到新文件。
       之前 assets 用 max-age=60，浏览器在过期前不回源，导致旧版 JS（无免密逻辑）
       被一直复用——后端改成免密后前端仍弹密码框。改成 no-cache 后旧 ETag 不匹配即返回新内容。 */
    /* 用弱 ETag：nginx gzip 会把强 ETag 改成 W/ 形式，导致回源校验永远不匹配 */
    const hash = crypto.createHash("sha1").update(data).digest("hex").slice(0, 16);
    const etag = 'W/"' + hash + '"';
    const etagStrong = '"' + hash + '"';
    const cacheControl = isIcon
      ? "public, max-age=86400, immutable"
      : "no-cache";
    const headers = {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Length": data.length,
      "Cache-Control": cacheControl,
      "ETag": etag
    };
    try {
      headers["Last-Modified"] = fs.statSync(filePath).mtime.toUTCString();
    } catch (e) { /* 文件刚被替换时 stat 失败也不影响响应 */ }

    const inm = String(req.headers["if-none-match"] || "").trim();
    if (inm === etag || inm === etagStrong) {
      res.writeHead(304, { "ETag": etag, "Cache-Control": cacheControl });
      res.end();
      return;
    }
    /* 显式 Content-Length：避免 chunked 让反代攒到响应末尾才转发，公网首字节能快不少 */
    res.writeHead(status || 200, headers);
    res.end(data);
  });
}

/* 教师端 HTML 按当前密码配置渲染首屏，避免闪烁：
   免密码时密码门初始就不带 on（CSS 里 .gate 默认 display:none），首屏直接是主界面，
   不再"先闪一下密码框再跳进去"。JS 里的 boot() 仍会二次确认，二者逻辑一致不冲突。 */
function serveTeacherHtml(req, res) {
  const file = path.join(PUBLIC_DIR, "teacher.html");
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("404 Not Found");
      return;
    }
    let html = data.toString("utf8");
    if (!PASSWORD_ENABLED) {
      html = html.replace('class="gate on" id="gate"', 'class="gate" id="gate"');
      /* 只改文案并隐藏退出按钮，必须保留 #btnLogout 元素本身：
         teacher.js 顶层有 $("#btnLogout").addEventListener，元素被移除会抛 null 引用、
         中断整个脚本（含 boot 静默登录），导致保存作品时没 token 被 403 拒绝。 */
      html = html.replace(
        "已加密码保护 · <a class=\"logout\" id=\"btnLogout\">退出教师端</a>",
        "未启用密码保护 · <a class=\"logout\" id=\"btnLogout\" style=\"display:none\">退出教师端</a>"
      );
    }
    const buf = Buffer.from(html, "utf8");
    const hash = crypto.createHash("sha1").update(buf).digest("hex").slice(0, 16);
    const etag = 'W/"' + hash + '"';
    const etagStrong = '"' + hash + '"';
    const cacheControl = "no-cache";
    const headers = {
      "Content-Type": MIME[".html"] || "text/html; charset=utf-8",
      "Content-Length": buf.length,
      "Cache-Control": cacheControl,
      "ETag": etag
    };
    const inm = String(req.headers["if-none-match"] || "").trim();
    if (inm === etag || inm === etagStrong) {
      res.writeHead(304, { "ETag": etag, "Cache-Control": cacheControl });
      res.end();
      return;
    }
    res.writeHead(200, headers);
    res.end(buf);
  });
}

/* ------------------------------------------------------------------ */
/* 接口                                                                */
/* ------------------------------------------------------------------ */
async function handleApi(req, res, url) {
  const ip = clientIp(req);          // 登录限流仍按 IP（安全用途）
  const skey = studentKey(req, url); // 学生身份：设备 ID 优先，回退 IP

  if (url.pathname === "/api/health") {
    return json(res, 200, { ok: true, uptime: Math.round(process.uptime()), aspect: 2.5 });
  }

  /* 当前会话状态：前端据此决定「弹密码框 / 等待上课 / 正常进入」 */
  if (url.pathname === "/api/session" && req.method === "GET") {
    const teacher = isTeacher(req, url);
    return json(res, 200, {
      teacher,
      passwordEnabled: PASSWORD_ENABLED,
      student: true,
      teacherOnline: teacherPresent(),
      needPassword: PASSWORD_ENABLED && !teacher,
      /* 保留字段兼容旧前端；学生端不再依赖课堂口令 */
      classToken: teacher ? state.classToken : undefined
    });
  }

  /* 教师端登录（未启用密码保护时直接放行，无需密码） */
  if (url.pathname === "/api/login" && req.method === "POST") {
    if (!PASSWORD_ENABLED) {
      state.teacherSession = { token: token(24), ip, ts: Date.now() };
      setCookie(res, COOKIE_T, state.teacherSession.token, Math.floor(SESSION_TTL / 1000));
      return json(res, 200, {
        ok: true,
        token: state.teacherSession.token,
        classToken: state.classToken
      });
    }
    const rec = state.loginFails.get(ip) || { n: 0, until: 0 };
    if (rec.until > Date.now()) {
      return json(res, 429, {
        ok: false,
        error: "密码试错太多次，请 " + Math.ceil((rec.until - Date.now()) / 1000) + " 秒后再试",
        retryAfter: Math.ceil((rec.until - Date.now()) / 1000)
      });
    }
    const body = await readBody(req);
    const pw = String(body.password || "");
    if (!pw || !safeEqual(pw, TEACHER_PASSWORD)) {
      rec.n += 1;
      let left = LOGIN_MAX_FAIL - rec.n;
      if (rec.n >= LOGIN_MAX_FAIL) {
        rec.n = 0;
        rec.until = Date.now() + LOGIN_LOCK_MS;
        left = 0;
      }
      state.loginFails.set(ip, rec);
      return json(res, 401, {
        ok: false,
        error: left > 0 ? "密码不正确，还可以试 " + left + " 次" : "密码试错太多次，请 60 秒后再试"
      });
    }
    state.loginFails.delete(ip);

    /* 同一时间只保留一个教师会话：新登录接管，旧设备收到提示 */
    const prevSession = state.teacherSession;
    state.teacherSession = { token: token(24), ip, ts: Date.now() };
    if (prevSession) {
      for (const c of state.clients) {
        if (c.alive && c.role === "teacher") {
          sseSend(c, "teacher:evicted", { reason: "教师端已在另一台设备重新登录" });
          c.role = "viewer";
        }
      }
    }
    setCookie(res, COOKIE_T, state.teacherSession.token, Math.floor(SESSION_TTL / 1000));
    /* 同时把 token 交给前端（sessionStorage + 请求头），cookie 被浏览器拒收时也能登录 */
    return json(res, 200, {
      ok: true,
      token: state.teacherSession.token,
      classToken: state.classToken
    });
  }

  /* 退出教师端：会话作废，学生端随即无法再打开 */
  if (url.pathname === "/api/logout" && req.method === "POST") {
    state.teacherSession = null;
    setCookie(res, COOKIE_T, "", 0);
    setCookie(res, LEGACY_T, "", 0);
    for (const c of state.clients) {
      if (c.alive && c.role === "teacher") {
        sseSend(c, "teacher:evicted", { reason: "教师端已退出登录" });
        c.role = "viewer";
      }
    }
    state.teacherClientId = null;
    presence();
    return json(res, 200, { ok: true });
  }

  /* 换一个班级口令：老二维码 / 老链接立刻失效，用于防扩散 */
  if (url.pathname === "/api/class/rotate" && req.method === "POST") {
    if (!isTeacher(req, url)) return json(res, 403, { ok: false, error: "需要教师端登录" });
    state.classToken = token(9);
    return json(res, 200, { ok: true, classToken: state.classToken, studentUrls: studentUrls(req) });
  }

  /* 学生端二维码要用到的地址信息：由服务端给出，避免教师机开了 localhost 导致二维码扫不开 */
  if (url.pathname === "/api/info" && req.method === "GET") {
    if (!isTeacher(req, url)) return json(res, 403, { ok: false, error: "需要教师端登录" });
    const ips = lanIps();
    const hostOf = (req.headers.host || "").split(":")[0];
    return json(res, 200, {
      port: PORT,
      lanIps: ips,
      host: hostOf,
      studentUrls: studentUrls(req),
      studentPath: "/student",
      classToken: state.classToken,
      aspect: 2.5
    });
  }

  /**
   * 轮询兜底：SSE 被 Cloudflare / 反代缓冲时，前端靠这个接口同步
   * 作品列表、在线人数和最近一次板书同步。不能改 SSE 存在的事实，
   * 但要保证「提交作品」「作品同步」「在线人数」三件事永远可见。
   */
  if (url.pathname === "/api/state" && req.method === "GET") {
    if (!isTeacher(req, url) && !teacherPresent()) return json(res, 403, { ok: false, error: "老师还没打开教师端" });
    /* 学生端左侧「我的作品」：只回这台设备最近提交的 5 件（按设备 ID 归属，同网学生互不串号） */
    const myWorks = state.works
      .filter((w) => w.from === "student" && w.authorId === skey)
      .slice(-5);
    return json(res, 200, {
      works: state.works,
      online: presenceCounts(),
      teacherOccupied: !!state.teacherClientId,
      studentName: getStudent(skey).name,
      myWorks,
      myWorkCount: myWorks.length,
      sync: state.lastSync
    });
  }

  /* 教师端占用：先到先得，后来者挤掉前者 */
  if (url.pathname === "/api/claim" && req.method === "POST") {
    const body = await readBody(req);
    const clientId = String(body.clientId || "");
    if (!clientId) return json(res, 400, { ok: false, error: "clientId required" });

    if (body.role !== "teacher") {
      if (!teacherPresent()) return json(res, 403, { ok: false, error: "老师还没打开教师端" });
      const now = Date.now();
      const last = state.studentJoins.get(skey) || 0;
      /* 新学生端：这台设备首次进入，或距上次进入超过 STUDENT_REJOIN_MS（1 小时）。
         判定按设备 ID：同网不同设备互不干扰；新学生端画板从空白开始，跳过历史同步；否则恢复当前同步内容。 */
      const fresh = !last || (now - last) > STUDENT_REJOIN_MS;
      state.studentJoins.set(skey, now);
      const s = getStudent(skey);
      return json(res, 200, { ok: true, role: "student", name: s.name, fresh });
    }
    if (!isTeacher(req, url)) return json(res, 403, { ok: false, error: "需要教师端登录" });

    const prev = aliveTeacher();
    let evicted = false;
    if (prev && prev.clientId && prev.clientId !== clientId) {
      sseSend(prev, "teacher:evicted", { reason: "另一个窗口接管了教师端" });
      prev.role = "viewer";           // 降级，不再算作教师连接
      evicted = true;
    }
    state.teacherClientId = clientId;
    state.teacherSince = Date.now();
    presence();
    return json(res, 200, { ok: true, role: "teacher", evictedOther: evicted });
  }

  /* 作品 */
  if (url.pathname === "/api/works" && req.method === "POST") {
    if (!isTeacher(req, url) && !teacherPresent()) return json(res, 403, { ok: false, error: "老师还没打开教师端" });
    const body = await readBody(req);
    if (body.from === "teacher") {
      if (!isTeacher(req, url)) return json(res, 403, { ok: false, error: "需要教师端登录" });
      // 教师端保存：同一内容的教师作品允许并存
      const w = sanitizeWork({ ...body, from: "teacher" }, "teacher");
      w.authorName = "教师";
      state.works.push(w);
      trimWorks();
      broadcast("work:new", { work: w });
      return json(res, 201, { work: w });
    }
    const s = getStudent(skey);
    const w = sanitizeWork({ ...body, authorName: s.name, from: "student" }, skey);
    /* 每台设备最多保留 5 件：第 6 次提交挤掉最早的一件，
       教师端作品收集框同步移除旧卡片，学生自己的列表也随之滚动。 */
    const mine = state.works.filter((x) => x.from === "student" && x.authorId === skey);
    const drop = mine.slice(0, Math.max(0, mine.length - 4));
    for (const d of drop) {
      state.works = state.works.filter((x) => x.id !== d.id);
      broadcast("work:remove", { id: d.id });
    }
    state.works.push(w);
    trimWorks();
    broadcast("work:new", { work: w });
    return json(res, 201, { work: w });
  }

  if (url.pathname === "/api/works" && req.method === "DELETE") {
    if (!isTeacher(req, url)) return json(res, 403, { ok: false, error: "需要教师端登录" });
    state.works = [];
    broadcast("works:reset", {});
    return json(res, 200, { ok: true });
  }

  const delMatch = url.pathname.match(/^\/api\/works\/([\w-]+)$/);
  if (delMatch && req.method === "DELETE") {
    if (!isTeacher(req, url)) return json(res, 403, { ok: false, error: "需要教师端登录" });
    const id = delMatch[1];
    const before = state.works.length;
    state.works = state.works.filter((x) => x.id !== id);
    if (state.works.length !== before) broadcast("work:remove", { id });
    return json(res, 200, { ok: true });
  }

  /* 作品同步 */
  if (url.pathname === "/api/sync" && req.method === "POST") {
    if (!isTeacher(req, url)) return json(res, 403, { ok: false, error: "需要教师端登录" });
    const body = await readBody(req);
    const w = sanitizeWork({ ...body, from: "teacher" }, "teacher", true);
    /* 留一份快照：SSE 送不到时，学生端靠轮询 /api/state 拿到它 */
    state.lastSync = { id: w.id, ts: w.ts, work: w };
    broadcast("board:sync", { work: w }, (c) => c.role === "student");
    const students = [...state.clients].filter((c) => c.alive && c.role === "student").length;
    return json(res, 200, { ok: true, broadcast: students, work: w });
  }

  return json(res, 404, { ok: false, error: "not found" });
}

function trimWorks() {
  while (state.works.length > MAX_WORKS) state.works.shift();
}

/* ------------------------------------------------------------------ */
/* SSE 连接                                                            */
/* ------------------------------------------------------------------ */
function handleEvents(req, res, url) {
  const ip = clientIp(req);
  const skey = studentKey(req, url);
  const role = url.searchParams.get("role") === "teacher" ? "teacher" : "student";
  const clientId = url.searchParams.get("client") || "";

  /* 实时通道同样要过鉴权：否则绕过页面直接订阅就能看板书 */
  if (role === "teacher" && !isTeacher(req, url)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("403 需要教师端登录");
  }
  if (role === "student" && !teacherPresent()) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("403 老师还没打开教师端");
  }

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no"
  });
  res.write("retry: 3000\n\n");

  const client = { res, role, clientId, ip, key: skey, alive: true };

  // 教师端已有他人占用时，只作为观察者接入，立刻收到挤占提示
  if (role === "teacher" && state.teacherClientId && state.teacherClientId !== clientId) {
    sseSend(client, "teacher:evicted", { reason: "教师端已在其他设备打开" });
  }

  state.clients.add(client);
  sseSend(client, "hello", {
    role,
    clientId,
    name: getStudent(skey).name,
    works: state.works,
    online: presence()
  });
  presence();

  if (role === "teacher" && (!state.teacherClientId || state.teacherClientId === clientId)) {
    state.teacherClientId = clientId;
    state.teacherSince = Date.now();
  }

  const hb = setInterval(() => {
    if (!client.alive) return;
    // 对端已断开时写 ping 不一定立刻抛错，先看流本身的状态，避免「在线人数」虚高
    if (res.destroyed || res.writableEnded) { cleanup(); return; }
    try {
      res.write(": ping\n\n");
    } catch (e) {
      cleanup();
    }
  }, 20000);

  const cleanup = () => {
    client.alive = false;
    clearInterval(hb);
    state.clients.delete(client);
    if (role === "teacher" && state.teacherClientId === clientId) {
      // 留 4 秒宽限期，避免页面刷新时被误判为离开
      setTimeout(() => {
        const still = aliveTeacher();
        if (!still) state.teacherClientId = null;
        presence();
      }, 4000);
    }
    presence();
  };

  req.on("close", cleanup);
  req.on("error", cleanup);
}

/* ------------------------------------------------------------------ */
/* 服务器                                                              */
/* ------------------------------------------------------------------ */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://" + (req.headers.host || "localhost"));

  try {
    if (url.pathname === "/events") return handleEvents(req, res, url);
    if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);

    /* 学生端：链接固定为 /student，任何时间都能打开；
       是否真正开课由页面按「教师端在线」自行进入，旧的 ?t= 参数一律忽略。 */
    if (url.pathname === "/student" || url.pathname === "/student/") {
      return serveStatic(req, res, path.join(PUBLIC_DIR, "student.html"));
    }

    if (url.pathname === "/teacher" || url.pathname === "/teacher/") {
      return serveTeacherHtml(req, res);
    }

    if (ROUTES[url.pathname]) {
      return serveStatic(req, res,path.join(PUBLIC_DIR, ROUTES[url.pathname]));
    }
    if (url.pathname.startsWith("/assets/")) {
      const p = path.join(PUBLIC_DIR, url.pathname.replace(/^\/+/, ""));
      if (!p.startsWith(PUBLIC_DIR)) return json(res, 403, { ok: false });
      return serveStatic(req, res,p);
    }
    return serveStatic(req, res,path.join(PUBLIC_DIR, "index.html"));
  } catch (err) {
    json(res, 400, { ok: false, error: String(err && err.message || err) });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const ni of nets[name] || []) {
      if (ni.family === "IPv4" && !ni.internal) ips.push(ni.address);
    }
  }
  console.log("");
  console.log("  直线之间的位置关系 · 实验室   已启动");
  console.log("  ------------------------------------------------");
  console.log("  教师端   http://localhost:" + PORT + "/teacher");
  console.log("           密码 " + (PASSWORD_ENABLED
    ? (process.env.TEACHER_PASSWORD ? "（来自环境变量 TEACHER_PASSWORD）" : TEACHER_PASSWORD)
    : "未启用（免登录直接进入）"));
  for (const ip of ips) {
    console.log("  局域网   http://" + ip + ":" + PORT + "/teacher");
  }
  console.log("  ------------------------------------------------");
  console.log("  学生端（链接可提前发给学生，老师在线后自动开课）：");
  if (PUBLIC_BASE_URL) {
    console.log("           " + PUBLIC_BASE_URL + "/student");
  } else {
    const hosts = ips.length ? ips : ["localhost"];
    for (const ip of hosts) {
      console.log("           http://" + ip + ":" + PORT + "/student");
    }
  }
  console.log("  ------------------------------------------------");
  console.log("  教师端同一时间只允许一个窗口占用；学生端只在教师端在线时进入课堂");
  if (!PUBLIC_BASE_URL) {
    console.log("  提示：未设 PUBLIC_BASE_URL，二维码会自动跟随教师端当前访问的公网域名");
  }
  console.log("  提示：作品与在线状态都存在内存里，重启即清空，且只能单实例运行");
  console.log("");
});
