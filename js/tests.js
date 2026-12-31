// =============================================================
// テストと課題の一覧（スタート画面で使う）
// =============================================================
export const TESTS = {
  circuit: {
    title: "電気回路", note: "直列・並列・電流計・電圧計",
    tasks: { series: "直列回路", parallel: "並列回路", ammeter: "電流計", voltmeter: "電圧計" },
  },
  burner: {
    title: "ガスバーナー", note: "点火・炎の調節・消火",
    tasks: { ignite: "火をつけて、炎を調節する", extinguish: "火を消す" },
  },
  microscope: {
    title: "顕微鏡", note: "ピントの合わせ方・高倍率での観察",
    tasks: { low: "低倍率でピントを合わせる", high: "高倍率（400倍）で観察する" },
  },
  filtration: {
    title: "ろ過", note: "泥水のろ過",
    tasks: { filter: "泥水をろ過する" },
  },
  cylinder: {
    title: "メスシリンダー", note: "目盛りの読み方・水のはかりとり",
    tasks: { read: "目盛りを読む", measure: "水をはかりとる" },
  },
};
