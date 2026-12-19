/**
 * @OnlyCurrentDoc
 * ↑ このスクリプトが触れるのを「紐づいたスプレッドシートだけ」に限定する（消さないこと）
 */

/**
 * 理科CBT 受信用 Google Apps Script
 *
 * ファイルは6つ必要：
 *   Code.gs             … このファイル
 *   Grader.gs           … tests/circuit/grader.js の中身（電気回路をサーバー側で採点し直すため）
 *   BurnerGrader.gs     … tests/burner/grader.js の中身（ガスバーナーをサーバー側で採点し直すため）
 *   MicroscopeGrader.gs … tests/microscope/grader.js の中身（顕微鏡をサーバー側で採点し直すため）
 *   FiltrationGrader.gs … tests/filtration/grader.js の中身（ろ過をサーバー側で採点し直すため）
 *   CylinderGrader.gs   … tests/cylinder/grader.js の中身（メスシリンダーをサーバー側で採点し直すため）
 *
 * 不正対策：
 *   - 受付コード：スプレッドシートのメニュー「理科CBT → 受付を開始する」で
 *     6けたのコードを発行。コードが正しく、受付時間内のデータだけ保存する。
 *   - 採点し直し：端末から送られた得点は使わず、操作ログから採点し直す。
 *     食い違いや不自然な点は「注意」列に書く。
 *   - 読み出し：先生用キー（スクリプト プロパティ TEACHER_KEY）が必要。
 *
 * 詳しくは docs/GAS設定手順.md
 */

const SHEET_RESULTS = "結果";
const SHEET_EVENTS = "操作ログ";
const HEADER_RESULTS = [
  "受信日時", "セッションID", "生徒ID", "テストID", "モード",
  "得点", "満点", "所要時間(秒)", "観点別", "注意", "アプリ版",
];
const HEADER_EVENTS = ["セッションID", "経過秒", "操作", "対象", "詳細(JSON)"];
const MAX_FAILS = 300; // 10分間に受付コードの誤りがこれを超えたら、しばらく受け付けない

// =============================================================
// スプレッドシートのメニュー（受付の開始・終了）
// =============================================================
function onOpen() {
  SpreadsheetApp.getUi().createMenu("理科CBT")
    .addItem("受付を開始する（受付コードを発行）", "openReception")
    .addItem("受付を終了する", "closeReception")
    .addItem("受付の状態を見る", "showReception")
    .addToUi();
}

function openReception() {
  const ui = SpreadsheetApp.getUi();
  const res = ui.prompt("受付を開始",
    "受付する時間を「分」で入力してください（例：60）。\n時間がたつと自動で受付を終了します。",
    ui.ButtonSet.OK_CANCEL);
  if (res.getSelectedButton() !== ui.Button.OK) return;
  let min = parseInt(res.getResponseText(), 10);
  if (!(min > 0 && min <= 480)) min = 60;
  const code = String(Math.floor(100000 + Math.random() * 900000));
  PropertiesService.getScriptProperties().setProperties({
    ACCEPT_CODE: code,
    ACCEPT_UNTIL: String(Date.now() + min * 60000),
  });
  CacheService.getScriptCache().remove("fail");
  ui.alert("受付コード：" + code,
    "生徒にこの6けたのコードを伝えてください。\n" + min + "分後（" +
    Utilities.formatDate(new Date(Date.now() + min * 60000), Session.getScriptTimeZone(), "HH:mm") +
    "）に自動で受付を終了します。", ui.ButtonSet.OK);
}

function closeReception() {
  const p = PropertiesService.getScriptProperties();
  p.deleteProperty("ACCEPT_CODE");
  p.deleteProperty("ACCEPT_UNTIL");
  SpreadsheetApp.getUi().alert("受付を終了しました。");
}

function showReception() {
  const p = PropertiesService.getScriptProperties();
  const code = p.getProperty("ACCEPT_CODE");
  const until = Number(p.getProperty("ACCEPT_UNTIL") || 0);
  const ui = SpreadsheetApp.getUi();
  if (!code || Date.now() > until) { ui.alert("今は受付をしていません。"); return; }
  ui.alert("受付中です", "受付コード：" + code + "\n残り約 " +
    Math.ceil((until - Date.now()) / 60000) + " 分", ui.ButtonSet.OK);
}

