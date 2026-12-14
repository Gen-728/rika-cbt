/**
 * 電気回路テストの回路計算と採点（ブラウザと Google Apps Script の共通ファイル）
 *
 * - ブラウザ：<script src="grader.js"> で読み込み、CircuitGrader として使う
 * - GAS    ：このファイルの中身を「Grader.gs」として貼り付ける
 *             受け取った回路と操作ログから、サーバー側で採点し直す
 *
 * 同じファイルを使うので、端末とサーバーの採点結果は必ず一致する。
 * 一致しなければ、端末側で得点やデータが書き換えられた疑いがある。
 */
var CircuitGrader = (function () {
  // ===========================================================
  // 器具の定義
  // ===========================================================
  const TERMS = {
    battery: ["minus", "plus"],
    bulb: ["a", "b"],
    switch: ["a", "b"],
    ammeter: ["plus", "m50", "m500", "m5000"],
    voltmeter: ["plus", "v3", "v15", "v300"],
  };
  const RANGES = { m50: 0.05, m500: 0.5, m5000: 5, v3: 3, v15: 15, v300: 300 };
  const AMMETER_TERMS = ["m50", "m500", "m5000"];
  const VOLTMETER_TERMS = ["v3", "v15", "v300"];
  const RES = { battery: 0.1, bulb: 10, switchOn: 0.005, ammeter: 0.01, voltmeter: 1e6 };
  const SHORT_A = 2;

  /** 課題ごとに使う器具と、ありうる電池の電圧 */
  const TASK_PARTS = {
    series: ["battery", "bulb", "bulb", "switch"],
    parallel: ["battery", "bulb", "bulb", "switch"],
    ammeter: ["battery", "bulb", "switch", "ammeter"],
    voltmeter: ["battery", "bulb", "switch", "voltmeter"],
  };
  const VOLTAGES = {
    series: [3], parallel: [3], ammeter: [1.5, 3, 4.5], voltmeter: [1.5, 3, 4.5],
  };

  function wireCounts(wires) {
    const c = {};
    for (const w of wires) {
      c[w.a] = (c[w.a] || 0) + 1;
      c[w.b] = (c[w.b] || 0) + 1;
    }
    return c;
  }

  // ===========================================================
  // 回路計算（節点解析）
  // 導線でつながった端子を1つの節点にまとめ、器具を抵抗として解く
  // ===========================================================
  function simulate(parts, wires, opts) {
    opts = opts || {};
    const parent = {};
    const find = (x) => {
      while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
      return x;
    };
    for (const p of parts) for (const t of TERMS[p.type]) parent[p.id + "." + t] = p.id + "." + t;
    for (const w of wires) {
      if (!(w.a in parent) || !(w.b in parent)) continue;
      const ra = find(w.a), rb = find(w.b);
      if (ra !== rb) parent[ra] = rb;
    }
    const idx = {};
    let n = 0;
    for (const id in parent) { const r = find(id); if (!(r in idx)) idx[r] = n++; }
    const node = (term) => idx[find(term)];

    const G = [];
    for (let i = 0; i < n; i++) G.push(new Array(n).fill(0));
    const I = new Array(n).fill(0);
    const stamp = (a, b, g) => {
      const i = node(a), j = node(b);
      if (i === j) return;
      G[i][i] += g; G[j][j] += g; G[i][j] -= g; G[j][i] -= g;
    };
    const isClosed = (p) => (typeof opts.switchClosed === "boolean" ? opts.switchClosed : !!p.closed);
    const battery = parts.find((p) => p.type === "battery");

    for (const p of parts) {
      const t = (name) => p.id + "." + name;
      switch (p.type) {
        case "battery": {
          // 電池＝電流源と内部抵抗の並列（ノートンの等価回路）
          stamp(t("minus"), t("plus"), 1 / RES.battery);
          const s = p.voltage / RES.battery;
          I[node(t("plus"))] += s;
          I[node(t("minus"))] -= s;
          break;
        }
        case "bulb": stamp(t("a"), t("b"), 1 / RES.bulb); break;
        case "switch": if (isClosed(p)) stamp(t("a"), t("b"), 1 / RES.switchOn); break;
        case "ammeter": for (const m of AMMETER_TERMS) stamp(t("plus"), t(m), 1 / RES.ammeter); break;
        case "voltmeter": for (const m of VOLTMETER_TERMS) stamp(t("plus"), t(m), 1 / RES.voltmeter); break;
      }
    }
    for (let i = 0; i < n; i++) G[i][i] += 1e-9; // どこにもつながらない節点の対策

    const V = new Array(n).fill(0);
    if (battery) {
      const gnd = node(battery.id + ".minus");
      const keep = [];
      for (let i = 0; i < n; i++) if (i !== gnd) keep.push(i);
      const A = keep.map((i) => keep.map((j) => G[i][j]));
      const b = keep.map((i) => I[i]);
      const x = solve(A, b);
      keep.forEach((i, k) => { V[i] = x[k]; });
    }

    const v = (term) => V[node(term)];
    const wc = wireCounts(wires);
    const comps = {};
    for (const p of parts) {
      const t = (name) => p.id + "." + name;
      switch (p.type) {
        case "battery": {
          const vt = v(t("plus")) - v(t("minus"));
          comps[p.id] = { V: vt, I: (p.voltage - vt) / RES.battery };
          break;
        }
        case "bulb": {
          const vd = v(t("a")) - v(t("b"));
          comps[p.id] = { V: vd, I: vd / RES.bulb };
          break;
        }
        case "switch": comps[p.id] = { closed: isClosed(p) }; break;
        case "ammeter":
        case "voltmeter": {
          const list = p.type === "ammeter" ? AMMETER_TERMS : VOLTMETER_TERMS;
          const attached = list.filter((m) => wc[t(m)] > 0);
          const value = (m) => (p.type === "ammeter"
            ? (v(t("plus")) - v(t(m))) / RES.ammeter   // +端子から入る電流
            : v(t("plus")) - v(t(m)));                 // +端子側が高い電圧
          let activeTerm = null;
          if (attached.length === 1) activeTerm = attached[0];
          else if (attached.length > 1) {
            activeTerm = attached.reduce((a, b) => (Math.abs(value(a)) >= Math.abs(value(b)) ? a : b));
          }
          comps[p.id] = { attached: attached, activeTerm: activeTerm, reading: activeTerm ? value(activeTerm) : 0 };
          break;
        }
      }
    }
    const short = battery ? comps[battery.id].I > SHORT_A : false;
    return { comps: comps, short: short, node: node };
  }

  /** ガウスの消去法（部分ピボット選択） */
  function solve(A, b) {
    const n = b.length;
    for (let c = 0; c < n; c++) {
      let piv = c;
      for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
      let tmp = A[c]; A[c] = A[piv]; A[piv] = tmp;
      tmp = b[c]; b[c] = b[piv]; b[piv] = tmp;
      const d = A[c][c];
      if (Math.abs(d) < 1e-15) continue;
      for (let r = c + 1; r < n; r++) {
        const f = A[r][c] / d;
        if (f === 0) continue;
        for (let k = c; k < n; k++) A[r][k] -= f * A[c][k];
        b[r] -= f * b[c];
      }
    }
    const x = new Array(n).fill(0);
    for (let r = n - 1; r >= 0; r--) {
      let s = b[r];
      for (let k = r + 1; k < n; k++) s -= A[r][k] * x[k];
      x[r] = Math.abs(A[r][r]) < 1e-15 ? 0 : s / A[r][r];
    }
    return x;
  }

  // ===========================================================
  // 採点ルール
  // 「提出時の回路」と「操作ログ」の両方を使う
  // ===========================================================
  const crit = (id, label, passed) => ({ id: id, label: label, passed: !!passed });

  function safetyCriteria(ctx, on, meter) {
    const log = ctx.log;
    const shorted = on.short || log.some((e) => e.action === "short_start");
    const over = log.some((e) => e.action === "meter_over");
    const liveEdits = log.filter((e) => (e.action === "wire_add" || e.action === "wire_remove") && e.live).length;
    return [
      meter
        ? crit("safe_short", "ショートさせたり、針を振り切らせたりしなかった", !shorted && !over)
        : crit("safe_short", "ショートさせなかった", !shorted),
      crit("safe_switch", "スイッチを切った状態で配線した", liveEdits === 0),
    ];
  }

  function gradeTwoBulbs(ctx, kind) {
    const parts = ctx.parts, wires = ctx.wires, Vs = ctx.voltage;
    const on = simulate(parts, wires, { switchClosed: true });
    const off = simulate(parts, wires, { switchClosed: false });
    const bulbs = parts.filter((p) => p.type === "bulb").map((p) => p.id);
    const I = bulbs.map((id) => Math.abs(on.comps[id].I));
    const V = bulbs.map((id) => Math.abs(on.comps[id].V));
    const lit = !on.short && I.every((i) => i > 0.03);
    const shape = kind === "series"
      ? lit && Math.abs(I[0] - I[1]) < 0.05 * Math.max.apply(null, I) && V.every((v) => v < 0.75 * Vs)
      : lit && V.every((v) => v > 0.85 * Vs);
    const swCtrl = lit && bulbs.every((id) => Math.abs(off.comps[id].I) < 0.003);
    return [
      crit("lit", "豆電球が2個とも点く回路になっている", lit),
      crit(kind, kind === "series" ? "豆電球が直列につながっている" : "豆電球が並列につながっている", shape),
      crit("switch", "スイッチで2個とも同時に点けたり消したりできる", swCtrl),
    ].concat(safetyCriteria(ctx, on, false));
  }

  function gradeMeter(ctx, kind) {
    const parts = ctx.parts, wires = ctx.wires;
    const on = simulate(parts, wires, { switchClosed: true });
    const meter = parts.find((p) => p.type === kind);
    const bulb = parts.find((p) => p.type === "bulb");
    const m = on.comps[meter.id];
    const b = on.comps[bulb.id];
    const lit = !on.short && Math.abs(b.I) > 0.03;
    const one = m.attached.length === 1;
    const isAm = kind === "ammeter";

    // つなぎ方（電流計は直列、電圧計は並列）
    const connected = isAm
      ? lit && one && Math.abs(Math.abs(m.reading) - Math.abs(b.I)) < 0.05 * Math.abs(b.I)
      : lit && one && Math.abs(b.V) > 0.3 && Math.abs(Math.abs(m.reading) - Math.abs(b.V)) < 0.05;
    const polarity = connected && m.reading > 0;

    // 最初につないだ −端子（ログから）
    const prefix = meter.id + "." + (isAm ? "m" : "v");
    const first = ctx.log.find((e) => e.action === "wire_add" &&
      (String(e.a).indexOf(prefix) === 0 || String(e.b).indexOf(prefix) === 0));
    const firstTerm = first ? (String(first.a).indexOf(prefix) === 0 ? first.a : first.b).split(".")[1] : null;
    const maxTerm = isAm ? "m5000" : "v300";

    // 適切な −端子：値が範囲を超えない、いちばん小さい範囲
    const truth = isAm ? Math.abs(b.I) : Math.abs(b.V);
    const best = (isAm ? AMMETER_TERMS : VOLTMETER_TERMS).find((t) => RANGES[t] >= truth);
    // 針が逆に振れていると目盛りは読めないので、極性が正しいことを前提にする
    const rangeOk = polarity && m.activeTerm === best;

    // 目盛りの読み取り（最小目盛りの半分程度まで許容）
    const ans = parseFloat(String(ctx.answer).replace(/[^\d.]/g, ""));
    const term = m.activeTerm || maxTerm;
    const divs = isAm ? 50 : 30;
    const unit = isAm ? 1000 : 1; // 電流は mA で答える
    const tol = (RANGES[term] * unit / divs) * 0.6;
    const readOk = polarity && isFinite(ans) && Math.abs(ans - truth * unit) <= tol;

    return [
      crit("lit", "豆電球が点く回路になっている", lit),
      crit("connect", isAm ? "電流計を回路に直列につないだ" : "電圧計を豆電球に並列につないだ", connected),
      crit("polarity", "+端子を電池の＋極側につないだ", polarity),
      crit("first_max", "−端子は、はじめに" + (isAm ? "5A" : "300V") + "端子につないだ", firstTerm === maxTerm),
      crit("range", "針の振れが読みやすい −端子につなぎかえた", rangeOk),
      crit("read", "目盛りを正しく読み取った", readOk),
    ].concat(safetyCriteria(ctx, on, true));
  }

  const GRADERS = {
    series: (ctx) => gradeTwoBulbs(ctx, "series"),
    parallel: (ctx) => gradeTwoBulbs(ctx, "parallel"),
    ammeter: (ctx) => gradeMeter(ctx, "ammeter"),
    voltmeter: (ctx) => gradeMeter(ctx, "voltmeter"),
  };

  /** 採点：ctx = {parts, wires, voltage, answer, log} */
  function grade(key, ctx) { return GRADERS[key](ctx); }

  // ===========================================================
  // サーバー側での採点し直し
  // ===========================================================
  const pairKey = (w) => [String(w.a), String(w.b)].sort().join("~");

  /** 操作ログから導線を再現する */
  function replayWires(events) {
    let wires = [];
    for (const e of events) {
      if (e.action === "wire_add") {
        const w = { a: String(e.a), b: String(e.b) };
        if (w.a !== w.b && !wires.some((x) => pairKey(x) === pairKey(w))) wires.push(w);
      } else if (e.action === "wire_remove") {
        const k = pairKey(e);
        wires = wires.filter((x) => pairKey(x) !== k);
      } else if (e.action === "reset") {
        wires = [];
      }
    }
    return wires;
  }

  /**
   * 送られてきた1回分の記録を検証し、採点し直す
   * @returns {{criteria, score, max, flags}|null}  電気回路以外のテストは null
   */
  function verifySession(r) {
    const key = String(r.testId).replace(/^circuit-/, "");
    if (!GRADERS[key]) return null;
    const flags = [];
    const fail = (msg) => ({ criteria: [], score: 0, max: 0, flags: flags.concat([msg]) });

    const ev = Array.isArray(r.events) ? r.events : [];
    const start = ev.find((e) => e.action === "start");
    let submit = null;
    for (let i = ev.length - 1; i >= 0; i--) if (ev[i].action === "submit") { submit = ev[i]; break; }
    if (!start || !submit || !submit.netlist) return fail("提出の記録がない");

    // 記録の自然さ
    for (let i = 1; i < ev.length; i++) {
      if (!(Number(ev[i].t) >= Number(ev[i - 1].t))) { flags.push("ログの時刻が不自然"); break; }
    }
    if (Number(r.durationSec) < 10) flags.push("所要時間が極端に短い");

    // 器具の構成が課題どおりか
    const parts = (submit.netlist.parts || []).map((p) => ({
      id: String(p.id), type: String(p.type), closed: !!p.closed, voltage: Number(p.voltage),
    }));
    const want = TASK_PARTS[key].slice().sort().join(",");
    if (parts.map((p) => p.type).sort().join(",") !== want) return fail("器具の構成が課題と違う");
    if (new Set(parts.map((p) => p.id)).size !== parts.length) return fail("器具の構成が課題と違う");

    // 電池の電圧（課題で使う値か、開始時と同じか）
    const battery = parts.find((p) => p.type === "battery");
    const startV = Number(start.voltage);
    if (VOLTAGES[key].indexOf(startV) < 0 || battery.voltage !== startV) {
      flags.push("電池の電圧が不自然");
      battery.voltage = VOLTAGES[key].indexOf(startV) >= 0 ? startV : VOLTAGES[key][0];
    }

    // 導線は、提出された回路ではなく操作ログから再現したものを使う
    const valid = {};
    for (const p of parts) for (const t of TERMS[p.type]) valid[p.id + "." + t] = true;
    const wires = replayWires(ev).filter((w) => valid[w.a] && valid[w.b]);
    const submitted = (submit.netlist.wires || []).map(pairKey).sort().join("|");
    if (wires.map(pairKey).sort().join("|") !== submitted) flags.push("ログと提出した回路が一致しない");

    const criteria = grade(key, {
      parts: parts, wires: wires, voltage: battery.voltage,
      answer: submit.answer == null ? "" : String(submit.answer), log: ev,
    });
    const score = criteria.filter((c) => c.passed).length;
    if (Number(r.score) !== score) flags.push("端末の得点(" + r.score + ")と不一致");
    return { criteria: criteria, score: score, max: criteria.length, flags: flags };
  }

  return {
    TERMS: TERMS, RANGES: RANGES, AMMETER_TERMS: AMMETER_TERMS, VOLTMETER_TERMS: VOLTMETER_TERMS,
    RES: RES, SHORT_A: SHORT_A, TASK_PARTS: TASK_PARTS, VOLTAGES: VOLTAGES,
    wireCounts: wireCounts, simulate: simulate, grade: grade,
    replayWires: replayWires, verifySession: verifySession,
  };
})();
