// =============================================================
// ピンチイン・ピンチアウトによる拡大・縮小（全テスト共通）
//
// カメラの位置は動かさず、画面の一部を大きく映す（虫めがねと同じ）。
// そのため、目の高さによる見え方のずれなどは、拡大しても変わらない。
//
// ・2本の指を広げる／せばめる … 拡大・縮小（そのまま動かすと、見る場所も動く）
// ・拡大中に、何もないところを1本の指でなぞる … 見る場所を動かす
// ・マウスでは、ホイールで拡大・縮小
//
// 器具を2本の指で同時に操作すること（ガス調節ねじを押さえて空気調節ねじを回すなど）と
// 区別するため、器具に触れている指はピンチに使わない。ただし、2本の指がほぼ同時に
// 置かれて、片方が何もないところにあるか、同じ器具の上にあるときはピンチとみなす。
//
// 位置は、拡大していないときの画面の左上を (0,0)、右下を (1,1) とした割合で表す。
// =============================================================
const SAME_TIME = 350; // ほぼ同時とみなす時間（ミリ秒）
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export class PinchZoom {
  /**
   * @param {Element} el 操作を受けとる要素
   * @param {object} o
   * @param {number} [o.max] 最大の倍率
   * @param {boolean} [o.pan] 1本の指で見る場所を動かせるか
   * @param {() => void} o.onChange 表示を直す
   * @param {(s: number) => void} [o.onEnd] 操作が終わったとき（記録用）
   * @param {(pointerId: number) => void} [o.cancel] ピンチになったので、その指の器具の操作をやめる
   */
  constructor(el, { max = 6, pan = true, onChange, onEnd = () => {}, cancel = () => {} }) {
    Object.assign(this, { el, max, canPan: pan, onChange, onEnd, cancel });
    this.s = 1; this.ox = 0; this.oy = 0;
    this.ptrs = new Map();
    this.pinch = null; this.panId = null; this.anim = 0;
    el.addEventListener("pointermove", (e) => this.#move(e));
    // 部品が消えても指の記録が残らないよう、window で受ける
    for (const t of ["pointerup", "pointercancel"]) window.addEventListener(t, (e) => this.#up(e));
    el.addEventListener("wheel", (e) => {
      e.preventDefault();
      this.#stopAnim();
      const f = this.#frac(e.clientX, e.clientY);
      this.#zoomAt(this.toBase(f), f, this.s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)));
      clearTimeout(this.wheelTimer);
      this.wheelTimer = setTimeout(() => this.onEnd(this.s), 400);
    }, { passive: false });
    this.btn = document.createElement("button");
    this.btn.type = "button";
    this.btn.className = "pz-reset";
    this.btn.textContent = "全体にもどす";
    this.btn.hidden = true;
    this.btn.addEventListener("click", () => this.animateTo([0.5, 0.5], 1));
    el.parentElement.append(this.btn);
  }

  #frac(x, y) {
    const r = this.el.getBoundingClientRect();
    return [(x - r.left) / r.width, (y - r.top) / r.height];
  }
  /** 画面の位置（割合）→ 拡大していないときの位置 */
  toBase([x, y]) { return [this.ox + x / this.s, this.oy + y / this.s]; }

  /** 拡大していないときの位置 b が、画面の位置 f に来るようにする */
  #zoomAt(b, f, s) {
    this.s = clamp(s, 1, this.max);
    if (this.s < 1.03) this.s = 1;
    this.ox = b[0] - f[0] / this.s;
    this.oy = b[1] - f[1] / this.s;
    this.#changed();
  }
  #changed() {
    const lim = 1 - 1 / this.s;
    this.ox = clamp(this.ox, 0, lim);
    this.oy = clamp(this.oy, 0, lim);
    this.btn.hidden = this.s === 1;
    this.onChange();
  }

  /**
   * 指が置かれたとき、ページ側から呼ぶ。
   * @param {string|null} kind 触れた器具（何もないところなら null）
   * @returns {boolean} ピンチになったら true（ページ側は、この指では何もしない）
   */
  down(e, kind) {
    this.#stopAnim();
    const p = { x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, kind, t: performance.now() };
    if (!this.pinch) {
      for (const [id, q] of this.ptrs) {
        const soon = p.t - q.t < SAME_TIME && Math.hypot(q.x - q.x0, q.y - q.y0) < 12;
        if (!(kind == null && q.kind == null) && !((kind == null || q.kind == null || kind === q.kind) && soon)) continue;
        this.ptrs.set(e.pointerId, p);
        this.cancel(id);
        this.panId = null;
        this.#capture(id); this.#capture(e.pointerId);
        const g = this.#pair(q, p);
        this.pinch = { a: id, b: e.pointerId, d: g.d, s: this.s, base: this.toBase(g.f) };
        return true;
      }
      if (kind == null && this.canPan && this.s > 1 && this.ptrs.size === 0) {
        this.panId = e.pointerId;
        this.#capture(e.pointerId);
      }
    }
    this.ptrs.set(e.pointerId, p);
    return false;
  }
  #capture(id) { try { this.el.setPointerCapture(id); } catch { /* 取り込めなくても続ける */ } }
  #pair(p, q) {
    return { d: Math.max(20, Math.hypot(p.x - q.x, p.y - q.y)), f: this.#frac((p.x + q.x) / 2, (p.y + q.y) / 2) };
  }

  #move(e) {
    const p = this.ptrs.get(e.pointerId);
    if (!p) return;
    const dx = e.clientX - p.x, dy = e.clientY - p.y;
    p.x = e.clientX; p.y = e.clientY;
    const g = this.pinch;
    if (g && (e.pointerId === g.a || e.pointerId === g.b)) {
      const n = this.#pair(this.ptrs.get(g.a), this.ptrs.get(g.b));
      this.#zoomAt(g.base, n.f, g.s * n.d / g.d);
    } else if (this.panId === e.pointerId) {
      const r = this.el.getBoundingClientRect();
      this.ox -= dx / r.width / this.s;
      this.oy -= dy / r.height / this.s;
      this.#changed();
    }
  }
  #up(e) {
    if (!this.ptrs.delete(e.pointerId)) return;
    if (this.panId === e.pointerId) { this.panId = null; this.onEnd(this.s); }
    const g = this.pinch;
    if (g && (e.pointerId === g.a || e.pointerId === g.b)) {
      this.pinch = null;
      // 残った指で、続けて器具や見る場所が動かないようにする
      this.ptrs.delete(g.a); this.ptrs.delete(g.b);
      this.onEnd(this.s);
    }
  }

  /** 見ているものが画面の中で動いたとき、いっしょに動かす（割合） */
  follow(dx, dy) {
    if (this.s === 1) return;
    this.ox += dx; this.oy += dy;
    const lim = 1 - 1 / this.s;
    this.ox = clamp(this.ox, 0, lim);
    this.oy = clamp(this.oy, 0, lim);
    if (this.pinch) { this.pinch.base[0] += dx; this.pinch.base[1] += dy; }
  }

  /** 位置 b を中央にして、倍率 s までなめらかに動かす */
  animateTo(b, s) {
    this.#stopAnim();
    const s0 = this.s, c0 = this.toBase([0.5, 0.5]), t0 = performance.now();
    const step = () => {
      const k = Math.min(1, (performance.now() - t0) / 300), u = k * k * (3 - 2 * k);
      const z = s0 * (s / s0) ** u;
      // 倍率の変わり方に合わせて、中心も動かす
      const w = s === s0 ? u : (1 / z - 1 / s0) / (1 / s - 1 / s0);
      this.#zoomAt([c0[0] + (b[0] - c0[0]) * w, c0[1] + (b[1] - c0[1]) * w], [0.5, 0.5], z);
      if (k < 1) this.anim = requestAnimationFrame(step);
      else { this.anim = 0; this.onEnd(this.s); }
    };
    step();
  }
  #stopAnim() { cancelAnimationFrame(this.anim); this.anim = 0; }

  /** 拡大をやめる（課題が変わったとき） */
  reset() {
    this.#stopAnim();
    this.ptrs.clear(); this.pinch = null; this.panId = null;
    this.s = 1; this.ox = this.oy = 0;
    this.#changed();
  }

  /** three.js のカメラに反映する */
  apply(camera, w, h) {
    if (this.s === 1) camera.clearViewOffset();
    else camera.setViewOffset(w, h, this.ox * w, this.oy * h, w / this.s, h / this.s);
    camera.updateProjectionMatrix();
  }
}

/** 図の上でのピンチ：広げたら onOut、せばめたら onIn を呼ぶ */
export function onPinch(el, { onOut = () => {}, onIn = () => {} }) {
  const pts = new Map();
  let d0 = 0;
  const dist = () => { const [a, b] = [...pts.values()]; return Math.hypot(a[0] - b[0], a[1] - b[1]); };
  el.style.touchAction = "none";
  el.addEventListener("pointerdown", (e) => {
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    try { el.setPointerCapture(e.pointerId); } catch { /* 続ける */ }
    if (pts.size === 2) d0 = Math.max(20, dist());
  });
  el.addEventListener("pointermove", (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, [e.clientX, e.clientY]);
    if (pts.size !== 2 || !d0) return;
    const k = dist() / d0;
    if (k > 1.25) { d0 = 0; pts.clear(); onOut(); } else if (k < 0.8) { d0 = 0; pts.clear(); onIn(); }
  });
  for (const t of ["pointerup", "pointercancel"]) el.addEventListener(t, (e) => { pts.delete(e.pointerId); d0 = 0; });
}
