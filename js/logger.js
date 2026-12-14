// =============================================================
// 操作ログ記録
// すべての操作をイベントとして記録し、採点は後からルールで行う。
// 教員ダッシュボードでの「操作リプレイ」もこのログから再現する。
// =============================================================
import { CONFIG } from "./config.js";
import { createStorage, Outbox } from "./storage.js";

const outbox = new Outbox(createStorage());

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
    this.startedAt = performance.now();
    this.events = [];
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
    outbox.enqueue({
      type: "session",
      sessionId: this.id,
      studentId: this.studentId,
      testId: this.testId,
      mode: this.mode,
      appVersion: CONFIG.APP_VERSION,
      finishedAt: new Date().toISOString(),
      durationSec: +((performance.now() - this.startedAt) / 1000).toFixed(1),
      score: result.score,
      maxScore: result.maxScore,
      criteria: result.criteria, // [{id, label, passed, note}]
      events: this.events,
    });
    return outbox.flush();
  }
}

export const pendingCount = () => outbox.pending;
export const retrySend = () => outbox.flush();
// ページを開き直したときに未送信分を送る
window.addEventListener("online", () => outbox.flush());
outbox.flush();
