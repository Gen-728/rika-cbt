// =============================================================
// 器具の2Dイラスト（SVG）
// =============================================================
import { RANGES } from "./sim.js";

/** 端子の位置（器具の中心からの相対座標） */
export const GEOM = {
  battery: { terms: { minus: [-112, 0], plus: [112, 0] } },
  bulb: { terms: { a: [-46, 40], b: [46, 40] } },
  switch: { terms: { a: [-72, 0], b: [72, 0] } },
  ammeter: { terms: { plus: [-72, 76], m50: [-24, 76], m500: [24, 76], m5000: [72, 76] } },
  voltmeter: { terms: { plus: [-72, 76], v3: [-24, 76], v15: [24, 76], v300: [72, 76] } },
};

export const TERM_LABEL = {
  plus: "+", minus: "−", a: "", b: "",
  m50: "50mA", m500: "500mA", m5000: "5A",
  v3: "3V", v15: "15V", v300: "300V",
};

export const PART_NAME = {
  battery: "乾電池", bulb: "豆電球", switch: "スイッチ", ammeter: "電流計", voltmeter: "電圧計",
};

export function termXY(p, name) {
  const [dx, dy] = GEOM[p.type].terms[name];
  return [p.x + dx, p.y + dy];
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** 器具本体の描画 */
export function renderPart(p, comp, opt = {}) {
  let body = "";
  switch (p.type) {
    case "battery": body = battery(p, opt.hot); break;
    case "bulb": body = bulb(comp); break;
    case "switch": body = sw(p, opt.practice); break;
    case "ammeter":
    case "voltmeter": body = meter(p, comp); break;
  }
  return `<g data-part="${p.id}" transform="translate(${p.x},${p.y})" class="part">${body}</g>`;
}

function battery(p, hot) {
  const n = Math.max(1, Math.round(p.voltage / 1.5));
  const cw = 50, gap = 6, total = n * cw + (n - 1) * gap;
  let cells = "";
  for (let i = 0; i < n; i++) {
    const x = -total / 2 + i * (cw + gap);
    cells += `<rect x="${x}" y="-18" width="${cw - 6}" height="36" rx="5" fill="#2f6f9e"/>
      <rect x="${x}" y="-18" width="10" height="36" rx="3" fill="#e2e6ea"/>
      <rect x="${x + cw - 6}" y="-7" width="6" height="14" rx="2" fill="#c7ccd2"/>
      <text x="${x + 25}" y="5" font-size="11" fill="#fff" text-anchor="middle">1.5V</text>`;
  }
  return `
    <rect x="-100" y="-38" width="200" height="76" rx="10" fill="#454c56"
      stroke="${hot ? "#e53935" : "#2b3038"}" stroke-width="${hot ? 5 : 2}"/>
    ${cells}
    <line x1="-100" y1="0" x2="-112" y2="0" stroke="#222" stroke-width="4"/>
    <line x1="100" y1="0" x2="112" y2="0" stroke="#d32f2f" stroke-width="4"/>
    <text x="-88" y="-20" font-size="16" font-weight="700" fill="#fff">−</text>
    <text x="80" y="-20" font-size="16" font-weight="700" fill="#ff8a80">+</text>
    <text x="0" y="-46" font-size="14" text-anchor="middle" fill="#333">乾電池 ${n}個（${p.voltage.toFixed(1)}V）</text>
    ${hot ? `<text x="0" y="60" font-size="15" font-weight="700" text-anchor="middle" fill="#e53935">電池が熱くなっている！</text>` : ""}`;
}

function bulb(comp) {
  const b = comp ? clamp(Math.abs(comp.I) / 0.3, 0, 1.3) : 0;
  const lit = b > 0.08;
  const glass = lit
    ? `rgba(255,236,140,${0.45 + 0.5 * Math.min(b, 1)})`
    : "rgba(225,236,245,0.75)";
  return `
    ${lit ? `<circle cx="0" cy="-24" r="${40 + 22 * Math.min(b, 1.2)}" fill="url(#halo)" opacity="${clamp(b, 0, 1)}"/>` : ""}
    <circle cx="0" cy="-24" r="30" fill="${glass}" stroke="#8a96a3" stroke-width="2"/>
    <path d="M-8,0 L-8,-20 Q0,-36 8,-20 L8,0" fill="none" stroke="${lit ? "#ff9800" : "#7b8088"}" stroke-width="${lit ? 3 : 2}"/>
    <rect x="-20" y="2" width="40" height="26" rx="3" fill="#a4abb4"/>
    <line x1="-20" y1="10" x2="20" y2="10" stroke="#8b929b"/><line x1="-20" y1="18" x2="20" y2="18" stroke="#8b929b"/>
    <rect x="-36" y="28" width="72" height="20" rx="5" fill="#cdb78a" stroke="#a6905f"/>
    <line x1="-36" y1="40" x2="-46" y2="40" stroke="#555" stroke-width="4"/>
    <line x1="36" y1="40" x2="46" y2="40" stroke="#555" stroke-width="4"/>`;
}

function sw(p, practice) {
  const ang = p.closed ? 0 : -34;
  return `
    <rect x="-62" y="-26" width="124" height="52" rx="8" fill="#cdb78a" stroke="#a6905f" stroke-width="2"/>
    <rect x="-56" y="-7" width="14" height="14" rx="2" fill="#8d939b"/>
    <rect x="40" y="-9" width="14" height="18" rx="2" fill="#8d939b"/>
    <g transform="rotate(${ang},-49,0)">
      <line x1="-49" y1="0" x2="46" y2="0" stroke="#b9c0c8" stroke-width="7" stroke-linecap="round"/>
      <rect x="36" y="-10" width="22" height="20" rx="5" fill="#333"/>
    </g>
    <circle cx="-49" cy="0" r="5" fill="#666"/>
    <line x1="-62" y1="0" x2="-72" y2="0" stroke="#555" stroke-width="4"/>
    <line x1="62" y1="0" x2="72" y2="0" stroke="#555" stroke-width="4"/>
    ${practice ? `<text x="0" y="42" font-size="12" text-anchor="middle" fill="#666">タップで 入／切</text>` : ""}`;
}

function meter(p, comp) {
  const frac = comp && comp.activeTerm ? comp.reading / RANGES[comp.activeTerm] : 0;
  const names = Object.keys(GEOM[p.type].terms);
  const labels = names.map((nm) => {
    const [dx] = GEOM[p.type].terms[nm];
    return `<text x="${dx}" y="58" font-size="${nm === "plus" ? 18 : 12}" font-weight="700"
      text-anchor="middle" fill="${nm === "plus" ? "#d32f2f" : "#222"}">${TERM_LABEL[nm]}</text>`;
  }).join("");
  return `
    <rect x="-96" y="-88" width="192" height="156" rx="10" fill="#eceee8" stroke="#9aa0a6" stroke-width="2"/>
    <g transform="translate(-75,-82) scale(0.75)">${meterFace(p.type, frac)}</g>
    ${labels}
    ${names.map((nm) => {
      const [dx] = GEOM[p.type].terms[nm];
      return `<line x1="${dx}" y1="66" x2="${dx}" y2="76" stroke="#555" stroke-width="4"/>`;
    }).join("")}`;
}

/**
 * 計器の目盛り板（200×125 の座標系）
 * @param {"ammeter"|"voltmeter"} kind
 * @param {number} frac  針の位置（0〜1が目盛りの範囲）
 */
export function meterFace(kind, frac) {
  const cx = 100, cy = 118, R = 88;
  const div = kind === "ammeter" ? 50 : 30;
  const rows = kind === "ammeter"
    ? [[0, 1, 2, 3, 4, 5], [0, 10, 20, 30, 40, 50]]
    : [[0, 1, 2, 3], [0, 5, 10, 15], [0, 100, 200, 300]];
  const pt = (deg, r) => [cx + r * Math.sin((deg * Math.PI) / 180), cy - r * Math.cos((deg * Math.PI) / 180)];
  let s = `<rect x="0" y="0" width="200" height="125" rx="6" fill="#fffdf4" stroke="#999"/>`;
  const [ax, ay] = pt(-50, R), [bx, by] = pt(50, R);
  s += `<path d="M${ax},${ay} A${R},${R} 0 0 1 ${bx},${by}" fill="none" stroke="#222" stroke-width="0.8"/>`;
  for (let i = 0; i <= div; i++) {
    const deg = -50 + (100 * i) / div;
    const len = i % 10 === 0 ? 11 : i % 5 === 0 ? 7.5 : 4.5;
    const [x1, y1] = pt(deg, R), [x2, y2] = pt(deg, R - len);
    s += `<line x1="${x1.toFixed(2)}" y1="${y1.toFixed(2)}" x2="${x2.toFixed(2)}" y2="${y2.toFixed(2)}" stroke="#222" stroke-width="${i % 10 === 0 ? 1 : 0.6}"/>`;
  }
  rows.forEach((row, ri) => {
    const r = R - 20 - ri * 12;
    row.forEach((val, k) => {
      const deg = -50 + (100 * k) / (row.length - 1);
      const [x, y] = pt(deg, r);
      s += `<text x="${x.toFixed(1)}" y="${(y + 3).toFixed(1)}" font-size="${ri === 0 ? 9 : 7.5}" text-anchor="middle" fill="${ri === 0 ? "#111" : "#444"}">${val}</text>`;
    });
  });
  s += `<text x="18" y="114" font-size="20" font-weight="700" fill="#333">${kind === "ammeter" ? "A" : "V"}</text>`;
  const f = clamp(frac, -0.04, 1.04);
  const [nx, ny] = pt(-50 + 100 * f, R - 2);
  s += `<line x1="${cx}" y1="${cy}" x2="${nx.toFixed(2)}" y2="${ny.toFixed(2)}" stroke="#c62828" stroke-width="1.4"/>`;
  s += `<circle cx="${cx}" cy="${cy}" r="4" fill="#333"/>`;
  return s;
}

/** 端子（タップ・ドラッグで導線をつなぐ場所） */
export function renderTerminals(p, pendingTerm) {
  return Object.keys(GEOM[p.type].terms).map((nm) => {
    const id = `${p.id}.${nm}`;
    const [x, y] = termXY(p, nm);
    const color = nm === "plus" ? "#d32f2f" : "#222";
    const ring = pendingTerm === id
      ? `<circle cx="${x}" cy="${y}" r="18" fill="none" stroke="#1f6feb" stroke-width="4" class="pulse"/>` : "";
    return `<g data-term="${id}" class="term">
      <circle cx="${x}" cy="${y}" r="24" fill="transparent"/>
      <circle cx="${x}" cy="${y}" r="10" fill="${color}" stroke="#fff" stroke-width="2.5"/>
      <circle cx="${x}" cy="${y}" r="3.5" fill="#ddd"/>${ring}</g>`;
  }).join("");
}

/** 導線（少したるませた曲線） */
export function wireGeom(x1, y1, x2, y2) {
  const d = Math.hypot(x2 - x1, y2 - y1);
  const s = 20 + d * 0.18;
  return {
    d: `M${x1},${y1} C${x1},${y1 + s} ${x2},${y2 + s} ${x2},${y2}`,
    mid: [(x1 + x2) / 2, (y1 + y2) / 2 + 0.75 * s],
  };
}
