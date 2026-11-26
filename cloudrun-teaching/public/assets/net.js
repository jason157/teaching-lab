/**
 * net.js —— 实时通道（SSE 下行 + fetch 上行 + 轮询兜底）
 *
 * 会话凭据除了 cookie，还会放在请求头 / SSE 查询参数里：
 * 某些浏览器不允许 http 响应覆盖同名 Secure cookie，或反代把 SSE 缓冲住，
 * 只靠 cookie + SSE 会让「登录 / 在线人数 / 收作品」全部失效。
 */

/** 长期设备 ID：存在 localStorage，同一设备刷新/重开标签页都保持不变。
    用于服务端区分「是不是同一个学生」，解决共用出口 IP 被合并成一个人的问题。
    隐私模式下 localStorage 可能不可用，则退回 sessionStorage；两者都不可用才用内存临时值。 */
export function getDeviceId() {
  const KEY = "line-lab-device";
  try {
    let id = localStorage.getItem(KEY);
    if (!id) {
      id = "dev_" + crypto.randomUUID().replace(/-/g, "").slice(0, 20);
      localStorage.setItem(KEY, id);
    }
    return id;
  } catch (e) {
    let id = sessionStorage.getItem(KEY);
    if (!id) {
      id = "dev_" + (Date.now().toString(36) + Math.random().toString(36).slice(2));
      try { sessionStorage.setItem(KEY, id); } catch (e2) { /* ignore */ }
    }
    return id;
  }
}

export class Net {
  constructor(role, clientId, deviceId) {
    this.role = role;
    this.clientId = clientId;
    this.deviceId = deviceId || getDeviceId();
    this.handlers = new Map();
    this.es = null;
    this.retry = 0;
    this.token = sessionStorage.getItem("line-lab-token") || "";
  }

  setToken(t) {
    this.token = t || "";
    try {
      if (t) sessionStorage.setItem("line-lab-token", t);
      else sessionStorage.removeItem("line-lab-token");
    } catch (e) { /* ignore */ }
  }

  on(type, fn) {
    if (!this.handlers.has(type)) this.handlers.set(type, []);
    this.handlers.get(type).push(fn);
    return this;
  }

  _emit(type, data) {
    for (const fn of this.handlers.get(type) || []) {
      try { fn(data); } catch (e) { console.warn(e); }
    }
  }

  connect() {
    if (this.es) this.es.close();
    let url = "/events?role=" + encodeURIComponent(this.role) + "&client=" + encodeURIComponent(this.clientId);
    /* 设备 ID 随 SSE 查询参数上行（EventSource 不能自定义请求头），服务端据此识别学生设备 */
    if (this.deviceId) url += "&device=" + encodeURIComponent(this.deviceId);
    /* EventSource 不能自定义请求头，教师 token 只能放查询参数；
       学生端不需要任何口令，服务端只认教师端是否在线。 */
    if (this.token) url += "&tk=" + encodeURIComponent(this.token);
    const es = new EventSource(url);
    this.es = es;

    const types = ["hello", "presence", "work:new", "work:remove", "works:reset", "board:sync", "teacher:evicted"];
    for (const t of types) {
      es.addEventListener(t, (ev) => {
        let data = {};
        try { data = JSON.parse(ev.data); } catch (e) { /* ignore */ }
        this._emit(t, data);
      });
    }

    es.onopen = () => {
      this.retry = 0;
      this._emit("link", { online: true });
    };

    es.onerror = () => {
      this._emit("link", { online: false });
      // EventSource 自带重连；若被浏览器彻底关闭，则自行重建
      if (es.readyState === 2) {
        this.retry = Math.min(this.retry + 1, 6);
        setTimeout(() => this.connect(), Math.min(500 * Math.pow(2, this.retry), 10000));
      }
    };
  }

  async _req(method, path, body) {
    const headers = { Accept: "application/json" };
    if (this.token) headers["X-Lab-Token"] = this.token;
    /* 设备 ID 随普通请求头上行，服务端用于学生身份判定（作品归属/新老学生/在线去重） */
    if (this.deviceId) headers["X-Lab-Device"] = this.deviceId;
    const opts = { method, headers };
    if (body !== undefined) {
      headers["Content-Type"] = "application/json";
      opts.body = JSON.stringify(body || {});
    }
    const res = await fetch(path, opts);
    let data = {};
    try { data = await res.json(); } catch (e) { /* 可能没有响应体 */ }
    if (!res.ok) {
      /* 教师会话失效统一广播，页面据此弹回密码门 */
      if ((res.status === 401 || res.status === 403) && path !== "/api/login") {
        this._emit("auth", { status: res.status, error: data && data.error });
      }
      const err = new Error((data && data.error) || method + " " + path + " " + res.status);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  post(path, body) { return this._req("POST", path, body === undefined ? {} : body); }

  del(path) { return this._req("DELETE", path); }

  get(path) { return this._req("GET", path); }
}

export function getClientId() {
  // 用 sessionStorage：同一标签页刷新保持身份，新标签页视为新窗口
  let id = sessionStorage.getItem("line-lab-client");
  if (!id) {
    id = "c_" + Math.random().toString(36).slice(2, 10);
    sessionStorage.setItem("line-lab-client", id);
  }
  return id;
}
