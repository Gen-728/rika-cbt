// =============================================================
// 電気回路テスト：画面と操作
// URL: tests/circuit/index.html?sid=2-3-15&tasks=series,parallel,...
// =============================================================
import { Session, pendingCount, retrySend, lastSendError, checkCode, setCode } from "../../js/logger.js";
import { sid, MODE, PRACTICE, pickTasks, backUrl, answerButton, bindAnswer, practiceResult, practiceEnd } from "../../js/page.js";
import { PinchZoom, onPinch } from "../../js/pinch.js";
import { simulate, RANGES } from "./sim.js";
import { GEOM, renderPart, renderTerminals, termXY, wireGeom, meterFace } from "./parts.js";
import { TASKS, TASK_ORDER } from "./tasks.js";

const taskKeys = pickTasks(TASK_ORDER);

const svg = document.getElementById("board");
const layer = document.getElementById("layer");
const panel = document.getElementById("panel");
const toastEl = document.getElementById("toast");
const modalEl = document.getElementById("modal");

// 器具を最初に置く場所（シャッフルして使う）
const SLOTS = [[190, 170], [500, 150], [810, 170], [190, 460], [500, 470], [810, 460]];
const WIRE_COLORS = ["#d32f2f", "#212121"];
const BOARD = { x0: 110, x1: 890, y0: 110, y1: 540 };

let ti = 0;           // 何番目の課題か
let task, session;    // 現在の課題と記録
let st;               // 課題の状態

// ------------------------------------------------------------
// 拡大・縮小（ピンチ）：SVG の見える範囲（viewBox）を変える
// ------------------------------------------------------------
const FULL = { x: 60, y: 40, w: 880, h: 560 }; // 必ず見せる範囲
const pz = new PinchZoom(svg, {
  max: 4,
  onChange: applyZoom,
  onEnd: (z) => session?.log("camera", "board", { zoom: Math.round(z * 10) / 10 }),
  cancel: cancelDrag,
});
function applyZoom() {
  const cw = svg.clientWidth, ch = svg.clientHeight;
  if (!cw || !ch) return;
  const k = Math.max(FULL.w / cw, FULL.h / ch), w = cw * k, h = ch * k;
  const x = FULL.x + (FULL.w - w) / 2, y = FULL.y + (FULL.h - h) / 2;
  svg.setAttribute("viewBox", `${x + pz.ox * w} ${y + pz.oy * h} ${w / pz.s} ${h / pz.s}`);
}
new ResizeObserver(() => applyZoom()).observe(svg);

/** ピンチになったので、その指でしていた操作をなかったことにする */
function cancelDrag(id) {
  const d = st.drag;
  if (!d || d.id !== id) return;
  if (d.mode === "part") [d.part.x, d.part.y] = d.from;
  st.drag = null;
  render();
}

// ------------------------------------------------------------
// 課題の準備
// ------------------------------------------------------------
function setupTask() {
  const key = taskKeys[ti];
  task = TASKS[key];
  const voltage = task.voltage();
  const slots = shuffle(SLOTS.slice());
  const count = {};
  const parts = task.parts.map((type, i) => {
    count[type] = (count[type] || 0) + 1;
    const multi = task.parts.filter((t) => t === type).length > 1;
    const [x, y] = slots[i];
    return {
      id: multi ? `${type}${count[type]}` : type,
      type, x, y,
      ...(type === "switch" ? { closed: false } : {}),
      ...(type === "battery" ? { voltage } : {}),
    };
  });
  st = {
    key, voltage, parts, wires: [], wireSeq: 0,
    pending: null, selectedWire: null, drag: null,
    flags: {}, liveWarned: false, answer: "",
  };
  session = new Session({ studentId: sid, testId: `circuit-${key}`, mode: MODE });
  session.log("start", "task", { voltage, layout: parts.map(({ id, x, y }) => ({ id, x, y })) });
  pz.reset();
  renderPanel();
  render();
}

function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

const partById = (id) => st.parts.find((p) => p.id === id);
const termPoint = (term) => {
  const [pid, name] = term.split(".");
  return termXY(partById(pid), name);
};
const isLive = (sim) => {
  const b = st.parts.find((p) => p.type === "battery");
  return Math.abs(sim.comps[b.id].I) > 0.01;
};

