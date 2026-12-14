// =============================================================
// 操作ログ記録
// すべての操作をイベントとして記録し、採点は後からルールで行う。
// 教員ダッシュボードでの「操作リプレイ」もこのログから再現する。
// =============================================================
import { CONFIG } from "./config.js";
import { createStorage, Outbox, checkCode } from "./storage.js";

const outbox = new Outbox(createStorage());
const CODE_KEY = "rika-cbt:code";

/** 受付コード（タブを閉じると消える） */
export const getCode = () => sessionStorage.getItem(CODE_KEY) || "";
export function setCode(code) {
  sessionStorage.setItem(CODE_KEY, code);
  if (code) outbox.setCode(code); // 空欄のときは、送信待ちの記録のコードを消さない
}

export class Session {
  /**
   * @param {object} p
   * @param {string} p.studentId  例 "2-3-15"（学年-組-番号。氏名は扱わない）
   * @param {string} p.testId     例 "circuit-series"
   * @param {"practice"|"test"} p.mode
   */
  constructor({ studentId, testId, mode }) {
    this.id = `${studentId}_${testId}_${Date.now().toString(36)}`;
    this.studentId = studentId;
    this.testId = testId;
    this.mode = mode;
    this.code = getCode();
    this.startedAt = performance.now();
    this.events = [];
  }

  /** 結果を送るかどうか（練習で受付コードがなければ送らない） */
  get willSend() {
    return !(CONFIG.GAS_URL && this.mode === "practice" && !this.code);
  }

  /** 操作を1件記録する */
  log(action, target, detail = {}) {
    const ev = {
      t: +((performance.now() - this.startedAt) / 1000).toFixed(2),
      action,
      target,
      ...detail,
    };
    this.events.push(ev);
    return ev;
  }

  /** テスト終了：結果とログをまとめて送信キューへ */
  async finish(result) {
    if (!this.willSend) return true;
    outbox.enqueue({
      type: "session",
      code: this.code,
      sessionId: this.id,
      studentId: this.studentId,
      testId: this.testId,
      mode: this.mode,
      appVersion: CONFIG.APP_VERSION,
      finishedAt: new Date().toISOString(),
      durationSec: +((performance.now() - this.startedAt) / 1000).toFixed(1),
      score: result.score,
      maxScore: result.maxScore,
      criteria: result.criteria, // [{id, label, passed}]
      events: this.events,
    });
    return outbox.flush();
  }
}

export { checkCode };
export const pendingCount = () => outbox.pending;
export const lastSendError = () => outbox.lastError;
export const retrySend = () => outbox.flush();
// ページを開き直したときに未送信分を送る
window.addEventListener("online", () => outbox.flush());
outbox.flush();
