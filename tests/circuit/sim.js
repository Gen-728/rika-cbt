// =============================================================
// 回路計算（節点解析）
// 導線でつながった端子を1つの「節点」にまとめ、各器具を抵抗として
// 連立方程式を解く。見た目の配線ではなく電気的なつながりで判定するので、
// 導線の引き回しが違っても同じ回路なら同じ結果になる。
// =============================================================

/** 器具ごとの端子 */
export const TERMS = {
  battery: ["minus", "plus"],
  bulb: ["a", "b"],
  switch: ["a", "b"],
  ammeter: ["plus", "m50", "m500", "m5000"],
  voltmeter: ["plus", "v3", "v15", "v300"],
};

/** 計器の −端子ごとの測定範囲（A または V） */
export const RANGES = { m50: 0.05, m500: 0.5, m5000: 5, v3: 3, v15: 15, v300: 300 };
export const AMMETER_TERMS = ["m50", "m500", "m5000"];
export const VOLTMETER_TERMS = ["v3", "v15", "v300"];

/** 器具の抵抗値（Ω） */
export const RES = { battery: 0.1, bulb: 10, switchOn: 0.005, ammeter: 0.01, voltmeter: 1e6 };

/** これを超える電流が電池から流れたら「ショート」とみなす（A） */
export const SHORT_A = 2;

export function wireCounts(wires) {
  const c = {};
  for (const w of wires) {
    c[w.a] = (c[w.a] || 0) + 1;
    c[w.b] = (c[w.b] || 0) + 1;
  }
  return c;
}

/**
 * @param {Array} parts  [{id, type, closed?, voltage?}]
 * @param {Array} wires  [{a: "部品id.端子", b: "部品id.端子"}]
 * @param {{switchClosed?: boolean}} opts  スイッチの状態を強制する（採点用）
 */
export function simulate(parts, wires, opts = {}) {
  // --- 導線でつながった端子を節点にまとめる（Union-Find）---
  const parent = {};
  const find = (x) => {
    while (parent[x] !== x) { parent[x] = parent[parent[x]]; x = parent[x]; }
    return x;
  };
  for (const p of parts) for (const t of TERMS[p.type]) parent[`${p.id}.${t}`] = `${p.id}.${t}`;
  for (const w of wires) {
    if (!(w.a in parent) || !(w.b in parent)) continue;
    const ra = find(w.a), rb = find(w.b);
    if (ra !== rb) parent[ra] = rb;
  }
  const idx = {};
  let n = 0;
  for (const id in parent) { const r = find(id); if (!(r in idx)) idx[r] = n++; }
  const node = (term) => idx[find(term)];

  // --- コンダクタンス行列を組み立てる ---
  const G = Array.from({ length: n }, () => new Float64Array(n));
  const I = new Float64Array(n);
  const stamp = (a, b, g) => {
    const i = node(a), j = node(b);
    if (i === j) return;
    G[i][i] += g; G[j][j] += g; G[i][j] -= g; G[j][i] -= g;
  };
  const isClosed = (p) => opts.switchClosed ?? !!p.closed;
  const battery = parts.find((p) => p.type === "battery");

  for (const p of parts) {
    const t = (name) => `${p.id}.${name}`;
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

  // --- 解く（電池の −極を電位0とする）---
  const V = new Float64Array(n);
  if (battery) {
    const gnd = node(`${battery.id}.minus`);
    const keep = [];
    for (let i = 0; i < n; i++) if (i !== gnd) keep.push(i);
    const A = keep.map((i) => keep.map((j) => G[i][j]));
    const b = keep.map((i) => I[i]);
    const x = solve(A, b);
    keep.forEach((i, k) => { V[i] = x[k]; });
  }

  // --- 器具ごとの結果 ---
  const v = (term) => V[node(term)];
  const wc = wireCounts(wires);
  const comps = {};
  for (const p of parts) {
    const t = (name) => `${p.id}.${name}`;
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
        const value = (m) => p.type === "ammeter"
          ? (v(t("plus")) - v(t(m))) / RES.ammeter   // +端子から入る電流
          : v(t("plus")) - v(t(m));                  // +端子側が高い電圧
        let activeTerm = null;
        if (attached.length === 1) activeTerm = attached[0];
        else if (attached.length > 1) {
          activeTerm = attached.reduce((a, b) => (Math.abs(value(a)) >= Math.abs(value(b)) ? a : b));
        }
        comps[p.id] = { attached, activeTerm, reading: activeTerm ? value(activeTerm) : 0 };
        break;
      }
    }
  }
  const short = battery ? comps[battery.id].I > SHORT_A : false;
  return { comps, short, node };
}

/** ガウスの消去法（部分ピボット選択） */
function solve(A, b) {
  const n = b.length;
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]];
    [b[c], b[piv]] = [b[piv], b[c]];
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
