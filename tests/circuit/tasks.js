// =============================================================
// 課題の定義と採点ルール
// 採点は「提出時の回路」と「操作ログ」の両方を使う。
//   - 回路：スイッチを入れた場合・切った場合を計算して判定
//   - ログ：最初につないだ端子、ショート、電源を入れたままの配線など
// =============================================================
import { simulate, RANGES, AMMETER_TERMS, VOLTMETER_TERMS } from "./sim.js";
import { DIAGRAMS } from "./diagram.js";

const pick = (a) => a[Math.floor(Math.random() * a.length)];
const crit = (id, label, passed) => ({ id, label, passed: !!passed });

export const TASK_ORDER = ["series", "parallel", "ammeter", "voltmeter"];

/** 全課題に共通する安全面の観点 */
function safetyCriteria(ctx, on, { meter = false } = {}) {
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

/** 2個の豆電球の課題（直列・並列）の共通部分 */
function gradeTwoBulbs(ctx, kind) {
  const { parts, wires, voltage: Vs } = ctx;
  const on = simulate(parts, wires, { switchClosed: true });
  const off = simulate(parts, wires, { switchClosed: false });
  const bulbs = parts.filter((p) => p.type === "bulb").map((p) => p.id);
  const I = bulbs.map((id) => Math.abs(on.comps[id].I));
  const V = bulbs.map((id) => Math.abs(on.comps[id].V));
  const lit = !on.short && I.every((i) => i > 0.03);
  const shape = kind === "series"
    ? lit && Math.abs(I[0] - I[1]) < 0.05 * Math.max(...I) && V.every((v) => v < 0.75 * Vs)
    : lit && V.every((v) => v > 0.85 * Vs);
  const swCtrl = lit && bulbs.every((id) => Math.abs(off.comps[id].I) < 0.003);
  return [
    crit("lit", "豆電球が2個とも点く回路になっている", lit),
    crit(kind, kind === "series" ? "豆電球が直列につながっている" : "豆電球が並列につながっている", shape),
    crit("switch", "スイッチで2個とも同時に点けたり消したりできる", swCtrl),
    ...safetyCriteria(ctx, on),
  ];
}

/** 計器の課題（電流計・電圧計）の共通部分 */
function gradeMeter(ctx, kind) {
  const { parts, wires } = ctx;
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
  const prefix = `${meter.id}.${isAm ? "m" : "v"}`;
  const first = ctx.log.find((e) => e.action === "wire_add" && (e.a.startsWith(prefix) || e.b.startsWith(prefix)));
  const firstTerm = first ? (first.a.startsWith(prefix) ? first.a : first.b).split(".")[1] : null;
  const maxTerm = isAm ? "m5000" : "v300";

  // 適切な −端子：値が範囲を超えない、いちばん小さい範囲
  const truth = isAm ? Math.abs(b.I) : Math.abs(b.V);
  const best = (isAm ? AMMETER_TERMS : VOLTMETER_TERMS).find((t) => RANGES[t] >= truth);
  // 針が逆に振れていると目盛りは読めないので、極性が正しいことを前提にする
  const rangeOk = polarity && m.activeTerm === best;

  // 目盛りの読み取り（最小目盛りの半分まで許容）
  const ans = parseFloat(String(ctx.answer).replace(/[^\d.]/g, ""));
  const term = m.activeTerm || maxTerm;
  const divs = isAm ? 50 : 30;
  const unit = isAm ? 1000 : 1; // 電流は mA で答える
  const tol = (RANGES[term] * unit / divs) * 0.6;
  const readOk = polarity && Number.isFinite(ans) && Math.abs(ans - truth * unit) <= tol;

  return [
    crit("lit", "豆電球が点く回路になっている", lit),
    crit("connect", isAm ? "電流計を回路に直列につないだ" : "電圧計を豆電球に並列につないだ", connected),
    crit("polarity", "+端子を電池の＋極側につないだ", polarity),
    crit("first_max", `−端子は、はじめに${isAm ? "5A" : "300V"}端子につないだ`, firstTerm === maxTerm),
    crit("range", "針の振れが読みやすい −端子につなぎかえた", rangeOk),
    crit("read", "目盛りを正しく読み取った", readOk),
    ...safetyCriteria(ctx, on, { meter: true }),
  ];
}

export const TASKS = {
  series: {
    title: "直列回路",
    instruction: "豆電球2個を<b>直列</b>につなぎ、スイッチで2個とも点けたり消したりできる回路をつくりなさい。",
    parts: ["battery", "bulb", "bulb", "switch"],
    voltage: () => 3.0,
    tip: "直列回路は、電流の通り道が枝分かれせず、1本の輪になっている回路です。",
    diagram: DIAGRAMS.series,
    grade: (ctx) => gradeTwoBulbs(ctx, "series"),
  },
  parallel: {
    title: "並列回路",
    instruction: "豆電球2個を<b>並列</b>につなぎ、スイッチで2個とも同時に点けたり消したりできる回路をつくりなさい。",
    parts: ["battery", "bulb", "bulb", "switch"],
    voltage: () => 3.0,
    tip: "並列回路は、電流の通り道が途中で枝分かれしている回路です。スイッチは枝分かれする前の道に入れます。",
    diagram: DIAGRAMS.parallel,
    grade: (ctx) => gradeTwoBulbs(ctx, "parallel"),
  },
  ammeter: {
    title: "電流計で電流を測る",
    instruction: "豆電球1個とスイッチを乾電池につなぎ、<b>豆電球に流れる電流</b>を電流計で測りなさい。針の示す値を読み取って入力しなさい。",
    parts: ["battery", "bulb", "switch", "ammeter"],
    voltage: () => pick([1.5, 3.0, 4.5]),
    answer: { label: "電流の大きさ", unit: "mA" },
    tip: "電流計は、測りたい部分に<b>直列</b>につなぎます。+端子は電池の＋極側へ。−端子は、はじめは<b>5A</b>につなぎ、針の振れが小さければ500mA、50mAの順につなぎかえます。",
    diagram: DIAGRAMS.ammeter,
    grade: (ctx) => gradeMeter(ctx, "ammeter"),
  },
  voltmeter: {
    title: "電圧計で電圧を測る",
    instruction: "豆電球1個とスイッチを乾電池につなぎ、<b>豆電球にかかる電圧</b>を電圧計で測りなさい。針の示す値を読み取って入力しなさい。",
    parts: ["battery", "bulb", "switch", "voltmeter"],
    voltage: () => pick([1.5, 3.0, 4.5]),
    answer: { label: "電圧の大きさ", unit: "V" },
    tip: "電圧計は、測りたい部分に<b>並列</b>につなぎます。+端子は電池の＋極側へ。−端子は、はじめは<b>300V</b>につなぎ、針の振れが小さければ15V、3Vの順につなぎかえます。",
    diagram: DIAGRAMS.voltmeter,
    grade: (ctx) => gradeMeter(ctx, "voltmeter"),
  },
};
