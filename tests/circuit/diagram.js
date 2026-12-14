// =============================================================
// 回路図（JIS記号）— 練習モードのヒントで表示する
// =============================================================
const S = `stroke="#222" stroke-width="2" fill="none"`;

const bulbSym = (x, y) => `
  <circle cx="${x}" cy="${y}" r="14" fill="#fff" stroke="#222" stroke-width="2"/>
  <line x1="${x - 9.9}" y1="${y - 9.9}" x2="${x + 9.9}" y2="${y + 9.9}" ${S}/>
  <line x1="${x - 9.9}" y1="${y + 9.9}" x2="${x + 9.9}" y2="${y - 9.9}" ${S}/>`;

const meterSym = (x, y, ch) => `
  <circle cx="${x}" cy="${y}" r="15" fill="#fff" stroke="#222" stroke-width="2"/>
  <text x="${x}" y="${y + 6}" font-size="17" font-weight="700" text-anchor="middle">${ch}</text>`;

// 縦の導線上の電池（上が＋極）
const batterySym = (x, y) => `
  <rect x="${x - 20}" y="${y - 10}" width="40" height="20" fill="#fff"/>
  <line x1="${x - 16}" y1="${y - 5}" x2="${x + 16}" y2="${y - 5}" stroke="#222" stroke-width="2"/>
  <line x1="${x - 8}" y1="${y + 5}" x2="${x + 8}" y2="${y + 5}" stroke="#222" stroke-width="5"/>
  <text x="${x + 22}" y="${y - 6}" font-size="12">+</text>
  <text x="${x + 22}" y="${y + 14}" font-size="12">−</text>`;

// 横の導線上のスイッチ（開いた状態）
const switchSym = (x, y) => `
  <rect x="${x - 20}" y="${y - 18}" width="40" height="22" fill="#fff"/>
  <circle cx="${x - 15}" cy="${y}" r="3" fill="#222"/>
  <circle cx="${x + 15}" cy="${y}" r="3" fill="#222"/>
  <line x1="${x - 15}" y1="${y}" x2="${x + 12}" y2="${y - 13}" ${S}/>`;

const wrap = (inner) => `<svg viewBox="0 0 400 250" class="diagram" role="img" aria-label="回路図">${inner}</svg>`;

export const DIAGRAMS = {
  series: wrap(`
    <path d="M40,50 H360 V210 H40 Z" ${S}/>
    ${batterySym(40, 130)}${bulbSym(150, 50)}${bulbSym(250, 50)}${switchSym(200, 210)}`),

  parallel: wrap(`
    <path d="M40,50 H360 V210 H40 Z" ${S}/>
    <path d="M240,50 V210" ${S}/>
    ${batterySym(40, 130)}${bulbSym(240, 130)}${bulbSym(360, 130)}${switchSym(140, 210)}`),

  ammeter: wrap(`
    <path d="M40,50 H360 V210 H40 Z" ${S}/>
    ${batterySym(40, 130)}${bulbSym(150, 50)}${meterSym(270, 50, "A")}${switchSym(200, 210)}`),

  voltmeter: wrap(`
    <path d="M40,90 H360 V220 H40 Z" ${S}/>
    <path d="M140,90 V35 H260 V90" ${S}/>
    ${batterySym(40, 155)}${bulbSym(200, 90)}${meterSym(200, 35, "V")}${switchSym(200, 220)}`),
};
