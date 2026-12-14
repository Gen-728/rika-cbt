// =============================================================
// 電気回路テスト：画面と操作
// URL: tests/circuit/index.html?sid=2-3-15&mode=practice|test&tasks=series,parallel,...
// =============================================================
import { Session, pendingCount, retrySend, lastSendError, checkCode, setCode } from "../../js/logger.js";
import { simulate, RANGES } from "./sim.js";
import { GEOM, renderPart, renderTerminals, termXY, wireGeom, meterFace } from "./parts.js";
import { TASKS, TASK_ORDER } from "./tasks.js";

const params = new URLSearchParams(location.search);
const sid = params.get("sid") || "0-0-0";
const mode = params.get("mode") === "test" ? "test" : "practice";
const practice = mode === "practice";
const taskKeys = (params.get("tasks") || TASK_ORDER.join(","))
  .split(",").filter((k) => TASKS[k]);

const svg = document.getElementById("board");
const layer = document.getElementById("layer");
const panel = document.getElementById("panel");
const toastEl = document.getElementById("toast");
const modalEl = document.getElementById("modal");

document.getElementById("who").textContent = `${sid}　${practice ? "練習" : "本番"}`;

// 器具を最初に置く場所（シャッフルして使う）
const SLOTS = [[190, 170], [500, 150], [810, 170], [190, 460], [500, 470], [810, 460]];
const WIRE_COLORS = ["#d32f2f", "#212121"];
const BOARD = { x0: 110, x1: 890, y0: 110, y1: 540 };

let ti = 0;           // 何番目の課題か
let task, session;    // 現在の課題と記録
let st;               // 課題の状態
const results = [];   // 練習モードの結果表示用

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
  session = new Session({ studentId: sid, testId: `circuit-${key}`, mode });
  session.log("start", "task", { voltage, layout: parts.map(({ id, x, y }) => ({ id, x, y })) });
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
    renderPart(p, sim.comps[p.id], { hot: sim.short && p.type === "battery", practice })).join("");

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
    () => { session.log("short_start", "battery"); toast("ショートしています！ すぐにスイッチを切るか、導線をはずそう。", true); },
    () => session.log("short_end", "battery"));

  for (const p of st.parts) {
    if (p.type !== "ammeter" && p.type !== "voltmeter") continue;
    const c = sim.comps[p.id];
    const range = c.activeTerm ? RANGES[c.activeTerm] : Infinity;
    edge(`${p.id}_over`, c.activeTerm && c.reading > range * 1.05,
      () => { session.log("meter_over", p.id, { term: c.activeTerm, value: c.reading }); toast("針が振り切れています！ つなぎ方や −端子を確かめよう。"); },
      () => session.log("meter_over_end", p.id));
    edge(`${p.id}_rev`, c.activeTerm && c.reading < -range * 0.02,
      () => { session.log("meter_reverse", p.id, { term: c.activeTerm }); toast("針が逆向きに振れています。+端子のつなぎ方を確かめよう。"); },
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
  if (live && practice && !st.liveWarned && action !== "switch_toggle") {
    st.liveWarned = true;
    toast("配線をつなぎかえるときは、スイッチを切ってからにしよう。");
  }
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
  if (st.drag || !e.isPrimary) return;
  const pt = svgPoint(e);
  const del = e.target.closest("[data-delwire]");
  const term = e.target.closest("[data-term]");
  const wire = e.target.closest("[data-wire]");
  const part = e.target.closest("[data-part]");

  if (del) { removeWire(+del.dataset.delwire); render(); return; }
  if (term) {
    st.drag = { mode: "wire", term: term.dataset.term, start: pt, pt, moved: false };
  } else if (wire) {
    const id = +wire.dataset.wire;
    st.selectedWire = st.selectedWire === id ? null : id;
    st.pending = null;
    render();
    return;
  } else if (part) {
    const p = partById(part.dataset.part);
    st.drag = { mode: "part", part: p, start: pt, from: [p.x, p.y], off: [pt.x - p.x, pt.y - p.y], moved: false };
  } else {
    st.pending = null; st.selectedWire = null;
    render();
    return;
  }
  svg.setPointerCapture(e.pointerId);
});