// ------------------------------------------------------------
// 描画
// ------------------------------------------------------------
function render() {
  const sim = simulate(st.parts, st.wires);
  st.sim = sim;
  detectEvents(sim);

  const partsSvg = st.parts.map((p) =>
    renderPart(p, sim.comps[p.id], { hot: sim.short && p.type === "battery" })).join("");

  const wiresSvg = st.wires.map((w) => {
    const [x1, y1] = termPoint(w.a), [x2, y2] = termPoint(w.b);
    const g = wireGeom(x1, y1, x2, y2);
    const sel = st.selectedWire === w.id;
    return `<g data-wire="${w.id}">
      <path d="${g.d}" fill="none" stroke="transparent" stroke-width="24"/>
      ${sel ? `<path d="${g.d}" fill="none" stroke="#90caf9" stroke-width="14" stroke-linecap="round"/>` : ""}
      <path d="${g.d}" fill="none" stroke="${w.color}" stroke-width="6" stroke-linecap="round"/>
    </g>${sel ? `<g data-delwire="${w.id}" class="term">
      <circle cx="${g.mid[0]}" cy="${g.mid[1]}" r="20" fill="#c62828" stroke="#fff" stroke-width="3"/>
      <text x="${g.mid[0]}" y="${g.mid[1] + 7}" font-size="22" font-weight="700" fill="#fff" text-anchor="middle">×</text></g>` : ""}`;
  }).join("");

  const termsSvg = st.parts.map((p) => renderTerminals(p, st.pending)).join("");

  let temp = "";
  if (st.drag && st.drag.mode === "wire" && st.drag.moved) {
    const [x1, y1] = termPoint(st.drag.term);
    const g = wireGeom(x1, y1, st.drag.pt.x, st.drag.pt.y);
    temp = `<path d="${g.d}" fill="none" stroke="#1f6feb" stroke-width="5" stroke-dasharray="10 6" pointer-events="none"/>`;
  }

  layer.innerHTML = partsSvg + wiresSvg + termsSvg + temp;
  updateMeterBox(sim);
}

function updateMeterBox(sim) {
  const box = document.getElementById("meterFace");
  if (!box) return;
  const m = st.parts.find((p) => p.type === "ammeter" || p.type === "voltmeter");
  const c = sim.comps[m.id];
  const frac = c.activeTerm ? c.reading / RANGES[c.activeTerm] : 0;
  box.innerHTML = meterFace(m.type, frac);
}

// ------------------------------------------------------------
// 回路の状態変化を記録（ショート・針の振り切れ・逆振れ）
// ------------------------------------------------------------
function detectEvents(sim) {
  const f = st.flags;
  edge("short", sim.short,
    () => { session.log("short_start", "battery"); toast("電池が熱くなっています！"); },
    () => session.log("short_end", "battery"));

  for (const p of st.parts) {
    if (p.type !== "ammeter" && p.type !== "voltmeter") continue;
    const c = sim.comps[p.id];
    const range = c.activeTerm ? RANGES[c.activeTerm] : Infinity;
    edge(`${p.id}_over`, c.activeTerm && c.reading > range * 1.05,
      () => { session.log("meter_over", p.id, { term: c.activeTerm, value: c.reading }) },
      () => session.log("meter_over_end", p.id));
    edge(`${p.id}_rev`, c.activeTerm && c.reading < -range * 0.02,
      () => { session.log("meter_reverse", p.id, { term: c.activeTerm }) },
      () => session.log("meter_reverse_end", p.id));
  }

  function edge(key, now, onStart, onEnd) {
    if (now && !f[key]) { f[key] = true; onStart(); }
    else if (!now && f[key]) { f[key] = false; onEnd(); }
  }
}

// ------------------------------------------------------------
// 導線・スイッチの操作
// ------------------------------------------------------------
function changeCircuit(action, apply, detail) {
  const before = isLive(simulate(st.parts, st.wires));
  apply();
  const after = isLive(simulate(st.parts, st.wires));
  const live = before || after;
  session.log(action, `${detail.a}~${detail.b}`, { ...detail, live });
}

