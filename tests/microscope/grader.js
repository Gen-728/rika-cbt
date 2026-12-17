// =============================================================
// 顕微鏡テスト：見え方のモデルと採点（ブラウザと GAS の両方で動く）
//
// ・ブラウザでは <script src="grader.js"> で読み込み、MicroscopeGrader を使う。
// ・GAS では、このファイルの中身を「MicroscopeGrader.gs」に貼り付ける。
//   送られてきた操作ログを最初から再生して、端末とは別に採点し直す。
// ・GAS で動くよう、?? や ?. は使わない。
//
// 長さはすべて mm。s はステージの高さ（いちばん下が 0、上げると近づく）。
// =============================================================
var MicroscopeGrader = (function () {
  // 対物レンズ（レボルバーの順）。T：ステージがこの高さになると対物レンズに当たる。
  // F：ピントが合うステージの高さ。dof：ピントが合っているとみなす幅。light：明るさの割合。
  const OBJ = [
    { mag: 4, T: 18.0, F: 10.0, dof: 0.3, light: 1.0 },
    { mag: 10, T: 14.0, F: 9.95, dof: 0.12, light: 0.7 },
    { mag: 40, T: 10.6, F: 9.85, dof: 0.05, light: 0.45 },
  ];
  const EYEPIECE = 10;          // 接眼レンズの倍率
  const FIELD_NUMBER = 18;      // 視野数（mm）。視野の直径 = 18 ÷ 対物レンズの倍率
  const STAGE_MAX = 20;         // ステージを上げられる高さ
  const MAX_FOCUS_STEP = 3;     // 1回の記録で動かせるステージの高さ
  const DIA = [0.2, 0.4, 0.6, 0.8, 1.0]; // しぼりの穴（小→大）の明るさ
  const MIRROR_BEST = 35;       // 反射鏡のいちばん明るい角度（度）
  const MIRROR_WIDTH = 30;      // その角度からこれだけずれると真っ暗
  const BRIGHT = 0.35;          // これ以上なら「明るく見えている」
  const PREP_RANGE = 4;         // プレパラートを動かせる範囲（中心から ±mm）
  const TARGET = [0.3, 0.2];    // 見たいもの（ミカヅキモ）の、スライドガラスの中心からの位置
  const NEAR_GAP = 3;           // 横から見て「近づけた」とみなす、対物レンズとの距離
  const UP_IN_EYE_OK = 0.2;     // のぞきながら近づけてもよい量（ほんの少しの調整）

  const TASKS = {
    low: {
      title: "低倍率でピントを合わせる",
      // 10倍の対物レンズ、暗い反射鏡、プレパラートなし から始まる
      initial: { obj: 1, s: 2, mirror: 75, dia: 1, slide: false, clipL: false, clipR: false, px: 0, py: 0 },
    },
    high: {
      title: "高倍率（400倍）で観察する",
      // 40倍でピントが合ったところから。見たいものは視野の端にある
      initial: { obj: 0, s: 10, mirror: 35, dia: 1, slide: true, clipL: true, clipR: true, px: 0.8, py: -0.9 },
    },
  };

  // 操作ではなく、結果として起きたことの記録（再生では使わない）
  const DERIVED = { crash: 1 };

  const r2 = (v) => Math.round(v * 100) / 100;
  const near = (a, b) => Math.abs(a - b) < 0.001;

  // -----------------------------------------------------------
  // 見え方のモデル
  // -----------------------------------------------------------
  function mirrorLight(a) {
    const k = (a - MIRROR_BEST) / MIRROR_WIDTH;
    return Math.max(0, 1 - k * k);
  }
  /** 視野の明るさ（0〜1） */
  function brightness(s) {
    return r2(mirrorLight(s.mirror) * DIA[s.dia] * OBJ[s.obj].light);
  }
  /** 視野の半径（mm、プレパラートの上で） */
  function fieldRadius(obj) {
    return FIELD_NUMBER / OBJ[obj].mag / 2;
  }
  /** ピントのずれ（mm。＋はステージが高すぎる＝近すぎる） */
  function focusError(s) {
    return r2(s.s - OBJ[s.obj].F);
  }
  function inFocus(s) {
    return Math.abs(s.s - OBJ[s.obj].F) <= OBJ[s.obj].dof + 1e-9;
  }
  /** 見たいものの位置（光軸からのずれ、mm）。視野の中では上下左右が逆に見える */
  function targetOffset(s) {
    return [r2(s.px + TARGET[0]), r2(s.py + TARGET[1])];
  }
  function targetDist(s) {
    const o = targetOffset(s);
    return Math.hypot(o[0], o[1]);
  }
  function gap(s) {
    return r2(OBJ[s.obj].T - s.s);
  }

  // -----------------------------------------------------------
  // 状態の再生
  // -----------------------------------------------------------
  function newState(key) {
    const i = TASKS[key].initial;
    return {
      key: key, obj: i.obj, s: i.s, mirror: i.mirror, dia: i.dia, slide: i.slide,
      clipL: i.clipL, clipR: i.clipR, px: i.px, py: i.py, view: "side",
      t: 0, problems: [],
      track: {
        firstEyeObj: null,     // 最初に接眼レンズをのぞいたときの対物レンズ
        brightAtPlace: null,   // プレパラートをのせたとき、明るかったか
        minGapSide: Infinity,  // ピントが合う前に、横から見て近づけた距離（いちばん近いとき）
        firstFocus: null,      // 最初にピントが合ったときのようす
        upInEye: 0,            // のぞきながら近づけた（ステージを上げた）量
        crashed: false,
        revUps: 0, revUpsCentered: 0, // 倍率を上げた回数と、そのとき中央に動かしてあった回数
      },
    };
  }

  function advance(s, t) {
    t = Number(t);
    if (!(t >= s.t)) { s.problems.push("time"); return; }
    s.t = t;
  }

  /** ステージを from→to に動かす。対物レンズに当たると、そこで止まる */
  function moveStage(s, to, out) {
    const tr = s.track;
    const from = s.s;
    const T = OBJ[s.obj].T;
    let end = to;
    if (to >= T) { end = T; tr.crashed = true; out.push({ action: "crash", by: "stage" }); }
    const d = r2(end - from);
    if (d > 0 && s.view === "eyepiece") tr.upInEye = r2(tr.upInEye + d);
    s.s = r2(end);
    if (s.slide && !tr.firstFocus && s.view === "side") tr.minGapSide = Math.min(tr.minGapSide, gap(s));
    // 最初にピントが合った（のぞきながら、ピントの合う高さを通った）
    if (s.slide && !tr.firstFocus && s.view === "eyepiece" && d !== 0) {
      const o = OBJ[s.obj];
      const lo = Math.min(from, s.s), hi = Math.max(from, s.s);
      if (hi >= o.F - o.dof && lo <= o.F + o.dof) {
        tr.firstFocus = {
          down: d < 0,
          clips: s.clipL && s.clipR,
          approached: tr.minGapSide <= NEAR_GAP,
        };
      }
    }
  }

  /**
   * 操作を1つ反映する。
   * @returns {object[]} 結果として起きたこと（対物レンズに当たった など）
   */
  function apply(s, ev) {
    const out = [];
    if (!ev || DERIVED[ev.action] || ev.derived) return out;
    advance(s, ev.t);
    const tr = s.track;
    switch (ev.action) {
      case "view": {
        const mode = ev.target === "eyepiece" ? "eyepiece" : "side";
        if (mode === "eyepiece" && tr.firstEyeObj === null) tr.firstEyeObj = s.obj;
        s.view = mode;
        break;
      }
      case "focus": {
        const from = Number(ev.from), to = Number(ev.to);
        if (!near(from, s.s) || !(Math.abs(to - from) <= MAX_FOCUS_STEP + 1e-9) || to < -1e-9 || to > STAGE_MAX + 1e-9) {
          s.problems.push("focus");
          break;
        }
        moveStage(s, r2(to), out);
        break;
      }
      case "revolver": {
        const from = Number(ev.from), to = Number(ev.to);
        if (from !== s.obj || !(to === (from + 1) % 3 || to === (from + 2) % 3)) { s.problems.push("revolver"); break; }
        if (s.s >= OBJ[to].T) { // 長い対物レンズがプレパラートに当たって回らない
          tr.crashed = true;
          out.push({ action: "crash", by: "revolver" });
          break;
        }
        if (OBJ[to].mag > OBJ[from].mag) {
          tr.revUps++;
          if (s.slide && targetDist(s) <= fieldRadius(to) * 0.5) tr.revUpsCentered++;
        }
        s.obj = to;
        break;
      }
      case "mirror": {
        const from = Number(ev.from), to = Number(ev.to);
        if (!near(from, s.mirror) || !(Math.abs(to - from) <= 30) || to < 0 || to > 90) { s.problems.push("mirror"); break; }
        s.mirror = Math.round(to);
        break;
      }
      case "diaphragm": {
        const from = Number(ev.from), to = Number(ev.to);
        if (from !== s.dia || to !== (from + 1) % DIA.length) { s.problems.push("diaphragm"); break; }
        s.dia = to;
        break;
      }
      case "prep_place": {
        if (s.slide) { s.problems.push("prep_place"); break; }
        s.slide = true; s.px = 0; s.py = 0;
        tr.brightAtPlace = brightness(s) >= BRIGHT;
        break;
      }
      case "clip": {
        if (!s.slide) { s.problems.push("clip"); break; }
        if (ev.target === "clip_l") s.clipL = !!ev.on;
        else if (ev.target === "clip_r") s.clipR = !!ev.on;
        else s.problems.push("clip");
        break;
      }
      case "prep_move": {
        const f = ev.from || [], to = ev.to || [];
        const x = Number(to[0]), y = Number(to[1]);
        if (!s.slide || !near(Number(f[0]), s.px) || !near(Number(f[1]), s.py) ||
            !(Math.abs(x - s.px) <= 3 && Math.abs(y - s.py) <= 3) ||
            Math.abs(x) > PREP_RANGE + 1e-9 || Math.abs(y) > PREP_RANGE + 1e-9) {
          s.problems.push("prep_move");
          break;
        }
        s.px = r2(x); s.py = r2(y);
        break;
      }
      default: break; // start, submit など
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
    const ff = tr.firstFocus;
    const visible = s.slide && targetDist(s) <= fieldRadius(s.obj);
    if (key === "low") {
      return [
        C("low_first", "観察を始めるとき、対物レンズをいちばん低い倍率にした", tr.firstEyeObj === 0),
        C("bright_first", "プレパラートをのせる前に、反射鏡としぼりで視野を明るくした", tr.brightAtPlace === true),
        C("clip", "プレパラートをクリップでとめてから、ピントを合わせた", ff && ff.clips),
        C("side_approach", "横から見ながら、対物レンズとプレパラートを近づけた", ff && ff.approached),
        C("away_focus", "接眼レンズをのぞきながら、対物レンズとプレパラートを離してピントを合わせた",
          ff && ff.down && tr.upInEye <= UP_IN_EYE_OK),
        C("no_crash", "対物レンズをプレパラートにぶつけなかった", !tr.crashed),
        C("result", "最後に、ピントが合い、明るく、ミカヅキモが視野の中に見えている",
          visible && inFocus(s) && brightness(s) >= BRIGHT),
      ];
    }
    if (key === "high") {
      return [
        C("center_first", "見たいものを視野の中央に動かしてから、レボルバーを回して倍率を上げた",
          tr.revUps > 0 && tr.revUpsCentered === tr.revUps),
        C("no_up_eye", "接眼レンズをのぞきながら、対物レンズとプレパラートを近づけなかった", tr.upInEye <= UP_IN_EYE_OK),
        C("no_crash", "対物レンズをプレパラートにぶつけなかった", !tr.crashed),
        C("bright", "400倍で、しぼりや反射鏡を調節して明るくした", s.obj === 2 && brightness(s) >= BRIGHT),
        C("result", "400倍で、ピントが合い、ミカヅキモが視野の中央付近に見えている",
          s.obj === 2 && inFocus(s) && s.slide && targetDist(s) <= fieldRadius(2) * 0.6),
      ];
    }
    return [];
  }

  function grade(key, events) {
    return gradeState(key, replay(key, events));
  }

  /** 提出時に記録する、端末側の最後の状態 */
  function snapshot(s) {
    return {
      obj: s.obj, mag: OBJ[s.obj].mag * EYEPIECE, s: s.s, mirror: s.mirror, dia: s.dia,
      slide: s.slide, clipL: s.clipL, clipR: s.clipR, px: s.px, py: s.py,
      focus: s.slide ? focusError(s) : null, bright: brightness(s),
    };
  }

  // -----------------------------------------------------------
  // サーバー側での採点し直し
  // -----------------------------------------------------------
  function verifySession(r) {
    const key = String(r.testId).replace(/^microscope-/, "");
    if (String(r.testId).indexOf("microscope-") !== 0 || !TASKS[key]) return null;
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
    const keys = ["obj", "s", "mirror", "dia", "slide", "clipL", "clipR", "px", "py"];
    for (let i = 0; i < keys.length; i++) {
      if (fin[keys[i]] !== snap[keys[i]]) { flags.push("ログと提出時の状態が一致しない"); break; }
    }

    const criteria = gradeState(key, s);
    const score = criteria.filter(function (c) { return c.passed; }).length;
    if (Number(r.score) !== score) flags.push("端末の得点(" + r.score + ")と不一致");
    return { criteria: criteria, score: score, max: criteria.length, flags: flags };
  }

  return {
    OBJ: OBJ, EYEPIECE: EYEPIECE, DIA: DIA, TASKS: TASKS, TARGET: TARGET, BRIGHT: BRIGHT,
    STAGE_MAX: STAGE_MAX, PREP_RANGE: PREP_RANGE,
    brightness: brightness, fieldRadius: fieldRadius, focusError: focusError, inFocus: inFocus,
    targetOffset: targetOffset, gap: gap, mirrorLight: mirrorLight,
    newState: newState, apply: apply, replay: replay, grade: grade, gradeState: gradeState,
    snapshot: snapshot, verifySession: verifySession,
  };
})();
