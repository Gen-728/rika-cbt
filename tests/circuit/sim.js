// =============================================================
// 回路計算：本体は grader.js（ブラウザと GAS の共通ファイル）にある。
// ここでは画面側のモジュールから使いやすいように取り出すだけ。
// index.html で grader.js を先に読み込んでおくこと。
// =============================================================
const G = globalThis.CircuitGrader;
if (!G) throw new Error("grader.js が読み込まれていません");

export const {
  TERMS, RANGES, AMMETER_TERMS, VOLTMETER_TERMS, RES, SHORT_A,
  TASK_PARTS, VOLTAGES, wireCounts, simulate, grade,
} = G;