function addWire(a, b) {
  if (a === b) return;
  if (st.wires.some((w) => (w.a === a && w.b === b) || (w.a === b && w.b === a))) return;
  const w = { id: ++st.wireSeq, a, b, color: WIRE_COLORS[st.wireSeq % 2] };
  changeCircuit("wire_add", () => st.wires.push(w), { a, b });
}

function removeWire(id) {
  const w = st.wires.find((x) => x.id === id);
  if (!w) return;
  changeCircuit("wire_remove", () => { st.wires = st.wires.filter((x) => x.id !== id); }, { a: w.a, b: w.b });
  st.selectedWire = null;
}

function toggleSwitch(p) {
  p.closed = !p.closed;
  session.log("switch_toggle", p.id, { closed: p.closed });
}

// ------------------------------------------------------------
// タッチ・マウス操作
//   端子から端子へドラッグ → 導線をつなぐ
//   端子をタップ → もう一方の端子をタップ → 導線をつなぐ
//   導線をタップ → × で取りはずす
//   器具をドラッグ → 移動 ／ スイッチをタップ → 入・切
// ------------------------------------------------------------
function svgPoint(e) {
  const pt = svg.createSVGPoint();
  pt.x = e.clientX; pt.y = e.clientY;
  return pt.matrixTransform(svg.getScreenCTM().inverse());
}

function nearestTerm(pt, maxD = 34) {
  let best = null, bd = maxD;
  for (const p of st.parts) {
    for (const nm of Object.keys(GEOM[p.type].terms)) {
      const [x, y] = termXY(p, nm);
      const d = Math.hypot(x - pt.x, y - pt.y);
      if (d < bd) { bd = d; best = `${p.id}.${nm}`; }
    }
  }
  return best;
}

svg.addEventListener("pointerdown", (e) => {
  const del = e.target.closest("[data-delwire]");
  const term = e.target.closest("[data-term]");
  const wire = e.target.closest("[data-wire]");
  const part = e.target.closest("[data-part]");
  const kind = term?.dataset.term || part?.dataset.part || (wire || del ? "wire" : null);
  if (pz.down(e, kind) || st.drag || !e.isPrimary) return;
  const pt = svgPoint(e);

  if (del) { removeWire(+del.dataset.delwire); render(); return; }
  if (term) {
    st.drag = { id: e.pointerId, mode: "wire", term: term.dataset.term, start: pt, pt, moved: false };
  } else if (wire) {
    const id = +wire.dataset.wire;
    st.selectedWire = st.selectedWire === id ? null : id;
    st.pending = null;
    render();
    return;
  } else if (part) {
    const p = partById(part.dataset.part);
    st.drag = { id: e.pointerId, mode: "part", part: p, start: pt, from: [p.x, p.y], off: [pt.x - p.x, pt.y - p.y], moved: false };
  } else {
    st.pending = null; st.selectedWire = null;
    render();
    return;
  }
  svg.setPointerCapture(e.pointerId);
});

svg.addEventListener("pointermove", (e) => {
  const d = st.drag;
  if (!d || d.id !== e.pointerId) return;
  const pt = svgPoint(e);
  if (Math.hypot(pt.x - d.start.x, pt.y - d.start.y) > 8) d.moved = true;
  if (d.mode === "wire") { d.pt = pt; if (d.moved) render(); }
  if (d.mode === "part" && d.moved) {
    d.part.x = Math.round(Math.max(BOARD.x0, Math.min(BOARD.x1, pt.x - d.off[0])));
    d.part.y = Math.round(Math.max(BOARD.y0, Math.min(BOARD.y1, pt.y - d.off[1])));
    render();
  }
});

function endDrag(e) {
  const d = st.drag;
  if (!d || d.id !== e.pointerId) return;
  st.drag = null;
  const pt = svgPoint(e);
  if (d.mode === "wire") {
    if (d.moved) {
      const end = nearestTerm(pt);
      if (end && end !== d.term) addWire(d.term, end);
      st.pending = null;
    } else if (st.pending && st.pending !== d.term) {
      addWire(st.pending, d.term);
      st.pending = null;
    } else {
      st.pending = st.pending === d.term ? null : d.term;
    }
    st.selectedWire = null;
  } else if (d.mode === "part") {
    if (d.moved) {
      session.log("part_move", d.part.id, { from: d.from, to: [d.part.x, d.part.y] });
    } else if (d.part.type === "switch") {
      toggleSwitch(d.part);
    }
    st.pending = null;
  }
  render();
}
svg.addEventListener("pointerup", endDrag);
svg.addEventListener("pointercancel", endDrag);

