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
    records.forEach(function (r) {
      if (r.type !== "session") return;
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

/** 教員ダッシュボード用：結果一覧を返す（?test=テストID で絞り込み） */
function doGet(e) {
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
