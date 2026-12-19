// =============================================================
// ろ過テスト：液の流れのモデルと採点（ブラウザと GAS の両方で動く）
//
// ・ブラウザでは <script src="grader.js"> で読み込み、FiltrationGrader を使う。
// ・GAS では、このファイルの中身を「FiltrationGrader.gs」に貼り付ける。
//   送られてきた操作ログを最初から再生して、端末とは別に採点し直す。
// ・GAS で動くよう、?? や ?. は使わない。
//
// 液の量は mL、長さは mm、角度は度。
// 液の流れは時間とともに変わるので、操作と操作の間を 0.05 秒きざみで
// 同じ計算をくり返して進める（端末とサーバーで同じ結果になる）。
// =============================================================
var FiltrationGrader = (function () {
  const DT = 0.05;             // 計算の時間のきざみ（秒）
  const SRC_V0 = 80;           // はじめにビーカーに入っている泥水（mL）
  const SRC_R = 31.5;          // 注ぐビーカーの内側の半径（mm）
  const SRC_H = 88;            // 注ぐビーカーの内側の深さ（mm）
  const POUR_K = 0.8;          // ビーカーを 1° 余分に傾けるごとに増える、注ぐ速さ（mL/秒）
  const POUR_MAX = 15;         // 注ぐ速さの上限（mL/秒）
  const TILT_MAX = 110;        // ビーカーを傾けられる角度
  const PAPER_CAP = 37.6;      // ろ紙のふちまでの容積（mL）
  const LIMIT_V = 20.7;        // ろ紙の高さの約8分目までの容積（mL）
  const FUNNEL_CAP = 99;       // ろうとのふちまでの容積（mL）
  const DRAIN_WET = 0.3;       // ろ紙をぬらしてぴったりつけたときの、ろ液の出る速さ（1秒にろうとの液のこの割合）
  const DRAIN_DRY = 0.12;      // ぬらしていないとき（すき間があって遅い）
  const DRAIN_NONE = 3;        // ろ紙がないとき（そのまま流れ落ちる）
  const TEAR_V = 6;            // ろ紙の1枚のところに、ガラス棒でこれだけ注ぐと破れる（mL）
  const OMAX = 27.5;           // 受けるビーカーを動かせる量（あしがビーカーの壁につくところ、mm）
  const TOUCH_GAP = 0.6;       // 壁に「ついている」とみなす、すき間
  const TIP_ANGLE = 35;        // あしのとがった方が壁を向いているとみなす角度のずれ
  const TRIPLE_ANGLE = 70;     // ガラス棒の先が3枚のところにあるとみなす角度のずれ
  const TIP0 = 90;             // ろうとを回していないときの、あしのとがった方の向き
  const TRIPLE0 = 180;         // ろ紙の3枚重なっている側の向き（ろうとといっしょに回る）
  const NEED_FILTRATE = 50;    // 集めるろ液の量（mL）

  const TASKS = {
    filter: {
      title: "泥水をろ過する",
      initial: { fold: 0, paperIn: false, wet: false, phi: 0, ox: 0, oy: 0, rod: "desk", theta: 0, src: "desk", tilt: 0 },
    },
  };

  // 操作ではなく、結果として起きたことの記録（再生では使わない）
  const DERIVED = { torn: 1, overflow: 1, spill: 1 };

  const r1 = (v) => Math.round(v * 10) / 10;
  const r2 = (v) => Math.round(v * 100) / 100;
  const norm = (a) => { a = a % 360; return a < 0 ? a + 360 : a; };
  /** 2つの向きのずれ（0〜180°） */
  function angDiff(a, b) {
    const d = norm(a - b);
    return d > 180 ? 360 - d : d;
  }

  // -----------------------------------------------------------
  // 器具の位置関係
  // -----------------------------------------------------------
  /** ろうとのあしのとがった方の向き */
  function tipDir(s) { return norm(s.phi + TIP0); }
  /** ろ紙の3枚の側の向き */
  function tripleDir(s) { return norm(s.phi + TRIPLE0); }
  /** あしのとがった方が、受けるビーカーの内側の壁についているか */
  function touching(s) {
    const d = Math.sqrt(s.ox * s.ox + s.oy * s.oy);
    if (d < OMAX - TOUCH_GAP) return false;
    // ビーカーの中心からあしへ向かう向き（＝あしがつく壁の向き）
    const u = norm(Math.atan2(-s.oy, -s.ox) * 180 / Math.PI);
    return angDiff(u, tipDir(s)) <= TIP_ANGLE;
  }
  /** ガラス棒の先が、ろ紙の3枚重なっているところにあるか */
  function onTriple(s) {
    return angDiff(s.theta, tripleDir(s)) <= TRIPLE_ANGLE;
  }
  /** 注ぐビーカーの液が口まで来る傾き（度） */
  function pourAngle(v) {
    const f = v * 1000 / (Math.PI * SRC_R * SRC_R);
    return Math.atan((SRC_H - f) / SRC_R) * 180 / Math.PI;
  }
  /** 注ぐ速さ（mL/秒） */
  function pourRate(s) {
    if (s.src !== "pour" || s.vSrc <= 0) return 0;
    const ex = s.tilt - pourAngle(s.vSrc);
    return ex > 0 ? Math.min(POUR_MAX, ex * POUR_K) : 0;
  }
  /** ろうとの液の高さ（ろ紙の高さに対する割合、表示用） */
  function levelRatio(v) {
    return Math.cbrt(Math.max(0, v) / PAPER_CAP);
  }

  // -----------------------------------------------------------
  // 状態の再生
  // -----------------------------------------------------------
  function newState(key) {
    const i = TASKS[key].initial;
    return {
      key: key, fold: i.fold, paperIn: i.paperIn, wet: i.wet, phi: i.phi, ox: i.ox, oy: i.oy,
      rod: i.rod, theta: i.theta, src: i.src, tilt: i.tilt,
      vSrc: SRC_V0, vFun: 0, vFil: 0, cloudy: false, torn: false, spilled: 0,
      t: 0, problems: [],
      track: {
        firstPour: null,   // はじめて注いだときのようす
        vPoured: 0,        // 注いだ量
        vNoRod: 0,         // ガラス棒を使わずに注いだ量
        vTriple: 0,        // ガラス棒の先が3枚のところにあるときに注いだ量
        vSingle: 0,        // ガラス棒の先が1枚のところにあるときに注いだ量
        vSplash: 0,        // あしが壁についていないときに出たろ液（はねる）
        maxFun: 0,         // ろうとにたまった液のいちばん多いとき
        overflowed: false,
      },
    };
  }

  function step(s, dt, out) {
    const tr = s.track;
    let p = pourRate(s);
    let dv = Math.min(p * dt, s.vSrc);
    if (dv > 0) {
      s.vSrc -= dv;
      if (s.vSrc < 1e-6) s.vSrc = 0;
      s.vFun += dv;
      tr.vPoured += dv;
      if (!tr.firstPour) tr.firstPour = { wet: s.wet, paper: s.paperIn, t: r2(s.t) };
      if (s.rod === "hand") {
        if (onTriple(s)) tr.vTriple += dv;
        else {
          tr.vSingle += dv;
          if (s.paperIn && !s.torn && tr.vSingle > TEAR_V) { s.torn = true; out.push({ action: "torn" }); }
        }
      } else {
        tr.vNoRod += dv;
      }
    }
    if (s.vFun > FUNNEL_CAP) { // ろうとからあふれる
      const sp = s.vFun - FUNNEL_CAP;
      s.spilled += sp;
      s.vFun = FUNNEL_CAP;
      out.push({ action: "spill" });
    }
    if (s.vFun > tr.maxFun) tr.maxFun = s.vFun;
    if (s.vFun > PAPER_CAP && !tr.overflowed) { tr.overflowed = true; out.push({ action: "overflow" }); }
    if (s.vFun <= 0) return;
    const k = !s.paperIn ? DRAIN_NONE : (s.wet ? DRAIN_WET : DRAIN_DRY);
    let o = s.vFun * k * dt;
    let bypass = 0;
    if (s.vFun > PAPER_CAP) bypass = (s.vFun - PAPER_CAP) * 2 * dt; // ろ紙のふちを越えて、ろうととのすき間を流れる
    let total = Math.min(s.vFun, o + bypass);
    if (!s.paperIn || s.torn || bypass > 0) s.cloudy = true;
    s.vFun -= total;
    if (s.vFun < 0.001) { total += s.vFun; s.vFun = 0; }
    s.vFil += total;
    if (!touching(s)) tr.vSplash += total;
  }

  function idle(s) {
    return s.vFun <= 0 && pourRate(s) <= 0;
  }

  /** 時刻 t まで、液の流れを進める */
  function advance(s, t, out) {
    t = Number(t);
    if (!(t >= s.t - 1e-9)) { s.problems.push("time"); return; }
    if (idle(s)) { s.t = Math.max(s.t, t); return; }
    const n = Math.floor((t - s.t) / DT + 1e-9);
    for (let i = 0; i < n; i++) {
      step(s, DT, out);
      s.t += DT;
      if (idle(s)) break;
    }
    const rem = t - s.t;
    if (rem > 1e-9 && !idle(s)) step(s, rem, out);
    s.t = Math.max(s.t, t);
  }

  /**
   * 操作を1つ反映する。
   * @returns {object[]} 結果として起きたこと（ろ紙が破れた など）
   */
  function apply(s, ev) {
    const out = [];
    if (!ev || DERIVED[ev.action] || ev.derived) return out;
    advance(s, ev.t, out);
    switch (ev.action) {
      case "fold": {
        if (s.paperIn || Number(ev.to) !== s.fold + 1 || s.fold >= 2) { s.problems.push("fold"); break; }
        s.fold++;
        break;
      }
      case "unfold": { // まちがえて折ったときに、ひとつ前にもどす
        if (s.paperIn || Number(ev.to) !== s.fold - 1 || s.fold <= 0) { s.problems.push("unfold"); break; }
        s.fold--;
        break;
      }
      case "insert": {
        if (s.paperIn || s.fold !== 2) { s.problems.push("insert"); break; }
        s.paperIn = true;
        break;
      }
      case "wet": {
        if (!s.paperIn) { s.problems.push("wet"); break; }
        s.wet = true;
        break;
      }
      case "funnel_rot": {
        const from = Number(ev.from), to = Number(ev.to);
        if (Math.abs(from - s.phi) > 0.001 || angDiff(from, to) > 90 + 1e-6) { s.problems.push("funnel_rot"); break; }
        s.phi = r1(norm(to));
        break;
      }
      case "beaker_move": {
        const f = ev.from || [], to = ev.to || [];
        const x = Number(to[0]), y = Number(to[1]);
        if (Math.abs(Number(f[0]) - s.ox) > 0.001 || Math.abs(Number(f[1]) - s.oy) > 0.001 ||
            !(Math.abs(x - s.ox) <= 40 && Math.abs(y - s.oy) <= 40) || Math.sqrt(x * x + y * y) > OMAX + 0.01) {
          s.problems.push("beaker_move");
          break;
        }
        s.ox = r2(x); s.oy = r2(y);
        break;
      }
      case "rod": {
        if (ev.to !== "hand" && ev.to !== "desk") { s.problems.push("rod"); break; }
        s.rod = ev.to;
        break;
      }
      case "rod_move": {
        const from = Number(ev.from), to = Number(ev.to);
        if (s.rod !== "hand" || Math.abs(from - s.theta) > 0.001 || angDiff(from, to) > 90 + 1e-6) { s.problems.push("rod_move"); break; }
        s.theta = r1(norm(to));
        break;
      }
      case "src": {
        if (ev.to !== "pour" && ev.to !== "desk") { s.problems.push("src"); break; }
        s.src = ev.to;
        s.tilt = 0;
        break;
      }
      case "tilt": {
        const from = Number(ev.from), to = Number(ev.to);
        if (s.src !== "pour" || Math.abs(from - s.tilt) > 0.001 || Math.abs(to - from) > 40 + 1e-6 || to < 0 || to > TILT_MAX) {
          s.problems.push("tilt");
          break;
        }
        s.tilt = r1(to);
        break;
      }
      default: break; // start, submit, camera など
    }
    return out;
  }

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
    const poured = tr.vPoured > 0.5;
    return [
      C("wet_first", "液を注ぐ前に、ろ紙を水でぬらして、ろうとにぴったりつけた",
        tr.firstPour && tr.firstPour.paper && tr.firstPour.wet),
      C("tip_wall", "ろうとのあしのとがった方を、ビーカーの内側の壁につけた", s.vFil > 0.5 && tr.vSplash <= 1),
      C("use_rod", "液をガラス棒に伝わらせて注いだ", poured && tr.vNoRod <= 1),
      C("rod_triple", "ガラス棒の先を、ろ紙が重なっている（3枚の）ところに当てた", tr.vTriple > 0.5 && tr.vSingle <= 1),
      C("not_over", "一度にたくさん入れず、液をろ紙の8分目くらいまでにした", poured && tr.maxFun <= LIMIT_V),
      C("result", "ろ液を " + NEED_FILTRATE + " mL 以上集め、ろ液がにごっていない", s.vFil >= NEED_FILTRATE && !s.cloudy),
    ];
  }

  function grade(key, events) {
    return gradeState(key, replay(key, events));
  }

  /** 提出時に記録する、端末側の最後の状態 */
  function snapshot(s) {
    return {
      fold: s.fold, paperIn: s.paperIn, wet: s.wet, phi: s.phi, ox: s.ox, oy: s.oy,
      rod: s.rod, theta: s.theta, src: s.src, tilt: s.tilt,
      vSrc: r1(s.vSrc), vFun: r1(s.vFun), vFil: r1(s.vFil), cloudy: s.cloudy, torn: s.torn,
      touching: touching(s), onTriple: onTriple(s),
    };
  }

  // -----------------------------------------------------------
  // サーバー側での採点し直し
  // -----------------------------------------------------------
  function verifySession(r) {
    const key = String(r.testId).replace(/^filtration-/, "");
    if (String(r.testId).indexOf("filtration-") !== 0 || !TASKS[key]) return null;
    const flags = [];
    const ev = Array.isArray(r.events) ? r.events : [];
    let start = null, submit = null;
    for (let i = 0; i < ev.length; i++) {
      if (!start && ev[i].action === "start") start = ev[i];
      if (ev[i].action === "submit") submit = ev[i];
    }
    if (!start || !submit) return { criteria: [], score: 0, max: 0, flags: ["提出の記録がない"] };
    if (Number(r.durationSec) < 10) flags.push("所要時間が極端に短い");

    const s = replay(key, ev); // 最初の状態は、サーバーの課題設定を使う
    if (s.problems.indexOf("time") >= 0) flags.push("ログの時刻が不自然");
    if (s.problems.some(function (p) { return p !== "time"; })) flags.push("ログの操作が不自然");

    const fin = submit.state || {};
    const snap = snapshot(s);
    const same = ["fold", "paperIn", "wet", "phi", "ox", "oy", "rod", "theta", "src", "tilt", "cloudy", "torn"];
    const near = ["vSrc", "vFun", "vFil"];
    let ok = true;
    for (let i = 0; i < same.length; i++) if (fin[same[i]] !== snap[same[i]]) ok = false;
    for (let i = 0; i < near.length; i++) if (!(Math.abs(Number(fin[near[i]]) - snap[near[i]]) <= 0.5)) ok = false;
    if (!ok) flags.push("ログと提出時の状態が一致しない");

    const criteria = gradeState(key, s);
    const score = criteria.filter(function (c) { return c.passed; }).length;
    if (Number(r.score) !== score) flags.push("端末の得点(" + r.score + ")と不一致");
    return { criteria: criteria, score: score, max: criteria.length, flags: flags };
  }

  return {
    TASKS: TASKS, SRC_V0: SRC_V0, PAPER_CAP: PAPER_CAP, LIMIT_V: LIMIT_V, OMAX: OMAX, TIP0: TIP0, TRIPLE0: TRIPLE0,
    TILT_MAX: TILT_MAX, NEED_FILTRATE: NEED_FILTRATE,
    norm: norm, angDiff: angDiff, touching: touching, onTriple: onTriple, pourAngle: pourAngle, pourRate: pourRate,
    levelRatio: levelRatio, tipDir: tipDir, tripleDir: tripleDir,
    newState: newState, advance: advance, apply: apply, replay: replay, grade: grade, gradeState: gradeState,
    snapshot: snapshot, verifySession: verifySession,
  };
})();
