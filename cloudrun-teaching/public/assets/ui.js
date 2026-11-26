/** ui.js —— 通用小工具 */

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function toast(msg, kind) {
  const box = $("#toasts");
  if (!box) return;
  const last = box.lastElementChild;
  if (last && last.dataset.msg === msg) return;
  while (box.children.length >= 2) box.firstElementChild.remove();
  const el = document.createElement("div");
  el.className = "toast" + (kind ? " " + kind : "");
  el.dataset.msg = msg;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => {
    el.style.transition = "opacity .25s, transform .25s";
    el.style.opacity = "0";
    el.style.transform = "translateY(8px)";
    setTimeout(() => el.remove(), 260);
  }, 1600);
}

/** 防止连点造成重复提交：同一动作在 ms 内只放行一次 */
export function once(ms, fn) {
  let busy = false;
  return async function (...args) {
    if (busy) return undefined;
    busy = true;
    try {
      return await fn.apply(this, args);
    } catch (e) {
      console.warn(e);
      return undefined;
    } finally {
      setTimeout(() => { busy = false; }, ms);
    }
  };
}
