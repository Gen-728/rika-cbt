// =============================================================
// 各テストのページで共通に使うもの（URL の読み取り・練習モード）
//
// 練習モード（&mode=practice）では、受付コードも番号も使わず、結果も送信しない。
// 「答えを見る」で正しい手順を見られ、「できた」を押すとその場で採点が出る。
// =============================================================
import { ANSWERS } from "./answers.js";

export const params = new URLSearchParams(location.search);
export const sid = params.get("sid") || "0-0-0";
export const MODE = params.get("mode") === "practice" ? "practice" : "test";
export const PRACTICE = MODE === "practice";

/** 出題する課題。URL の tasks が正しくないときは、全部の課題を出す */
export function pickTasks(order) {
  const keys = (params.get("tasks") || "").split(",").filter((k) => order.includes(k));
  return keys.length ? keys : order.slice();
}

/** 「はじめにもどる」の行き先。スタート画面を開いたときの指定（テスト・課題・モード）を引き継ぐ */
export function backUrl() {
  const from = new URLSearchParams(params.get("from") || "");
  const q = [];
  for (const k of ["test", "tasks", "mode"]) {
    const v = from.get(k);
    if (v && /^[a-z,]+$/.test(v)) q.push(`${k}=${v}`);
  }
  return `../../index.html${q.length ? `?${q.join("&")}` : ""}`;
}

document.getElementById("who").textContent = PRACTICE ? "練習" : sid;
document.body.classList.toggle("practice", PRACTICE);
// iPad の Safari が、ページ全体を拡大してしまうのを防ぐ（拡大は pinch.js が行う）
document.addEventListener("gesturestart", (e) => e.preventDefault());

// ------------------------------------------------------------
// 練習モード
// ------------------------------------------------------------
/** パネルに入れる「答えを見る」ボタン（本番では何も出ない） */
export const answerButton = () => (PRACTICE ? `<button type="button" id="answerBtn">答えを見る</button>` : "");

const entry = (test, key) => ANSWERS[test][key];

function stepsHtml(test, key, ctx) {
  const a = entry(test, key);
  return `${a.value ? `<p class="answer-value">${a.value(ctx)}</p>` : ""}${a.figure ? a.figure() : ""}
    <ol class="steps">${a.steps.map((s) => `<li>${s}</li>`).join("")}</ol>`;
}

/** 「答えを見る」ボタンを押したときの動きをつける。getCtx は答えの表示に使う値を返す */
export function bindAnswer(modal, test, key, getCtx = () => ({})) {
  document.getElementById("answerBtn")?.addEventListener("click", () => {
    modal(`<h3>答え：正しい手順</h3>${stepsHtml(test, key, getCtx())}`, [{ label: "とじる", cls: "primary" }]);
  });
}

/** 練習の採点結果を見せる。@returns {Promise<boolean>} もう一度同じ課題をするとき true */
export async function practiceResult(modal, test, key, criteria, ctx, last) {
  const why = entry(test, key).why;
  const ok = criteria.filter((c) => c.passed).length;
  const i = await modal(`<h3>採点結果　${ok} / ${criteria.length}${ok === criteria.length ? "　すべてできました！" : ""}</h3>
    <ul class="result">${criteria.map((c) => `<li>
      <span class="mark ${c.passed ? "ok" : "ng"}">${c.passed ? "○" : "×"}</span>
      <div>${c.label}${c.passed || !why[c.id] ? "" : `<p class="why">${why[c.id]}</p>`}</div></li>`).join("")}</ul>
    <details ${ok === criteria.length ? "" : "open"}><summary>答え：正しい手順</summary>${stepsHtml(test, key, ctx)}</details>`,
  [{ label: "もう一度" }, { label: last ? "おわる" : "次の課題へ", cls: "primary" }]);
  return i === 0;
}

/** 練習が終わったときのパネル */
export function practiceEnd(panel) {
  panel.innerHTML = `
    <h2>練習おわり</h2>
    <p>練習の結果は、先生には送られません。何度でも練習できます。</p>
    <div class="btns">
      <button type="button" id="againBtn">もう一度、練習する</button>
      <a href="${backUrl()}"><button type="button" style="width:100%">はじめにもどる</button></a>
    </div>`;
  document.getElementById("againBtn").addEventListener("click", () => location.reload());
}
