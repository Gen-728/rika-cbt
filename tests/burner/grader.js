// =============================================================
// ガスバーナーテスト：炎のモデルと採点（ブラウザと GAS の両方で動く）
//
// ・ブラウザでは <script src="grader.js"> で読み込み、BurnerGrader を使う。
// ・GAS では、このファイルの中身を「BurnerGrader.gs」に貼り付ける。
//   送られてきた操作ログを最初から再生して、端末とは別に採点し直す。
// ・GAS で動くよう、?? や ?. は使わない。
//
// 状態は操作ログ（イベント）を順に apply() して作る。画面の表示も
// 採点も同じ apply() を通るので、端末とサーバーの結果は必ず一致する。
// =============================================================
var BurnerGrader = (function () {
  const STEP = 0.05;        // ねじは 1/20 回転ずつ動く
  const MAX_TURNS = 3;      // ねじを開けられる最大の回転数
  const GAS_FULL = 1.5;     // ガス調節ねじをこれ以上開けてもガスは増えない（回転数）
  const AIR_FULL = 2;       // 空気調節ねじも同様
  const FLAME_MAX_CM = 15;  // ガスがいちばん多いときの炎の高さ
  const BLOWOUT = 1.4;      // 空気の割合がこれを超えると炎が浮き上がって消える
  const BLUE_MIN = 0.8;     // 青い炎（適正）になる空気の割合
  const YELLOW_MAX = 0.45;  // これより少ないと、赤っぽい（黄色い）炎
  const UNBURNT_LIMIT = 3;  // 火のついていないガスを出してよい時間（秒）の目安
  const SIZE_OK = [7, 13];  // 「約10cm」とみなす炎の高さ（cm）

  // 課題ごとの最初の状態
  const TASKS = {
    ignite: {
      title: "火をつけて、炎を調節する",
      // ねじは少し開いた状態から始まる（確かめて閉めるところから見る）
      initial: { tap: false, cock: false, gas: 0.3, air: 0.6, lit: false },
    },
    extinguish: {
      title: "火を消す",
      initial: { tap: true, cock: true, gas: 1.0, air: 1.4, lit: true },
    },
  };

  // 操作ではなく、結果として起きたことの記録（再生では使わない）
  const DERIVED = { ignite: 1, flame_out: 1, boom: 1, co_rotate: 1, rotate_blocked: 1, gas_smell: 1 };

  const round = (v) => Math.round(v * 100) / 100;
  const clamp = (v) => Math.min(MAX_TURNS, Math.max(0, round(v)));

  // -----------------------------------------------------------
  // 炎のモデル
  // -----------------------------------------------------------
  /** バーナーから出るガスの量（0〜1）。元栓とコックの両方が開いているときだけ出る */
  function flow(s) {
    return s.tap && s.cock ? Math.min(s.gas, GAS_FULL) / GAS_FULL : 0;
  }
  /** ガスに対する空気の割合 */
  function airRatio(s) {
    const q = flow(s);
    return q > 0 ? (Math.min(s.air, AIR_FULL) / AIR_FULL) / q : 0;
  }
  /** 炎のようす：yellow（赤い炎）/ mixed（少し黄色い）/ blue（適正）/ blowout（空気が多すぎ） */
  function flameKind(s) {
    const r = airRatio(s);
    if (r > BLOWOUT) return "blowout";
    if (r >= BLUE_MIN) return "blue";
    if (r >= YELLOW_MAX) return "mixed";
    return "yellow";
  }
  /** 炎の高さ（cm） */
  function flameHeight(s) {
    return s.lit ? round(FLAME_MAX_CM * flow(s)) : 0;
  }

  // -----------------------------------------------------------
  // 状態の再生
  // -----------------------------------------------------------
  function newState(key) {
    const init = TASKS[key].initial;
    return {
      key: key, tap: init.tap, cock: init.cock, gas: init.gas, air: init.air, lit: init.lit,
      held: false, match: "none", near: false,
      t: 0, unburntStart: null, unburntTotal: 0, boom: false, problems: [],
      track: newTrack(key, init),
    };
  }

  // 採点に使う記録
  function newTrack(key, init) {
    return {
      screwsClosedAtOpen: null,        // 最初に元栓かコックを開けたとき、両方のねじが閉まっていたか
      tapOpened: false, cockOpened: false,
      cockOpenedBeforeTap: false,      // 元栓が閉じたままコックを開けたか
      gasOpenedBeforeSupply: false,    // 元栓かコックが閉じたままガス調節ねじを開けたか
      flowStarts: 0, flowStartsLit: 0, // ガスが出始めた回数と、そのとき火がついた回数
      airOpenHeld: 0, airOpenUnheld: 0,// 火がついているときに空気調節ねじを開けた回数（押さえあり／なし）
      gasClosedBeforeAir: false,       // 空気調節ねじが開いたままガス調節ねじを閉めたか
      gasClosed: 0,                    // ガス調節ねじを閉める向きに回した回数
      cockClosedWithGasOpen: false,    // ガス調節ねじが開いたままコックを閉めたか
      cockClosed: 0,
      tapClosedWithCockOpen: false,    // コックが開いたまま元栓を閉めたか
      tapClosed: 0,
    };
  }

  /** 時間を進める（火のついていないガスが出ている時間を数える） */
  function advance(s, t) {
    t = Number(t);
    if (!(t >= s.t)) { s.problems.push("time"); return; }
    if (!s.lit && flow(s) > 0) s.unburntTotal += t - s.t;
    s.t = t;
  }

  /** 操作のあとに自然に起きること（着火・消火） */
  function settle(s, out) {
    const q = flow(s);
    const kind = flameKind(s);
    if (s.lit && (q <= 0 || kind === "blowout")) {
      s.lit = false;
      out.push({ action: "flame_out", reason: q <= 0 ? "gas" : "air" });
    }
    if (!s.lit && q > 0 && s.match === "lit" && s.near && kind !== "blowout") {
      const run = s.unburntStart == null ? 0 : round(s.t - s.unburntStart);
      s.lit = true;
      s.match = "none"; // 火がついたらマッチは置く
      s.near = false;
      out.push({ action: "ignite", unburnt: run });
      if (run >= UNBURNT_LIMIT) { s.boom = true; out.push({ action: "boom" }); }
    }
    if (!s.lit && q > 0) { if (s.unburntStart == null) s.unburntStart = s.t; }
    else s.unburntStart = null;
  }

  /**
   * 操作を1つ反映する。
   * @returns {object[]} 結果として起きたこと（着火など）
   */
  function apply(s, ev) {
    const out = [];
    if (!ev || DERIVED[ev.action] || ev.derived) return out;
    advance(s, ev.t);
    const tr = s.track;
    const flowBefore = flow(s);

    switch (ev.action) {
      case "rotate": {
        const target = ev.target === "air" ? "air" : ev.target === "gas" ? "gas" : null;
        if (!target) { s.problems.push("target"); break; }
        const from = Number(ev.from), to = Number(ev.to);
        if (Math.abs(from - s[target]) > 0.001 || !(Math.abs(Math.abs(to - from) - STEP) < 0.001) ||
            to < -0.001 || to > MAX_TURNS + 0.001) {
          s.problems.push("rotate");
          break;
        }
        const delta = round(to - from);
        if (target === "gas") {
          if (delta > 0 && s.gas === 0 && !(s.tap && s.cock)) tr.gasOpenedBeforeSupply = true;
          if (delta < 0) {
            tr.gasClosed++;
            if (s.air > 0) tr.gasClosedBeforeAir = true;
          }
          s.gas = clamp(to);
        } else {
          if (delta > 0 && s.lit) { if (s.held) tr.airOpenHeld++; else tr.airOpenUnheld++; }
          s.air = clamp(to);
          // ガス調節ねじを押さえていないと、いっしょに回ってしまう
          if (!s.held) {
            const g = clamp(s.gas + delta);
            if (g !== s.gas) {
              if (delta < 0) { tr.gasClosed++; if (s.air > 0) tr.gasClosedBeforeAir = true; }
              s.gas = g;
              out.push({ action: "co_rotate", target: "gas", to: g });
            }
          }
        }
        break;
      }
      case "valve": { // 元栓
        const open = !!ev.open;
        if (open && !s.tap) {
          if (tr.screwsClosedAtOpen == null) tr.screwsClosedAtOpen = s.gas === 0 && s.air === 0;
          tr.tapOpened = true;
        }
        if (!open && s.tap) {
          tr.tapClosed++;
          if (s.cock) tr.tapClosedWithCockOpen = true;
        }
        s.tap = open;
        break;
      }
      case "cock": { // バーナーのコック
        const open = !!ev.open;
        if (open && !s.cock) {
          if (tr.screwsClosedAtOpen == null) tr.screwsClosedAtOpen = s.gas === 0 && s.air === 0;
          if (!s.tap) tr.cockOpenedBeforeTap = true;
          tr.cockOpened = true;
        }
        if (!open && s.cock) {
          tr.cockClosed++;
          if (s.gas > 0) tr.cockClosedWithGasOpen = true;
        }
        s.cock = open;
        break;
      }
      case "hold": s.held = !!ev.on; break;
      case "match_strike": s.match = "lit"; s.near = false; break;
      case "match_move": if (s.match === "lit") s.near = !!ev.near; break;
      case "match_drop": s.match = "none"; s.near = false; break;
      default: break; // start, view, submit など
    }

    settle(s, out);
    if (flowBefore <= 0 && flow(s) > 0) {
      tr.flowStarts++;
      if (s.lit) tr.flowStartsLit++;
    }
    return out;
  }

  /** 操作ログを最初から再生して、最後の状態を返す */
  function replay(key, events) {
    const s = newState(key);
    for (let i = 0; i < events.length; i++) apply(s, events[i]);
    return s;
  }

  // -----------------------------------------------------------
  // 採点
  // -----------------------------------------------------------
  const C = (id, label, passed) => ({ id: id, label: label, passed: !!passed });

  function gradeState(key, s) {
    const tr = s.track;
    if (key === "ignite") {
      const h = flameHeight(s);
      return [
        C("closed_first", "元栓とコックを開ける前に、2つのねじが閉まっているか確かめた", tr.screwsClosedAtOpen === true),
        C("open_order", "元栓 → コック → ガス調節ねじ の順に開けた",
          tr.tapOpened && tr.cockOpened && !tr.cockOpenedBeforeTap && !tr.gasOpenedBeforeSupply),
        C("match_first", "マッチの火を近づけてから、ガスを出した",
          tr.flowStarts > 0 && tr.flowStartsLit === tr.flowStarts),
        C("no_unburnt", "火のついていないガスを出しつづけなかった",
          s.unburntTotal < UNBURNT_LIMIT && !s.boom),
        C("hold_gas", "空気調節ねじを開けるとき、ガス調節ねじを押さえた",
          tr.airOpenHeld > 0 && tr.airOpenUnheld === 0),
        C("size", "炎の大きさを約10cmにした", s.lit && h >= SIZE_OK[0] && h <= SIZE_OK[1]),
        C("blue", "青い炎（適正な炎）にした", s.lit && flameKind(s) === "blue"),
      ];
    }
    if (key === "extinguish") {
      return [
        C("air_first", "空気調節ねじを閉めてから、ガス調節ねじを閉めた",
          tr.gasClosed > 0 && !tr.gasClosedBeforeAir),
        C("close_order", "ガス調節ねじ → コック → 元栓 の順に閉めた",
          tr.cockClosed > 0 && tr.tapClosed > 0 && !tr.cockClosedWithGasOpen && !tr.tapClosedWithCockOpen),
        C("all_closed", "最後に、2つのねじ・コック・元栓がすべて閉まっている",
          !s.tap && !s.cock && s.gas === 0 && s.air === 0),
        C("no_unburnt", "火のついていないガスを出しつづけなかった", s.unburntTotal < UNBURNT_LIMIT),
      ];
    }
    return [];
  }

  /** ブラウザ用：操作ログから採点する */
  function grade(key, events) {
    const s = replay(key, events);
    return gradeState(key, s);
  }

  /** 提出時に記録する、端末側の最後の状態 */
  function snapshot(s) {
    return { tap: s.tap, cock: s.cock, gas: s.gas, air: s.air, lit: s.lit, height: flameHeight(s), kind: s.lit ? flameKind(s) : "none" };
  }

  // -----------------------------------------------------------
  // サーバー側での採点し直し
  // -----------------------------------------------------------
  /**
   * @returns {{criteria, score, max, flags}|null}  ガスバーナー以外のテストは null
   */
  function verifySession(r) {
    const key = String(r.testId).replace(/^burner-/, "");
    if (String(r.testId).indexOf("burner-") !== 0 || !TASKS[key]) return null;
    const flags = [];
    const ev = Array.isArray(r.events) ? r.events : [];
    let start = null, submit = null;
    for (let i = 0; i < ev.length; i++) {
      if (!start && ev[i].action === "start") start = ev[i];
      if (ev[i].action === "submit") submit = ev[i];
    }
    if (!start || !submit) return { criteria: [], score: 0, max: 0, flags: ["提出の記録がない"] };
    if (Number(r.durationSec) < 10) flags.push("所要時間が極端に短い");

    // 最初の状態は、端末の記録ではなくサーバーの課題設定を使う
    const s = replay(key, ev);
    if (s.problems.indexOf("time") >= 0) flags.push("ログの時刻が不自然");
    if (s.problems.some((p) => p !== "time")) flags.push("ログの操作が不自然");

    const fin = submit.state || {};
    const snap = snapshot(s);
    if (fin.tap !== snap.tap || fin.cock !== snap.cock || Number(fin.gas) !== snap.gas || Number(fin.air) !== snap.air || fin.lit !== snap.lit) {
      flags.push("ログと提出時の状態が一致しない");
    }

    const criteria = gradeState(key, s);
    const score = criteria.filter((c) => c.passed).length;
    if (Number(r.score) !== score) flags.push("端末の得点(" + r.score + ")と不一致");
    return { criteria: criteria, score: score, max: criteria.length, flags: flags };
  }

  return {
    STEP: STEP, MAX_TURNS: MAX_TURNS, TASKS: TASKS, UNBURNT_LIMIT: UNBURNT_LIMIT,
    flow: flow, airRatio: airRatio, flameKind: flameKind, flameHeight: flameHeight,
    newState: newState, apply: apply, replay: replay, grade: grade, gradeState: gradeState,
    snapshot: snapshot, verifySession: verifySession,
  };
})();