// ------------------------------------------------------------
// 左のパネル
// ------------------------------------------------------------
function renderPanel() {
  document.getElementById("taskNo").textContent = `課題 ${ti + 1} / ${taskKeys.length}　${task.title}`;
  const hasMeter = !!task.answer;
  panel.innerHTML = `
    <h2>${task.title}</h2>
    <p class="instruction">${task.instruction}</p>
    <p class="howto">端子から端子へ<b>なぞる</b>（または端子を2つ<b>タップ</b>）と導線がつながります。導線をタップすると取りはずせます。器具はドラッグで動かせます。2本の指を<b>広げる</b>と大きく、<b>せばめる</b>と小さくなります。</p>
    ${hasMeter ? `
      <div class="meterbox">
        <svg viewBox="0 0 200 125" id="meterFace"></svg>
        <p class="note">目盛りの上で指を<b>広げる</b>（またはタップする）と、大きく見られます。</p>
      </div>
      <div class="answer">
        <label>${task.answer.label}
          <input id="answer" inputmode="decimal" autocomplete="off"> ${task.answer.unit}
        </label>
      </div>` : ""}
    <div class="btns">
      <div class="btnrow">
        <button type="button" id="resetBtn">やり直す</button>
      </div>
      ${answerButton()}
      <button type="button" id="doneBtn" class="primary">できた</button>
    </div>`;

  if (hasMeter) {
    const inp = document.getElementById("answer");
    inp.addEventListener("input", () => { st.answer = inp.value; });
    inp.addEventListener("change", () => session.log("answer_input", "answer", { value: inp.value }));
    const face = document.getElementById("meterFace");
    face.addEventListener("click", showZoom);
    onPinch(face, { onOut: showZoom });
  }
  document.getElementById("resetBtn").addEventListener("click", resetWires);
  document.getElementById("doneBtn").addEventListener("click", submit);
  bindAnswer(modal, "circuit", st.key, answerCtx);
}

async function showZoom() {
  if (!modalEl.hidden) return;
  session.log("zoom", "meter");
  const m = st.parts.find((p) => p.type === "ammeter" || p.type === "voltmeter");
  const c = st.sim.comps[m.id];
  const frac = c.activeTerm ? c.reading / RANGES[c.activeTerm] : 0;
  const closed = modal(`<svg viewBox="0 0 200 125" class="bigface">${meterFace(m.type, frac)}</svg>`,
    [{ label: "とじる", cls: "primary" }]);
  onPinch(modalEl.querySelector(".bigface"), { onIn: () => modalEl.querySelector("button[data-i]").click() });
  await closed;
}

async function resetWires() {
  const i = await modal("<p>導線をすべて取りはずして、やり直しますか？</p>",
    [{ label: "やめる" }, { label: "やり直す", cls: "primary" }]);
  if (i !== 1) return;
  session.log("reset", "wires", { wires: st.wires.length });
  st.wires = [];
  st.parts.forEach((p) => { if (p.type === "switch") p.closed = false; });
  st.pending = null; st.selectedWire = null;
  render();
}

/** 練習で見せる、答えの値。正しくつないだ回路を計算して求める */
function answerCtx() {
  if (!task.answer) return {};
  const am = st.key === "ammeter", term = am ? "m500" : st.voltage > 3 ? "v15" : "v3";
  const parts = st.parts.map((p) => ({ ...p, closed: true }));
  const id = Object.fromEntries(parts.map((p) => [p.type, p.id]));
  const loop = am
    ? [["battery.plus", "ammeter.plus"], [`ammeter.${term}`, "bulb.a"], ["bulb.b", "switch.a"], ["switch.b", "battery.minus"]]
    : [["battery.plus", "bulb.a"], ["bulb.b", "switch.a"], ["switch.b", "battery.minus"], ["voltmeter.plus", "bulb.a"], [`voltmeter.${term}`, "bulb.b"]];
  const at = (t) => { const [type, n] = t.split("."); return `${id[type]}.${n}`; };
  const c = simulate(parts, loop.map(([a, b]) => ({ a: at(a), b: at(b) }))).comps[id[st.key]];
  return am ? { value: Math.round(c.reading * 1000) } : { value: c.reading.toFixed(1), range: `${RANGES[term]}V` };
}

