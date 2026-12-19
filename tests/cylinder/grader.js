// =============================================================
// メスシリンダーテスト：液の量のモデルと採点（ブラウザと GAS の両方で動く）
//
// ・ブラウザでは <script src="grader.js"> で読み込み、CylinderGrader を使う。
// ・GAS では、このファイルの中身を「CylinderGrader.gs」に貼り付ける。
//   送られてきた操作ログを最初から再生して、端末とは別に採点し直す。
// ・GAS で動くよう、?? や ?. は使わない。
//
// 液の量は mL、長さは mm。
// 注ぐ・ピペットで出し入れする量は「押していた時間 × 速さ」で決まるので、
// 端末とサーバーで同じ計算をすれば、同じ量になる。
// =============================================================
var CylinderGrader = (function () {
  const R_IN = 13.8;                                   // メスシリンダーの内側の半径（mm）
  const MM_PER_ML = 1000 / (Math.PI * R_IN * R_IN);    // 1 mL あたりの液面の高さ（約 1.671 mm）
  const Z0 = 10;                                       // 内側の底の高さ（0 mL の液面、モデルの座標）
  const CAP = 112;                                     // これ以上入れるとあふれる（mL）
  const RISE = 1.8;                                    // 液面がふちで上がる高さ（mm）
  const RISE_ML = RISE / MM_PER_ML;                    // その分の目盛り（約 1.1 mL）
  const EYE_MIN = 0, EYE_MAX = 320;                    // 目の高さを動かせる範囲（mm）
  const EYE_TOL = 12;                                  // 目の高さが液面と「同じ」とみなすずれ（mm）
  const LIFT = 70;                                     // メスシリンダーを手に持ったときに上がる高さ（mm）
  const POUR = 6;                                      // ビーカーから注ぐ速さ（mL/秒）
  const BEAKER_V0 = 120;                               // ビーカーの水（mL）
  const PIP_CAP = 2;                                   // こまごめピペットに入る量（mL）
  const DROP = 0.05;                                   // ゴム球を押したときに、はじめに出る1滴（mL）
  const SQUEEZE = 0.6;                                 // ゴム球を押し続けたときに出る速さ（mL/秒）
  const SUCK = 1;                                      // 吸い上げる速さ（mL/秒）
  const READ_TOL = 0.2;                                // 読み取り・はかりとりの許容差（mL）

  const TASKS = {
    read: { title: "メスシリンダーの目盛りを読む" },
    measure: { title: "水をはかりとる" },
  };

  const r1 = (v) => Math.round(v * 10) / 10;
  const r2 = (v) => Math.round(v * 100) / 100;
  const r3 = (v) => Math.round(v * 1000) / 1000;

  /** 液の量（mL）に対する、液面のいちばん低いところの高さ（モデルの座標、mm） */
  function levelZ(v) { return Z0 + v * MM_PER_ML; }

  /** 出題の値がきまりどおりか（read：15.0〜95.0 の小数第1位、measure：25〜75 の整数） */
  function validSetup(key, d) {
    if (key === "read") {
      const v = Number(d.v0);
      return isFinite(v) && v >= 15 && v <= 95 && Math.abs(v * 10 - Math.round(v * 10)) < 1e-6;
    }
    if (key === "measure") {
      const t = Number(d.target);
      return isFinite(t) && t >= 25 && t <= 75 && Math.round(t) === t;
    }
    return false;
  }

  /** 出題の値を決める（端末で使う） */
  function makeSetup(key, rnd) {
    rnd = rnd || Math.random;
    if (key === "read") {
      let v;
      do { v = r1(15 + Math.floor(rnd() * 801) / 10); } while (Math.abs(v - Math.round(v)) < 0.05); // ちょうどの値はさける
      return { v0: v };
    }
    return { target: 25 + Math.floor(rnd() * 51) };
  }

  // -----------------------------------------------------------
  // 状態の再生
  // -----------------------------------------------------------
  function newState(key, setup) {
    const read = key === "read";
    return {
      key: key,
      v0: read ? Number(setup.v0) : 0,
      target: read ? null : Number(setup.target),
      vCyl: read ? Number(setup.v0) : 0,
      vBeaker: read ? 0 : BEAKER_V0,
      vPip: 0,
      hand: "none",      // none | beaker | pipette | cyl
      tip: "beaker",     // ピペットの先がどこにあるか（beaker | cyl）
      flow: "",          // pour | squeeze | suck（押している間だけ）
      eye: 150, zoom: false,
      spilled: 0,
      t: 0, problems: [],
      track: {
        beakerMax: 0,    // ビーカーから注いだ直後の液の量のいちばん多いとき
        pipAfter: 0,     // 最後にビーカーから注いだ後に、ピペットでメスシリンダーに出し入れした量
        pours: 0,
      },
    };
  }

  function addCyl(s, dv, out) {
    s.vCyl += dv;
    if (s.vCyl > CAP) {
      s.spilled += s.vCyl - CAP;
      s.vCyl = CAP;
      out.push({ action: "spill" });
    }
    if (s.vCyl < 0) s.vCyl = 0;
  }

  /** 時刻 t まで、押している間の流れを進める */
  function advance(s, t, out) {
    const dt = t - s.t;
    if (!(dt > 0)) return;
    const tr = s.track;
    if (s.flow === "pour" && s.hand === "beaker") {
      const dv = Math.min(POUR * dt, s.vBeaker);
      s.vBeaker -= dv;
      addCyl(s, dv, out);
      if (s.vCyl > tr.beakerMax) tr.beakerMax = s.vCyl;
    } else if (s.flow === "squeeze" && s.hand === "pipette") {
      const dv = Math.min(SQUEEZE * dt, s.vPip);
      s.vPip -= dv;
      if (s.tip === "cyl") { addCyl(s, dv, out); tr.pipAfter += dv; } else s.vBeaker += dv;
    } else if (s.flow === "suck" && s.hand === "pipette") {
      const from = s.tip === "cyl" ? s.vCyl : s.vBeaker;
      const dv = Math.min(SUCK * dt, PIP_CAP - s.vPip, from);
      s.vPip += dv;
      if (s.tip === "cyl") { s.vCyl -= dv; tr.pipAfter += dv; } else s.vBeaker -= dv;
    }
    s.vCyl = Math.max(0, s.vCyl);
    s.t = t;
  }

  /** 1つの操作を状態に反映する。結果として起きたこと（あふれた など）を返す */
  function apply(s, ev) {
    const out = [];
    const t = Number(ev.t);
    if (!(t >= s.t - 1e-6)) s.problems.push("time");
    else advance(s, t, out);
    const holdingFlow = s.flow !== "";
    switch (ev.action) {
      case "eye": {
        const z = Number(ev.to);
        if (!(z >= EYE_MIN && z <= EYE_MAX)) { s.problems.push("eye"); break; }
        s.eye = r1(z);
        break;
      }
      case "zoom": s.zoom = !!ev.on; break;
      case "hold": { // 器具を持つ／置く
        const what = String(ev.what);
        if (holdingFlow) { s.problems.push("hold"); break; }
        if (what === "none") { s.hand = "none"; break; }
        if (s.hand !== "none" || ["beaker", "pipette", "cyl"].indexOf(what) < 0 ||
            (s.key === "read" && what !== "cyl")) { s.problems.push("hold"); break; }
        s.hand = what;
        if (what === "pipette") s.tip = "beaker";
        break;
      }
      case "tip": { // ピペットの先を動かす
        if (s.hand !== "pipette" || holdingFlow || (ev.to !== "beaker" && ev.to !== "cyl")) { s.problems.push("tip"); break; }
        s.tip = ev.to;
        break;
      }
      case "pour_start": {
        if (s.hand !== "beaker" || holdingFlow) { s.problems.push("pour"); break; }
        s.flow = "pour";
        s.track.pours++;
        s.track.pipAfter = 0;
        break;
      }
      case "squeeze_start": {
        if (s.hand !== "pipette" || holdingFlow) { s.problems.push("squeeze"); break; }
        s.flow = "squeeze";
        const dv = Math.min(DROP, s.vPip); // はじめの1滴
        s.vPip -= dv;
        if (s.tip === "cyl") { addCyl(s, dv, out); s.track.pipAfter += dv; } else s.vBeaker += dv;
        break;
      }
      case "suck_start": {
        if (s.hand !== "pipette" || holdingFlow) { s.problems.push("suck"); break; }
        s.flow = "suck";
        break;
      }
      case "pour_stop": case "squeeze_stop": case "suck_stop": {
        if (s.flow + "_stop" !== ev.action) { s.problems.push("stop"); break; }
        s.flow = "";
        break;
      }
      default: break; // start, submit, camera など
    }
    return out;
  }

  function findStart(events) {
    for (let i = 0; i < events.length; i++) if (events[i].action === "start") return events[i];
    return null;
  }

  function replay(key, events, setup) {
    const st = findStart(events);
    const s = newState(key, setup || (st && st.setup) || {});
    for (let i = 0; i < events.length; i++) apply(s, events[i]);
    return s;
  }

  // -----------------------------------------------------------
  // 採点
  // -----------------------------------------------------------
  const C = (id, label, passed) => ({ id: id, label: label, passed: !!passed });

  /** 目の高さと、液面のいちばん低いところの高さのずれ（mm） */
  function eyeGap(s) {
    const lift = s.hand === "cyl" ? LIFT : 0;
    return s.eye - (levelZ(s.vCyl) + lift);
  }

  function gradeState(key, s, answer) {
    const onDesk = s.hand !== "cyl";
    const eyeOk = onDesk && Math.abs(eyeGap(s)) <= EYE_TOL;
    if (key === "read") {
      const str = String(answer === undefined || answer === null ? "" : answer).trim();
      const a = Number(str);
      const has = str !== "" && isFinite(a);
      const v = s.v0;
      return [
        C("on_desk", "メスシリンダーを水平な机に置いたまま読んだ", onDesk),
        C("eye_level", "目の高さを液面と同じにして読んだ", eyeOk),
        C("bottom", "液面のへこんだ、いちばん低いところを読んだ",
          has && Math.abs(a - v) <= 0.6 && Math.abs(a - v) < Math.abs(a - (v + RISE_ML))),
        C("tenth", "最小目盛りの 1/10 まで（小数第1位まで）読んだ", /^\d{1,3}\.\d$/.test(str)),
        C("value", "正しく読めた（±" + READ_TOL + " mL）", has && Math.abs(a - v) <= READ_TOL + 1e-9),
      ];
    }
    const tr = s.track;
    return [
      C("on_desk", "メスシリンダーを水平な机に置いて、液を入れて読んだ", onDesk && tr.pours > 0),
      C("pipette", "目標の少し手前までビーカーで入れ、こまごめピペットで合わせた",
        tr.pours > 0 && tr.beakerMax <= s.target + READ_TOL && tr.pipAfter >= 0.04),
      C("eye_level", "最後に、目の高さを液面と同じにして確かめた", eyeOk),
      C("value", "目標の量（" + s.target + ".0 mL）を正しくはかりとれた（±" + READ_TOL + " mL）",
        Math.abs(s.vCyl - s.target) <= READ_TOL + 1e-9 && s.spilled === 0),
    ];
  }

  function submitEvent(events) {
    let sub = null;
    for (let i = 0; i < events.length; i++) if (events[i].action === "submit") sub = events[i];
    return sub;
  }

  function grade(key, events) {
    const sub = submitEvent(events);
    return gradeState(key, replay(key, events), sub ? sub.answer : "");
  }

  /** 提出時に記録する、端末側の最後の状態 */
  function snapshot(s) {
    return {
      vCyl: r3(s.vCyl), vBeaker: r2(s.vBeaker), vPip: r3(s.vPip), hand: s.hand, tip: s.tip, flow: s.flow,
      eye: s.eye, zoom: s.zoom, spilled: r2(s.spilled), eyeGap: r1(eyeGap(s)),
    };
  }

  // -----------------------------------------------------------
  // サーバー側での採点し直し
  // -----------------------------------------------------------
  function verifySession(r) {
    const key = String(r.testId).replace(/^cylinder-/, "");
    if (String(r.testId).indexOf("cylinder-") !== 0 || !TASKS[key]) return null;
    const flags = [];
    const ev = Array.isArray(r.events) ? r.events : [];
    const start = findStart(ev), submit = submitEvent(ev);
    if (!start || !submit) return { criteria: [], score: 0, max: 0, flags: ["提出の記録がない"] };
    if (Number(r.durationSec) < 5) flags.push("所要時間が極端に短い");
    const setup = start.setup || {};
    if (!validSetup(key, setup)) flags.push("出題の値が不自然");

    const s = replay(key, ev, setup);
    if (s.problems.indexOf("time") >= 0) flags.push("ログの時刻が不自然");
    if (s.problems.some(function (p) { return p !== "time"; })) flags.push("ログの操作が不自然");

    const fin = submit.state || {};
    const snap = snapshot(s);
    const same = ["hand", "tip", "flow", "eye", "zoom"];
    const near = ["vCyl", "vBeaker", "vPip"];
    let ok = true;
    for (let i = 0; i < same.length; i++) if (fin[same[i]] !== snap[same[i]]) ok = false;
    for (let i = 0; i < near.length; i++) if (!(Math.abs(Number(fin[near[i]]) - snap[near[i]]) <= 0.01)) ok = false;
    if (!ok) flags.push("ログと提出時の状態が一致しない");

    const criteria = gradeState(key, s, submit.answer);
    const score = criteria.filter(function (c) { return c.passed; }).length;
    if (Number(r.score) !== score) flags.push("端末の得点(" + r.score + ")と不一致");
    return { criteria: criteria, score: score, max: criteria.length, flags: flags };
  }

  return {
    TASKS: TASKS, R_IN: R_IN, MM_PER_ML: MM_PER_ML, Z0: Z0, CAP: CAP, RISE: RISE, RISE_ML: RISE_ML,
    EYE_MIN: EYE_MIN, EYE_MAX: EYE_MAX, EYE_TOL: EYE_TOL, LIFT: LIFT, PIP_CAP: PIP_CAP, BEAKER_V0: BEAKER_V0,
    levelZ: levelZ, validSetup: validSetup, makeSetup: makeSetup, eyeGap: eyeGap,
    newState: newState, advance: advance, apply: apply, replay: replay, grade: grade, gradeState: gradeState,
    snapshot: snapshot, verifySession: verifySession,
  };
})();