/** "ok" | "closed" | "bad_code" | "busy" */
function checkReception_(code) {
  if (Number(CacheService.getScriptCache().get("fail") || 0) > MAX_FAILS) return "busy";
  const p = PropertiesService.getScriptProperties();
  const accept = p.getProperty("ACCEPT_CODE");
  const until = Number(p.getProperty("ACCEPT_UNTIL") || 0);
  if (!accept || Date.now() > until) return "closed";
  if (String(code) !== accept) return "bad_code";
  return "ok";
}

function noteFailure_() {
  const c = CacheService.getScriptCache();
  c.put("fail", String(Number(c.get("fail") || 0) + 1), 600);
}

// =============================================================
// 受信
// =============================================================
function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json_({ ok: false, error: "bad_request" }); }

  const reception = checkReception_(body.code);
  if (reception !== "ok") {
    if (reception === "bad_code") noteFailure_();
    return json_({ ok: false, error: reception });
  }

  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000); // 一斉送信時の書き込み競合を防ぐ
    const records = body.records || [];
    if (records.length > 50) throw new Error("too many records");
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const results = getSheet_(ss, SHEET_RESULTS, HEADER_RESULTS);
    const events = getSheet_(ss, SHEET_EVENTS, HEADER_EVENTS);

    const resultRows = [];
    const eventRows = [];
    const now = new Date();
    records.forEach(function (r) {
      if (r.type !== "session") return;
      // 形式チェック（学年-組-番号、テストIDは英数字とハイフンのみ）
      if (!/^\d-\d{1,2}-\d{1,2}$/.test(String(r.studentId))) return;
      if (!/^[a-z0-9-]{1,40}$/.test(String(r.testId))) return;
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(String(r.sessionId))) return;
      if (r.mode !== "test") return; // 練習モードは廃止（本番のみ受け付ける）
      if (!Array.isArray(r.events)) r.events = [];
      if (r.events.length > 3000) r.events = r.events.slice(0, 3000);
      if (isDuplicate_(results, r.sessionId)) return; // 再送による重複を除外

      // サーバー側で採点し直す
      let score, max, criteria, flags = [];
      let v = null;
      try {
        v = verifyByTest_(r);
      } catch (err) {
        flags.push("採点し直しでエラー：" + String(err).slice(0, 80));
      }
      if (v) {
        score = v.score; max = v.max; criteria = v.criteria; flags = flags.concat(v.flags);
      } else {
        score = r.score; max = r.maxScore; criteria = r.criteria || [];
        flags.push(missingGrader_(r) || "端末の得点のまま（サーバーで採点できないテスト）");
      }
      if (r.mode === "test" && hasTestSubmission_(results, resultRows, r.studentId, r.testId)) {
        flags.push("同じ番号で2回目以降の提出");
      }

      resultRows.push([
        // 生徒ID「2-3-15」が日付に変換されないよう、先頭に ' を付けて文字列として保存
        now, r.sessionId, "'" + r.studentId, r.testId, r.mode === "test" ? "本番" : "練習",
        score, max, Number(r.durationSec) || "",
        criteria.map(function (c) { return (c.passed ? "○" : "×") + String(c.label).slice(0, 60); }).join(" / "),
        flags.join(" / "),
        String(r.appVersion || "").slice(0, 20),
      ]);
      r.events.forEach(function (ev) {
        const rest = Object.assign({}, ev);
        delete rest.t; delete rest.action; delete rest.target;
        eventRows.push([r.sessionId, ev.t, String(ev.action).slice(0, 40), String(ev.target).slice(0, 80),
          JSON.stringify(rest).slice(0, 5000)]);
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

// =============================================================
// 読み出し
//   ?check=受付コード         … 生徒の端末が開始前にコードを確かめる
//   ?key=先生用キー&test=ID   … 結果一覧（先生用）
// =============================================================
function doGet(e) {
  const p = (e && e.parameter) || {};

  if (p.check !== undefined) {
    const r = checkReception_(p.check);
    if (r === "bad_code") noteFailure_();
    return json_(r === "ok" ? { ok: true } : { ok: false, error: r });
  }

  const key = PropertiesService.getScriptProperties().getProperty("TEACHER_KEY");
  if (!p.key && !key) return json_({ ok: true, message: "受信の準備ができています" });
  if (!key || p.key !== key) return json_({ ok: false, error: "unauthorized" });
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sheet = ss.getSheetByName(SHEET_RESULTS);
  if (!sheet) return json_({ ok: true, rows: [] });
  const values = sheet.getDataRange().getValues();
  const header = values.shift();
  const rows = values
    .filter(function (v) { return !p.test || v[3] === p.test; })
    .map(function (v) {
      const o = {};
      header.forEach(function (h, i) { o[h] = v[i]; });
      return o;
    });
  return json_({ ok: true, rows: rows });
}

// =============================================================
// シート操作
// =============================================================
function getSheet_(ss, name, header) {
  let sh = ss.getSheetByName(name);
  if (sh) {
    // 列の構成が古いシートは名前を変えて残し、新しく作り直す
    const cur = sh.getRange(1, 1, 1, Math.max(header.length, sh.getLastColumn() || 1)).getValues()[0];
    const same = header.every(function (h, i) { return cur[i] === h; }) && !cur[header.length];
    if (same) return sh;
    sh.setName(name + "（旧 " + Utilities.formatDate(new Date(), Session.getScriptTimeZone(), "MMdd-HHmm") + "）");
  }
  sh = ss.insertSheet(name);
  sh.appendRow(header);
  sh.setFrozenRows(1);
  if (name === SHEET_RESULTS) {
    sh.getRange("A:A").setNumberFormat("yyyy/MM/dd HH:mm:ss"); // 受信日時は時刻まで表示
    sh.getRange("C:C").setNumberFormat("@");                   // 生徒IDは文字列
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

/** 本番モードで、同じ生徒ID・同じテストの提出がすでにあるか */
function hasTestSubmission_(sheet, pendingRows, studentId, testId) {
  const match = function (row) {
    return String(row[2]).replace(/^'/, "") === studentId && row[3] === testId && row[4] === "本番";
  };
  if (pendingRows.some(match)) return true;
  const last = sheet.getLastRow();
  if (last < 2) return false;
  return sheet.getRange(2, 1, last - 1, 5).getValues().some(match);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

/** テストの種類ごとに、サーバー側の採点プログラムで採点し直す */
function verifyByTest_(r) {
  const id = String(r.testId);
  if (id.indexOf("circuit-") === 0 && typeof CircuitGrader !== "undefined") return CircuitGrader.verifySession(r);
  if (id.indexOf("burner-") === 0 && typeof BurnerGrader !== "undefined") return BurnerGrader.verifySession(r);
  if (id.indexOf("microscope-") === 0 && typeof MicroscopeGrader !== "undefined") return MicroscopeGrader.verifySession(r);
  if (id.indexOf("filtration-") === 0 && typeof FiltrationGrader !== "undefined") return FiltrationGrader.verifySession(r);
  if (id.indexOf("cylinder-") === 0 && typeof CylinderGrader !== "undefined") return CylinderGrader.verifySession(r);
  return null;
}

/** 採点プログラムのファイルが貼り付けられていないとき、その名前を返す */
function missingGrader_(r) {
  const id = String(r.testId);
  if (id.indexOf("circuit-") === 0 && typeof CircuitGrader === "undefined") return "Grader.gs がないため端末の得点のまま";
  if (id.indexOf("burner-") === 0 && typeof BurnerGrader === "undefined") return "BurnerGrader.gs がないため端末の得点のまま";
  if (id.indexOf("microscope-") === 0 && typeof MicroscopeGrader === "undefined") return "MicroscopeGrader.gs がないため端末の得点のまま";
  if (id.indexOf("filtration-") === 0 && typeof FiltrationGrader === "undefined") return "FiltrationGrader.gs がないため端末の得点のまま";
  if (id.indexOf("cylinder-") === 0 && typeof CylinderGrader === "undefined") return "CylinderGrader.gs がないため端末の得点のまま";
  return "";
}
