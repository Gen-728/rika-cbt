// =============================================================
// 設定ファイル（各学校で書き換えるのはここだけ）
// =============================================================
export const CONFIG = {
  // Google Apps Script を「ウェブアプリ」としてデプロイしたときのURL。
  // 空のままだと、データは端末内（ブラウザ）にだけ保存されます（練習・動作確認用）。
  // 設定方法は docs/GAS設定手順.md を参照。
  GAS_URL: "https://script.google.com/macros/s/AKfycbyNSYHs_3eEf8O9ocoJlcpuOh1IDE1dJ8dCoB__P8-dpgBj0cqrgzNLWME94FWRSuPk/exec",

  // アプリのバージョン（ログに記録され、後から問題の版を区別できる）
  APP_VERSION: "0.1.0",
};
