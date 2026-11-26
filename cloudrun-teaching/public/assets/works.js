/**
 * works.js —— 缩略图、作品卡、收集框
 * 缩略图由 thumb.js 的共享绘制内核在本地生成，不参与网络传输。
 */

import { drawWork, THUMB_SIZE } from "./thumb.js";

const THUMB_W = THUMB_SIZE.w;
const THUMB_H = THUMB_SIZE.h;

export function makeThumb(state) {
  const c = document.createElement("canvas");
  c.width = THUMB_W;
  c.height = THUMB_H;
  drawWork(c.getContext("2d"), 0, 0, THUMB_W, THUMB_H, state);
  return c.toDataURL("image/jpeg", 0.82);
}

export function createCard(work, index, opts = {}) {
  const el = document.createElement("div");
  el.className = "card";
  el.dataset.id = work.id;
  el.draggable = true;
  el.innerHTML =
    '<span class="num">' + (index + 1) + "</span>" +
    (opts.deletable ? '<button class="del" title="删除">×</button>' : "") +
    '<img src="' + makeThumb(work) + '" alt="">' +
    '<div class="cap"><span>' + escapeHtml(work.authorName || (work.from === "teacher" ? "教师" : "学生")) +
    "</span><span>" + (work.from === "teacher" ? "教师" : "学生") + "</span></div>";

  el.addEventListener("dragstart", (ev) => {
    ev.dataTransfer.setData("text/work-id", work.id);
    ev.dataTransfer.effectAllowed = "copy";
  });
  return el;
}

export function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}
