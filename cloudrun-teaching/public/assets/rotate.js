/* 转一转：两根纸条绕交点旋转，观察角的变化。
   坐标系与 teacher.html 中的 SVG 保持一致：viewBox 800 × 460，交点 (400,229)。 */

const W = 800;
const H = 460;
const CX = 400;
const CY = 229;
const INITIAL = 20;          // 进入「转一转」后的默认角度
const ARC_R = 72;            // 角度圆弧半径
const LABEL_R = 106;         // 角度胶囊离交点的距离
const HANDLE_R = 190;        // 把手到交点的距离（用于角度换算时兜底）

const $ = (sel) => document.querySelector(sel);

export function initRotate({ toast } = {}) {
  const modal = $("#rotateModal");
  const group = $("#rotateGroup");
  const handle = $("#rotateHandle");
  const svg = $("#rotateSvg");
  const arc = $("#rotateArc");
  const wrap = $("#rotateAngleWrap");
  const text = $("#rotateAngleText");
  const kind = $("#rotateKind");
  const toggle = $("#btnAngleToggle");

  if (!modal || !group || !svg || !handle) return { open() {}, close() {} };

  let angle = INITIAL;
  let showAngle = true;
  let dragging = false;
  let anim = 0;

  const clamp = (v) => Math.max(0, Math.min(180, Number(v) || 0));
  const rad = (d) => (d * Math.PI) / 180;

  function kindOf(a) {
    const n = Math.round(a);
    if (n <= 0) return "零角";
    if (n >= 180) return "平角";
    if (n === 90) return "直角";
    return n < 90 ? "锐角" : "钝角";
  }

  function render() {
    const a = clamp(angle);
    group.setAttribute("transform", `rotate(${a} ${CX} ${CY})`);
    text.textContent = Math.round(a) + "°";
    kind.textContent = kindOf(a);

    const endX = CX + ARC_R * Math.cos(rad(a));
    const endY = CY + ARC_R * Math.sin(rad(a));
    arc.setAttribute("d", `M ${CX + ARC_R} ${CY} A ${ARC_R} ${ARC_R} 0 0 1 ${endX} ${endY}`);

    const mid = rad(a / 2);
    const lx = CX + LABEL_R * Math.cos(mid);
    const ly = CY + LABEL_R * Math.sin(mid);
    wrap.style.left = ((lx / W) * 100).toFixed(3) + "%";
    wrap.style.top = ((ly / H) * 100).toFixed(3) + "%";

    wrap.classList.toggle("off", !showAngle);
    arc.classList.toggle("off", !showAngle);
    toggle.classList.toggle("off", !showAngle);
    toggle.textContent = showAngle ? "● 关闭旋转角度" : "● 打开旋转角度";
  }

  function stopAnim() {
    if (anim) cancelAnimationFrame(anim);
    anim = 0;
  }

  function setAngle(v) {
    angle = clamp(v);
    render();
  }

  function animateTo(target, duration = 320) {
    stopAnim();
    target = clamp(target);
    const from = angle;
    const delta = target - from;
    if (Math.abs(delta) < 0.01) { setAngle(target); return; }
    const t0 = performance.now();
    const step = (now) => {
      const p = Math.min(1, (now - t0) / duration);
      const e = 1 - Math.pow(1 - p, 3);          // easeOutCubic
      angle = from + delta * e;
      render();
      if (p < 1) anim = requestAnimationFrame(step);
      else { anim = 0; angle = target; render(); }
    };
    anim = requestAnimationFrame(step);
  }

  /* 把手拖动：把屏幕坐标换算成 SVG 坐标，再以交点为中心取角度。
     限制在 0°~180°（纸条下半平面），符合课堂里「角从 0 张到平角」的过程。 */
  function pointToAngle(clientX, clientY) {
    const r = svg.getBoundingClientRect();
    const x = ((clientX - r.left) / r.width) * W;
    const y = ((clientY - r.top) / r.height) * H;
    let deg = (Math.atan2(y - CY, x - CX) * 180) / Math.PI;
    if (deg < 0) deg += 360;
    if (deg > 180) deg = deg > 270 ? 0 : 180;
    return clamp(deg);
  }

  handle.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    stopAnim();
    dragging = true;
    try { handle.setPointerCapture(e.pointerId); } catch (_) { /* ignore */ }
    handle.style.cursor = "grabbing";
  });

  window.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    e.preventDefault();
    setAngle(pointToAngle(e.clientX, e.clientY));
  });

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    handle.style.cursor = "grab";
  };
  window.addEventListener("pointerup", endDrag);
  window.addEventListener("pointercancel", endDrag);

  /* 操作按钮 */
  $("#btnRotLeft").addEventListener("click", () => animateTo(angle - 1, 130));
  $("#btnRotRight").addEventListener("click", () => animateTo(angle + 1, 130));
  $("#btnRotSquare").addEventListener("click", () => {
    animateTo(90, 480);
    if (toast) toast("已转到直角 90°", "ok");
  });
  $("#btnRotReset").addEventListener("click", () => {
    stopAnim();
    setAngle(INITIAL);
    showAngle = true;
    render();
    if (toast) toast("已重新开始", "ok");
  });
  toggle.addEventListener("click", () => {
    showAngle = !showAngle;
    render();
  });

  function open() {
    /* 每次进入都从默认角度开始，避免延续上次离开时的角度 */
    stopAnim();
    angle = INITIAL;
    showAngle = true;
    modal.classList.add("on");
    modal.setAttribute("aria-hidden", "false");
    render();
  }

  function close() {
    stopAnim();
    dragging = false;
    handle.style.cursor = "grab";
    modal.classList.remove("on");
    modal.setAttribute("aria-hidden", "true");
  }

  $("#btnRotate").addEventListener("click", open);
  $("#btnRotateClose").addEventListener("click", close);
  modal.addEventListener("click", (e) => { if (e.target === modal) close(); });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !modal.classList.contains("on")) return;
    e.stopImmediatePropagation();
    close();
  });

  render();
  return { open, close, get angle() { return angle; } };
}
