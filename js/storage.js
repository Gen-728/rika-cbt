// =============================================================
// データ保存先の切り替え層（アダプター）
// 将来 Firebase などに移るときは、同じ形の send() を持つ
// アダプターを追加して createStorage() で選ぶだけにする。
// =============================================================
import { CONFIG } from "./config.js";

const QUEUE_KEY = "rika-cbt:outbox";

/** 受付コードの問題で送れないとき（再送しても無駄なもの） */
export const RECEPTION_ERRORS = ["closed", "bad_code"];

/** 端末内だけに保存（GAS未設定時・練習用） */
class LocalAdapter {
  name = "local";
  async send(records) {
    const key = "rika-cbt:local-results";
    const saved = JSON.parse(localStorage.getItem(key) || "[]");
    saved.push(...records);
    localStorage.setItem(key, JSON.stringify(saved));
    return true;
  }
}

/** Google Apps Script（スプレッドシート）へ送信 */
class GasAdapter {
  name = "gas";
  constructor(url) { this.url = url; }
  async send(records) {
    // 受付コードはどの記録も同じなので、先頭のものを使う
    const code = records[0]?.code ?? "";
    // text/plain にすると CORS のプリフライトが発生せず、GAS で受け取りやすい
    const res = await fetch(this.url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ code, records }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (!json.ok) throw Object.assign(new Error(json.error || "GAS error"), { reason: json.error });
    return true;
  }
}

export function createStorage() {
  return CONFIG.GAS_URL ? new GasAdapter(CONFIG.GAS_URL) : new LocalAdapter();
}

/**
 * 受付コードを確かめる（テスト開始前）
 * @returns {Promise<"ok"|"closed"|"bad_code"|"busy"|"offline"|"none">}
 */
export async function checkCode(code) {
  if (!CONFIG.GAS_URL) return "none";
  try {
    const res = await fetch(`${CONFIG.GAS_URL}?check=${encodeURIComponent(code)}`);
    const json = await res.json();
    return json.ok ? "ok" : (json.error || "bad_code");
  } catch {
    return "offline";
  }
}

// -------------------------------------------------------------
// 送信待ちキュー：通信が切れても端末に残し、後で再送する。
// 40人が一斉に送ってもGASの同時実行上限に当たりにくいよう、
// 失敗時はランダムな待ち時間をおいて再試行する。
// 受付コードの誤り・受付時間外のときは再試行せず、コードの入れ直しを待つ。
// -------------------------------------------------------------
export class Outbox {
  constructor(storage) {
    this.storage = storage;
    this.sending = null;
    this.lastError = null;
  }
  #load() { return JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]"); }
  #save(q) { localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); }

  get pending() { return this.#load().length; }

  enqueue(record) {
    const q = this.#load();
    q.push(record);
    this.#save(q);
  }

  /** 送信待ちの記録の受付コードを差し替える（コードを入れ直したとき） */
  setCode(code) {
    this.#save(this.#load().map((r) => ({ ...r, code })));
    this.lastError = null;
  }

  flush(maxTries = 6) {
    // 送信中に呼ばれたら、同じ送信の完了を待つ
    if (!this.sending) this.sending = this.#flush(maxTries).finally(() => { this.sending = null; });
    return this.sending;
  }

  async #flush(maxTries) {
    for (let attempt = 0; attempt < maxTries; attempt++) {
      const q = this.#load();
      if (q.length === 0) { this.lastError = null; return true; }
      try {
        await this.storage.send(q);
        // 送信中に追加された分は残す
        this.#save(this.#load().slice(q.length));
        this.lastError = null;
        if (this.pending === 0) return true;
      } catch (e) {
        this.lastError = e.reason || "network";
        if (RECEPTION_ERRORS.includes(e.reason)) return false;
        const wait = Math.min(30000, 1000 * 2 ** attempt) * (0.5 + Math.random());
        await new Promise((r) => setTimeout(r, wait));
      }
    }
    return false;
  }
}