// ------------------------------------------------------------
// 提出と採点
// ------------------------------------------------------------
async function submit() {
  if (task.answer && !String(st.answer).trim()) {
    await modal(`<p>${task.answer.label}を入力してから「できた」を押しましょう。</p>`, [{ label: "OK", cls: "primary" }]);
    return;
  }
  if (!PRACTICE) {
    const i = await modal("<p>この回路で提出しますか？<br>提出すると、この課題には戻れません。</p>",
      [{ label: "もどる" }, { label: "提出する", cls: "primary" }]);
    if (i !== 1) return;
  }

  const criteria = task.grade({
    parts: st.parts, wires: st.wires, voltage: st.voltage, answer: st.answer, log: session.events,
  });
  const score = criteria.filter((c) => c.passed).length;
  session.log("submit", "task", {
    answer: st.answer,
    netlist: {
      parts: st.parts.map(({ id, type, x, y, closed, voltage }) => ({ id, type, x, y, closed, voltage })),
      wires: st.wires.map(({ a, b }) => ({ a, b })),
    },
  });
  session.finish({ score, maxScore: criteria.length, criteria });
  if (PRACTICE && await practiceResult(modal, "circuit", st.key, criteria, answerCtx(), ti === taskKeys.length - 1)) { setupTask(); return; }
  ti++;
  if (ti < taskKeys.length) setupTask(); else showEnd();
}

function showEnd() {
  document.getElementById("taskNo").textContent = "おわり";
  layer.innerHTML = "";
  const summary = "<p>先生の指示を待ちましょう。</p>";
  if (PRACTICE) { practiceEnd(panel); return; }
  panel.innerHTML = `
    <h2>おつかれさまでした</h2>
    <div>${summary}</div>
    <p class="note" id="sendState"></p>
    <div id="recode" hidden>
      <label>受付コード <input id="recodeInput" inputmode="numeric" maxlength="6" size="8"></label>
      <button type="button" id="recodeBtn">送信する</button>
    </div>
    <div class="btns"><a href="${backUrl()}"><button type="button" style="width:100%">はじめにもどる</button></a></div>`;

  const state = document.getElementById("sendState");
  const recode = document.getElementById("recode");
  const show = () => {
    const n = pendingCount();
    const e = lastSendError();
    recode.hidden = !(n && (e === "bad_code" || e === "closed"));
    if (!n) state.textContent = "結果は送信されました。";
    else if (e === "bad_code") state.textContent = "受付コードがちがうため、結果を送信できていません。正しいコードを入れてください。";
    else if (e === "closed") state.textContent = "受付時間外のため、結果を送信できていません。先生に知らせてください。";
    else state.textContent = `結果を送信中です（残り ${n} 件）。この画面を閉じないでください。`;
  };
  document.getElementById("recodeBtn").addEventListener("click", async () => {
    const code = document.getElementById("recodeInput").value.trim();
    const r = await checkCode(code);
    if (r === "ok" || r === "offline") { setCode(code); state.textContent = "送信中…"; await retrySend(); }
    else state.textContent = r === "closed" ? "今は受付をしていません。先生に知らせてください。" : "受付コードがちがいます。";
    if (r === "ok" || r === "offline") show();
  });
  show();
  retrySend().then(show);
  const timer = setInterval(() => { show(); if (!pendingCount()) clearInterval(timer); }, 2000);
}

// ------------------------------------------------------------
// 小さな部品
// ------------------------------------------------------------
let toastTimer;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 4000);
}

function modal(html, buttons) {
  return new Promise((resolve) => {
    modalEl.innerHTML = `<div class="modal-card">${html}<div class="modal-btns">${buttons.map((b, i) =>
      `<button type="button" data-i="${i}" class="${b.cls || ""}">${b.label}</button>`).join("")}</div></div>`;
    modalEl.hidden = false;
    modalEl.onclick = (e) => {
      const b = e.target.closest("button[data-i]");
      if (!b) return;
      modalEl.hidden = true;
      resolve(+b.dataset.i);
    };
  });
}

setupTask();
