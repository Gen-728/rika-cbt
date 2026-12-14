/**
 * @OnlyCurrentDoc
 * ↑ このスクリプトが触れるのを「紐づいたスプレッドシートだけ」に限定する（消さないこと）
 */

/**
 * 理科CBT 受信用 Google Apps Script
 * - スプレッドシートに紐づけて使う（拡張機能 > Apps Script に貼り付け）
 * - 「デプロイ > 新しいデプロイ > ウェブアプリ」で公開し、URLを js/config.js に設定
 * 詳しくは docs/GAS設定手順.md
 */

const SHEET_RESULTS = "結果";
const SHEET_EVENTS = "操作ログ";

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000); // 一斉送信時の書き込み競合を防ぐ
    const body = JSON.parse(e.postData.contents);
    const records = body.records || [];
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const results = getSheet_(ss, SHEET_RESULTS, [
      "受信日時", "セッションID", "生徒ID", "テストID", "モード",
      "得点", "満点", "所要時間(秒)", "観点別", "アプリ版",
    ]);
    const events = getSheet_(ss, SHEET_EVENTS, [
      "セッションID", "経過秒", "操作", "対象", "詳細(JSON)",
    ]);

    const resultRows = [];
    const eventRows = [];
    const now = new Date();
    if (records.length > 50) throw new Error("too many records");
    records.forEach(function (r) {
      if (r.type !== "session") return;
      // 形式チェック（学年-組-番号、テストIDは英数字とハイフンのみ）
      if (!/^\d-\d{1,2}-\d{1,2}$/.test(String(r.studentId))) return;
      if (!/^[a-z0-9-]{1,40}$/.test(String(r.testId))) return;
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(String(r.sessionId))) return;
      if ((r.events || []).length > 3000) r.events = r.events.slice(0, 3000);
      if (isDuplicate_(results, r.sessionId)) return; // 再送による重複を除外
      resultRows.push([
        now, r.sessionId, r.studentId, r.testId, r.mode,
        r.score, r.maxScore, r.durationSec,
        (r.criteria || []).map(function (c) { return (c.passed ? "○" : "×") + c.label; }).join(" / "),
        r.appVersion,
      ]);
      (r.events || []).forEach(function (ev) {
        const rest = Object.assign({}, ev);
        delete rest.t; delete rest.action; delete rest.target;
        eventRows.push([r.sessionId, ev.t, ev.action, ev.target, JSON.stringify(rest)]);
      });
    });

    if (resultRows.length) appendRows_(results, resultRows);
    if (eventRows.length) appendRows_(events, eventRows);
    return json_({ ok: true, saved: resultRows.length });
  } catch (err) {
    return json_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

/**
 * 教員ダッシュボード用：結果一覧を返す
 *   ?key=先生用キー（必須）&test=テストID（絞り込み、省略可）
 * 先生用キーは「プロジェクトの設定 → スクリプト プロパティ」に
 * TEACHER_KEY として保存する（GitHub には載せない）。
 * キーが未設定・不一致のときは何も返さない。
 */
function doGet(e) {
  const p = (e && e.parameter) || {};
  const key = PropertiesService.getScriptProperties().getProperty("TEACHER_KEY");
  if (!p.key && !key) return json_({ ok: true, message: "受信の準備ができています" });
  if (!key || p.key !== key) return json_({ ok: false, error: "unauthorized" });
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_RESULTS);
  if (!sheet) return json_({ ok: true, rows: [] });
  const values = sheet.getDataRange().getValues();
  const header = values.shift();
  const test = e && e.parameter && e.parameter.test;
  const rows = values
    .filter(function (v) { return !test || v[3] === test; })
    .map(function (v) {
      const o = {};
      header.forEach(function (h, i) { o[h] = v[i]; });
      return o;
    });
  return json_({ ok: true, rows: rows });
}

function getSheet_(ss, name, header) {
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(header);
    sh.setFrozenRows(1);
  }
  return sh;
}

function appendRows_(sheet, rows) {
  // = + - @ で始まる文字列が数式として扱われないようにする
  rows = rows.map(function (row) {
    return row.map(function (v) {
      return typeof v === "string" && /^[=+\-@]/.test(v) ? "'" + v : v;
    });
  });
  sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
}

function isDuplicate_(sheet, sessionId) {
  const last = sheet.getLastRow();
  if (last < 2) return false;
  return sheet.getRange(2, 2, last - 1, 1)
    .createTextFinder(sessionId).matchEntireCell(true).findNext() !== null;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