svg.addEventListener("pointermove", (e) => {
  const d = st.drag;
  if (!d) return;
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
  if (!d) return;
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
    <p class="howto">端子から端子へ<b>なぞる</b>（または端子を2つ<b>タップ</b>）と導線がつながります。導線をタップすると取りはずせます。器具はドラッグで動かせます。</p>
    ${hasMeter ? `
      <div class="meterbox">
        <svg viewBox="0 0 200 125" id="meterFace"></svg>
        <button type="button" class="zoom" id="zoomBtn">目盛りを拡大して見る</button>
      </div>
      <div class="answer">
        <label>${task.answer.label}
          <input id="answer" inputmode="decimal" autocomplete="off"> ${task.answer.unit}
        </label>
      </div>` : ""}
    <div class="btns">
      <div class="btnrow">
        ${practice ? `<button type="button" id="hintBtn">ヒント</button>` : ""}
        <button type="button" id="resetBtn">やり直す</button>
      </div>
      <button type="button" id="doneBtn" class="primary">できた</button>
    </div>`;

  if (hasMeter) {
    const inp = document.getElementById("answer");
    inp.addEventListener("input", () => { st.answer = inp.value; });
    inp.addEventListener("change", () => session.log("answer_input", "answer", { value: inp.value }));
    document.getElementById("zoomBtn").addEventListener("click", showZoom);
  }
  if (practice) document.getElementById("hintBtn").addEventListener("click", showHint);
  document.getElementById("resetBtn").addEventListener("click", resetWires);
  document.getElementById("doneBtn").addEventListener("click", submit);
}

async function showHint() {
  session.log("hint", "task");
  await modal(`<h3>ヒント：${task.title}</h3>${task.diagram}<p>${task.tip}</p>
    <p class="note">回路をつなぎかえるときは、スイッチを切ってから行います。</p>`, [{ label: "とじる", cls: "primary" }]);
}

async function showZoom() {
  session.log("zoom", "meter");
  const m = st.parts.find((p) => p.type === "ammeter" || p.type === "voltmeter");
  const c = st.sim.comps[m.id];
  const frac = c.activeTerm ? c.reading / RANGES[c.activeTerm] : 0;
  await modal(`<svg viewBox="0 0 200 125" class="bigface">${meterFace(m.type, frac)}</svg>`,
    [{ label: "とじる", cls: "primary" }]);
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

// ------------------------------------------------------------
// 提出と採点
// ------------------------------------------------------------
async function submit() {
  if (task.answer && !String(st.answer).trim()) {
    await modal(`<p>${task.answer.label}を入力してから「できた」を押しましょう。</p>`, [{ label: "OK", cls: "primary" }]);
    return;
  }
  const i = await modal("<p>この回路で提出しますか？<br>提出すると、この課題には戻れません。</p>",
    [{ label: "もどる" }, { label: "提出する", cls: "primary" }]);
  if (i !== 1) return;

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
  results.push({ title: task.title, score, max: criteria.length, criteria });

  if (practice) {
    await modal(`<h3>${task.title}：${score} / ${criteria.length}</h3>${resultList(criteria)}`,
      [{ label: ti + 1 < taskKeys.length ? "次の課題へ" : "おわる", cls: "primary" }]);
  }
  ti++;
  if (ti < taskKeys.length) setupTask(); else showEnd();
}

const resultList = (criteria) => `<ul class="result">${criteria.map((c) =>
  `<li><span class="mark ${c.passed ? "ok" : "ng"}">${c.passed ? "○" : "×"}</span>${c.label}</li>`).join("")}</ul>`;

function showEnd() {
  document.getElementById("taskNo").textContent = "おわり";
  layer.innerHTML = "";
  const summary = practice
    ? results.map((r) => `<h3>${r.title}：${r.score} / ${r.max}</h3>${resultList(r.criteria)}`).join("")
    : "<p>おつかれさまでした。先生の指示を待ちましょう。</p>";
  panel.innerHTML = `
    <h2>おつかれさまでした</h2>
    <div>${summary}</div>
    <p class="note" id="sendState"></p>
    <div id="recode" hidden>
      <label>受付コード <input id="recodeInput" inputmode="numeric" maxlength="6" size="8"></label>
      <button type="button" id="recodeBtn">送信する</button>
    </div>
    <div class="btns"><a href="../../index.html"><button type="button" style="width:100%">はじめにもどる</button></a></div>`;

  const state = document.getElementById("sendState");
  const recode = document.getElementById("recode");
  const show = () => {
    if (!session.willSend) {
      state.textContent = "受付コードを入れていないので、練習の結果は先生に送られていません。";
      return;
    }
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
function toast(msg, always = false) {
  if (!practice && !always) return;   // 本番ではヒントを出さない
  if (!practice) msg = "電池が熱くなっています！";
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
