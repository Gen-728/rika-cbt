// =============================================================
// 課題の表示内容（題名・指示・ヒント）
// 採点ルール本体は grader.js にあり、サーバー（GAS）でも同じものを使う。
// =============================================================
import { TASK_PARTS, VOLTAGES, grade } from "./sim.js";
import { DIAGRAMS } from "./diagram.js";

const pick = (a) => a[Math.floor(Math.random() * a.length)];

export const TASK_ORDER = ["series", "parallel", "ammeter", "voltmeter"];

const META = {
  series: {
    title: "直列回路",
    instruction: "豆電球2個を<b>直列</b>につなぎ、スイッチで2個とも点けたり消したりできる回路をつくりなさい。",
    tip: "直列回路は、電流の通り道が枝分かれせず、1本の輪になっている回路です。",
  },
  parallel: {
    title: "並列回路",
    instruction: "豆電球2個を<b>並列</b>につなぎ、スイッチで2個とも同時に点けたり消したりできる回路をつくりなさい。",
    tip: "並列回路は、電流の通り道が途中で枝分かれしている回路です。スイッチは枝分かれする前の道に入れます。",
  },
  ammeter: {
    title: "電流計で電流を測る",
    instruction: "豆電球1個とスイッチを乾電池につなぎ、<b>豆電球に流れる電流</b>を電流計で測りなさい。針の示す値を読み取って入力しなさい。",
    answer: { label: "電流の大きさ", unit: "mA" },
    tip: "電流計は、測りたい部分に<b>直列</b>につなぎます。+端子は電池の＋極側へ。−端子は、はじめは<b>5A</b>につなぎ、針の振れが小さければ500mA、50mAの順につなぎかえます。",
  },
  voltmeter: {
    title: "電圧計で電圧を測る",
    instruction: "豆電球1個とスイッチを乾電池につなぎ、<b>豆電球にかかる電圧</b>を電圧計で測りなさい。針の示す値を読み取って入力しなさい。",
    answer: { label: "電圧の大きさ", unit: "V" },
    tip: "電圧計は、測りたい部分に<b>並列</b>につなぎます。+端子は電池の＋極側へ。−端子は、はじめは<b>300V</b>につなぎ、針の振れが小さければ15V、3Vの順につなぎかえます。",
  },
};

export const TASKS = Object.fromEntries(TASK_ORDER.map((key) => [key, {
  ...META[key],
  parts: TASK_PARTS[key],
  voltage: () => pick(VOLTAGES[key]),
  diagram: DIAGRAMS[key],
  grade: (ctx) => grade(key, ctx),
}]));
