// =============================================================
// データ保存先の切り替え層（アダプター）
// 将来 Firebase などに移るときは、同じ形の send() を持つ
// アダプターを追加して createStorage() で選ぶだけにする。
// =============================================================
import { CONFIG } from "./config.js";

const QUEUE_KEY = "rika-cbt:outbox";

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
    // text/plain にすると CORS のプリフライトが発生せず、GAS で受け取りやすい
    const res = await fetch(this.url, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=utf-8" },
      body: JSON.stringify({ records }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const json = await res.json();
    if (!json.ok) throw new Error(json.error || "GAS error");
    return true;
  }
}

export function createStorage() {
  return CONFIG.GAS_URL ? new GasAdapter(CONFIG.GAS_URL) : new LocalAdapter();
}

// -------------------------------------------------------------
// 送信待ちキュー：通信が切れても端末に残し、後で再送する。
// 40人が一斉に送ってもGASの同時実行上限に当たりにくいよう、
// 失敗時はランダムな待ち時間をおいて再試行する。
// -------------------------------------------------------------
export class Outbox {
  constructor(storage) {
    this.storage = storage;
    this.sending = false;
  }
  #load() { return JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]"); }
  #save(q) { localStorage.setItem(QUEUE_KEY, JSON.stringify(q)); }

  get pending() { return this.#load().length; }

  enqueue(record) {
    const q = this.#load();
    q.push(record);
    this.#save(q);
  }

  async flush(maxTries = 6) {
    if (this.sending) return;
    this.sending = true;
    try {
      for (let attempt = 0; attempt < maxTries; attempt++) {
        const q = this.#load();
        if (q.length === 0) return true;
        try {
          await this.storage.send(q);
          // 送信中に追加された分は残す
          this.#save(this.#load().slice(q.length));
          if (this.pending === 0) return true;
        } catch (e) {
          const wait = Math.min(30000, 1000 * 2 ** attempt) * (0.5 + Math.random());
          await new Promise((r) => setTimeout(r, wait));
        }
      }
      return false;
    } finally {
      this.sending = false;
    }
  }
}
