// =============================================================
// 顕微鏡テスト：3D表示・接眼レンズの視野・操作
// URL: tests/microscope/index.html?sid=2-3-15&tasks=low,high
//
// 3Dモデルは SolidCraft で作った assets/models/microscope.glb。
// モデルの中は mm 単位・Z軸が上。生徒はアーム側（+X）から接眼レンズをのぞく。
// プレパラートの位置（px, py）は「生徒から見て 右・奥」が＋。
// =============================================================
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { Session, pendingCount, retrySend, lastSendError, checkCode, setCode } from "../../js/logger.js";
import { params, sid, MODE, PRACTICE, pickTasks, backUrl, answerButton, bindAnswer, practiceResult, practiceEnd } from "../../js/page.js";
import { PinchZoom } from "../../js/pinch.js";

const G = globalThis.MicroscopeGrader;
const TASK_ORDER = ["low", "high"];
const taskKeys = pickTasks(TASK_ORDER);
const TOUCH = navigator.maxTouchPoints > 0;

const TEXT = {
  low: "池の水のプレパラートで、<b>ミカヅキモ</b>を観察します。顕微鏡を正しく使って、<b>低い倍率</b>でミカヅキモにピントを合わせましょう。終わったら「できた」を押します。",
  high: "視野に見えているミカヅキモを、<b>400倍</b>で観察します。ミカヅキモが<b>視野の中央</b>に、はっきり見えるようにしましょう。終わったら「できた」を押します。",
};

const panel = document.getElementById("panel");
const canvas = document.getElementById("view");
const stageEl = document.getElementById("stage");
const toastEl = document.getElementById("toast");
const modalEl = document.getElementById("modal");
const eyeEl = document.getElementById("eye");
const eyeCanvas = document.getElementById("eyeView");
const padEl = document.getElementById("pad");
const padCanvas = document.getElementById("padView");
const knobDrum = document.getElementById("knobDrum");
const mirrorDrum = document.getElementById("mirrorDrum");

const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

// ------------------------------------------------------------
// 3D の準備
// ------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
const scene = new THREE.Scene();
scene.background = new THREE.Color(0xe6eaef);
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
scene.add(new THREE.HemisphereLight(0xffffff, 0x8a8070, 0.8));
const sun = new THREE.DirectionalLight(0xffffff, 1.2);
sun.position.set(0.3, 0.8, 0.5);
scene.add(sun);
const camera = new THREE.PerspectiveCamera(35, 1, 0.005, 10);

let root;
const P = {};
let stageGroup, slideGroup, revolverPivot, diaPivot, mirrorPivot, knobPivot;
const clipPivot = {};
const proxies = [];

// 対物レンズとプレパラートのすき間も見えるよう、少し低いところから見る
const VIEW = { target: [2, 0, 116], dir: [0.25, -1, 0.18], half: [100, 122] };

const NAMES = ["stand", "head", "eyepiece", "revolver", "obj4", "obj10", "obj40", "stage", "diaphragm",
  "slide", "cover", "label", "clip_l", "clip_r", "mirror", "knob"];

async function loadModel() {
  const gltf = await new GLTFLoader().loadAsync("../../assets/models/microscope.glb");
  scene.add(gltf.scene);
  root = gltf.scene.getObjectByName("stand").parent; // mm→m・Z上→Y上 の変換を持つノード
  scene.updateMatrixWorld(true);
  for (const n of NAMES) {
    P[n] = root.getObjectByName(n);
    if (!P[n]) throw new Error(`モデルに部品「${n}」がありません`);
  }
  // ステージといっしょに上下するもの
  stageGroup = new THREE.Group();
  root.add(stageGroup);
  stageGroup.add(P.stage);
  diaPivot = pivot(stageGroup, [P.diaphragm], [0, -14]);
  clipPivot.clip_l = pivot(stageGroup, [P.clip_l], [-32, -24]);
  clipPivot.clip_r = pivot(stageGroup, [P.clip_r], [32, -24]);
  slideGroup = new THREE.Group();
  stageGroup.add(slideGroup);
  slideGroup.add(P.slide, P.cover, P.label);
  // レボルバーは本物と同じように斜めについている。対物レンズはその軸のまわりの円すいの上に並ぶので、
  // 使っている対物レンズだけがまっすぐ下を向き、ほかは後ろ上に逃げる（ステージに当たらない）
  const TILT = THREE.MathUtils.degToRad(-14);
  const tilt = new THREE.Group();
  const m = new THREE.Vector3(-12, 0, -11).applyAxisAngle(new THREE.Vector3(0, 1, 0), TILT);
  tilt.position.set(-m.x, 0, 139 - m.z); // 使っている対物レンズの付け根が (0, 0, 139) にくるように
  tilt.rotation.y = TILT;
  root.add(tilt);
  revolverPivot = new THREE.Group(); // 回る部分（原点は、モデルの (12, 0, 150)）
  tilt.add(revolverPivot);
  revolverPivot.add(P.revolver);
  P.revolver.position.set(-12, 0, -150);
  const qz = (a) => new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), a);
  for (const [name, ox, oy] of [["obj4", 0, 0], ["obj10", 18, -10.392], ["obj40", 18, 10.392]]) {
    const beta = Math.atan2(oy, ox - 12);
    const g = new THREE.Group();
    g.position.set(ox - 12, oy, -11);
    g.quaternion.copy(qz(beta - Math.PI))
      .multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), -TILT))
      .multiply(qz(Math.PI - beta));
    revolverPivot.add(g);
    g.add(P[name]);
    P[name].position.set(-ox, -oy, -139);
  }
  // 反射鏡は (0, 0, 45) を通る Y 軸で、調節ねじは (47, 0, 80) を通る Y 軸で回る
  mirrorPivot = pivot(root, [P.mirror], [0, 0], 45);
  knobPivot = pivot(root, [P.knob], [47, 0], 80);

  // 指で触りやすくするための、見えない当たり判定（部品の座標で書く）
  addProxy(P.knob, "knob", new THREE.CylinderGeometry(17, 17, 58, 20).translate(47, 0, 80));
  addProxy(P.revolver, "revolver", new THREE.CylinderGeometry(23, 23, 38, 20).rotateX(Math.PI / 2).translate(12, 0, 131));
  addProxy(P.mirror, "mirror", new THREE.CylinderGeometry(20, 20, 10, 20).rotateX(Math.PI / 2).translate(0, 0, 45));
  addProxy(P.diaphragm, "diaphragm", new THREE.CylinderGeometry(24, 24, 7, 20).rotateX(Math.PI / 2).translate(0, -14, 91.5));
  addProxy(P.clip_l, "clip_l", new THREE.BoxGeometry(11, 28, 10).translate(-32, -14, 104));
  addProxy(P.clip_r, "clip_r", new THREE.BoxGeometry(11, 28, 10).translate(32, -14, 104));

  // 対物レンズの倍率の表示
  P.obj4.add(label("4", [0, -9, 134]));
  P.obj10.add(label("10", [18, -19.4, 134]));
  P.obj40.add(label("40", [18, 1.4, 134]));

  // 机
  const desk = new THREE.Mesh(new THREE.PlaneGeometry(4000, 3000),
    new THREE.MeshStandardMaterial({ color: 0xd9cfbd, roughness: 0.9 }));
  desk.position.set(0, 1200, -0.2);
  root.add(desk);
}

function pivot(parent, objs, [x, y], z = 0) {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  parent.add(g);
  for (const o of objs) { g.add(o); o.position.set(-x, -y, -z); }
  return g;
}

function addProxy(parent, kind, geom) {
  const m = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ visible: false }));
  m.userData.kind = kind;
  parent.add(m);
  proxies.push(m);
}

function label(text, pos) {
  const c = document.createElement("canvas");
  c.width = 96; c.height = 64;
  const x = c.getContext("2d");
  x.fillStyle = "rgba(255,255,255,0.9)";
  x.beginPath(); x.roundRect(4, 8, 88, 48, 10); x.fill();
  x.fillStyle = "#1d2330"; x.font = "bold 36px sans-serif"; x.textAlign = "center"; x.textBaseline = "middle";
  x.fillText(text, 48, 33);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false }));
  s.scale.set(7.5, 5, 1);
  s.position.set(...pos);
  s.renderOrder = 5;
  return s;
}

function local(x, y, z) { return root.localToWorld(new THREE.Vector3(x, y, z)); }

function placeCamera() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (w && h && root) {
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    const v = VIEW;
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const dist = Math.max(v.half[1] / tan, v.half[0] / (tan * camera.aspect)) * 1.08;
    const d = new THREE.Vector3(...v.dir).normalize().multiplyScalar(dist);
    camera.position.copy(local(v.target[0] + d.x, v.target[1] + d.y, v.target[2] + d.z));
    camera.up.set(0, 1, 0);
    camera.lookAt(local(...v.target));
    pz.apply(camera, w, h);
    camera.updateMatrixWorld(); // 次の描画を待たずに、タップの判定に使えるようにする
  }
  sizeEye();
}

// 拡大・縮小（ピンチ）
const pz = new PinchZoom(canvas, {
  onChange: () => { if (root) pz.apply(camera, canvas.clientWidth, canvas.clientHeight); },
  onEnd: (z) => { if (S) session.log("camera", "camera", { zoom: r1(z) }); },
  cancel: (id) => { if (drags.delete(id)) flushAll(); },
});

// ------------------------------------------------------------
// 課題と状態
// ------------------------------------------------------------
let ti = 0, key, S, session;
// pv：指で動かしている途中の値（少しずつまとめて記録する）
const pv = { s: 0, mirror: 0, px: 0, py: 0 };
const anim = { rev: 0, dia: 0, clip_l: 0, clip_r: 0 }; // 目標の角度
const shown = { rev: 0, dia: 0, clip_l: 0, clip_r: 0 };
const CLIP_OFF = { clip_l: 1.2, clip_r: -1.2 };         // 外したクリップの角度

function setupTask() {
  key = taskKeys[ti];
  S = G.newState(key);
  session = new Session({ studentId: sid, testId: `microscope-${key}`, mode: MODE });
  session.log("start", "task", { initial: G.snapshot(S), input: TOUCH ? "touch" : "mouse" });
  Object.assign(pv, { s: S.s, mirror: S.mirror, px: S.px, py: S.py });
  anim.rev = -S.obj * 2 * Math.PI / 3;
  anim.dia = -S.dia * 2 * Math.PI / 5;
  anim.clip_l = S.clipL ? 0 : CLIP_OFF.clip_l;
  anim.clip_r = S.clipR ? 0 : CLIP_OFF.clip_r;
  Object.assign(shown, anim);
  drags.clear();
  pz.reset();
  showEye(false);
  placeCamera();
  renderPanel();
}

const CONTINUOUS = { focus: 1, mirror: 1, prep_move: 1 };

/** 操作を記録して、状態に反映する */
function act(action, target, detail = {}) {
  if (!CONTINUOUS[action]) flushAll(); // 途中の操作を先に記録して、順番をそろえる
  const ev = session.log(action, target, detail);
  const out = G.apply(S, ev);
  for (const d of out) {
    session.log(d.action, d.by || "microscope", { ...d, derived: true });
    if (d.action === "crash") {
      toast(d.by === "revolver" ? "対物レンズがプレパラートに当たって、レボルバーが回らない！" : "対物レンズがプレパラートに当たった！");
    }
  }
  renderButtons();
  return out;
}

/** 指で動かしている途中の値を、記録に反映する */
function flushAll() {
  if (!S || !session) return;
  for (let n = 0; n < 10 && Math.abs(r2(pv.s) - S.s) >= 0.01; n++) {
    const to = r2(S.s + clamp(r2(pv.s) - S.s, -3, 3));
    act("focus", "knob", { from: S.s, to });
    if (S.s !== to) break; // 対物レンズに当たって止まった
  }
  pv.s = S.s;
  for (let n = 0; n < 10 && Math.round(pv.mirror) !== S.mirror; n++) {
    const to = Math.round(S.mirror + clamp(Math.round(pv.mirror) - S.mirror, -30, 30));
    act("mirror", "mirror", { from: S.mirror, to });
  }
  pv.mirror = S.mirror;
  for (let n = 0; n < 10 && (r2(pv.px) !== S.px || r2(pv.py) !== S.py); n++) {
    const to = [r2(S.px + clamp(r2(pv.px) - S.px, -3, 3)), r2(S.py + clamp(r2(pv.py) - S.py, -3, 3))];
    act("prep_move", "slide", { from: [S.px, S.py], to });
  }
  pv.px = S.px; pv.py = S.py;
}
setInterval(() => { if (drags.size || padDrag || drumDrag) flushAll(); }, 160);

/** ステージの高さ（指で動かしている途中）。対物レンズに当たるところで止める */
function moveStageBy(d) {
  const T = G.OBJ[S.obj].T;
  pv.s = clamp(pv.s + d, 0, Math.min(G.STAGE_MAX, Math.max(T, S.s)));
}

// ------------------------------------------------------------
// 3D の指（マウス）の操作
// ------------------------------------------------------------
const ray = new THREE.Raycaster();
const drags = new Map();

function pick(e) {
  const r = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  return ray;
}

canvas.addEventListener("pointerdown", (e) => {
  if (!root || !S || drags.has(e.pointerId)) return;
  const hits = pick(e).intersectObjects(proxies, false);
  if (!hits.length) { pz.down(e, null); return; }
  const order = { clip_l: 0, clip_r: 0, diaphragm: 1, revolver: 2, knob: 3, mirror: 4 };
  hits.sort((a, b) => order[a.object.userData.kind] - order[b.object.userData.kind] || a.distance - b.distance);
  const kind = hits[0].object.userData.kind;
  if (pz.down(e, kind)) return; // 2本の指でのピンチになった
  if ((kind === "clip_l" || kind === "clip_r") && !S.slide) return;
  try { canvas.setPointerCapture(e.pointerId); } catch { /* 取り込めなくても続ける */ }
  drags.set(e.pointerId, { kind, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY });
});

canvas.addEventListener("pointermove", (e) => {
  const d = drags.get(e.pointerId);
  if (!d || !S) return;
  const dy = e.clientY - d.y;
  d.x = e.clientX; d.y = e.clientY;
  if (d.kind === "knob") moveStageBy(-dy * 0.04); // 上になぞるとステージが上がる
  if (d.kind === "mirror") pv.mirror = clamp(pv.mirror + dy * 0.3, 0, 90);
});

function endDrag(e) {
  const d = drags.get(e.pointerId);
  if (!d) return;
  drags.delete(e.pointerId);
  if (!S) return;
  const dx = e.clientX - d.x0, moved = Math.hypot(dx, e.clientY - d.y0);
  if (d.kind === "revolver") {
    // タップで次の対物レンズへ。左右になぞると、その向きに回す
    const step = moved >= 25 && Math.abs(dx) >= 25 ? (dx > 0 ? 1 : 2) : (moved < 12 ? 1 : 0);
    if (step) turnRevolver(step);
  } else if (moved < 12) {
    if (d.kind === "diaphragm") turnDiaphragm();
    if (d.kind === "clip_l" || d.kind === "clip_r") {
      const on = !(d.kind === "clip_l" ? S.clipL : S.clipR);
      act("clip", d.kind, { on });
      anim[d.kind] = on ? 0 : CLIP_OFF[d.kind];
    }
  }
  flushAll();
}
canvas.addEventListener("pointerup", endDrag);
canvas.addEventListener("pointercancel", endDrag);

function turnRevolver(step) {
  const from = S.obj, to = (from + step) % 3;
  act("revolver", "revolver", { from, to });
  if (S.obj === to) anim.rev += (step === 1 ? -1 : 1) * 2 * Math.PI / 3;
}

function turnDiaphragm() {
  const from = S.dia, to = (from + 1) % G.DIA.length;
  act("diaphragm", "diaphragm", { from, to });
  anim.dia -= 2 * Math.PI / 5;
}

// ------------------------------------------------------------
// 接眼レンズの視野
// ------------------------------------------------------------
// 池の水の中のようす（いつも同じになるよう、決まった乱数で作る）
function makeSpecimen() {
  let seed = 20261217;
  const rnd = () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const items = [];
  const [tx, ty] = G.TARGET;
  for (let i = 0; i < 520; i++) {
    const x = (rnd() * 2 - 1) * 4, y = (rnd() * 2 - 1) * 4;
    if (Math.hypot(x - tx, y - ty) < 0.2) continue;
    const k = rnd();
    if (k < 0.55) items.push({ type: "blob", x, y, r: 0.004 + rnd() * 0.022, e: 0.5 + rnd() * 0.5, rot: rnd() * 6.3, c: `rgba(${110 + rnd() * 40 | 0},${95 + rnd() * 30 | 0},${60 + rnd() * 30 | 0},${0.35 + rnd() * 0.3})` });
    else if (k < 0.8) items.push({ type: "cell", x, y, r: 0.005 + rnd() * 0.008 });
    else items.push({ type: "diatom", x, y, r: 0.02 + rnd() * 0.025, rot: rnd() * 6.3 });
  }
  return { target: { x: tx, y: ty, rot: 0.35 }, items };
}
const SPEC = makeSpecimen();

let eyeSize = 300;
function sizeEye() {
  const w = stageEl.clientWidth, h = stageEl.clientHeight;
  eyeSize = Math.max(160, Math.floor(Math.min(h * 0.84, w - 330)));
  const dpr = Math.min(devicePixelRatio, 2);
  eyeCanvas.style.width = eyeCanvas.style.height = `${eyeSize}px`;
  eyeCanvas.width = eyeCanvas.height = Math.round(eyeSize * dpr);
}

function drawEye() {
  const ctx = eyeCanvas.getContext("2d");
  const W = eyeCanvas.width, c = W / 2;
  const o = G.OBJ[S.obj];
  const k = c / G.fieldRadius(S.obj); // 1mm が何画素か
  ctx.save();
  ctx.clearRect(0, 0, W, W);
  ctx.beginPath(); ctx.arc(c, c, c, 0, Math.PI * 2); ctx.clip();
  ctx.fillStyle = "#f3efe0";
  ctx.fillRect(0, 0, W, W);
  if (S.slide) {
    // 視野の中では、上下左右が逆に見える
    const X = (x) => c - (x + pv.px) * k, Y = (y) => c + (y + pv.py) * k;
    const lim = G.fieldRadius(S.obj) + 0.1;
    for (const it of SPEC.items) {
      if (Math.abs(it.x + pv.px) > lim || Math.abs(it.y + pv.py) > lim) continue;
      drawItem(ctx, it, X(it.x), Y(it.y), k);
    }
    const t = SPEC.target;
    drawClosterium(ctx, X(t.x), Y(t.y), k, t.rot + Math.PI);
  }
  ctx.restore();
  // ピントのずれと明るさ
  const err = Math.abs(pv.s - o.F);
  const blur = err <= o.dof * 0.5 ? 0 : Math.min(22, (err / o.dof - 0.5) * 2.2) * (eyeSize / 400);
  const v = G.mirrorLight(pv.mirror) * G.DIA[S.dia] * o.light;
  const bright = v < 0.4 ? 0.08 + 0.92 * v / 0.4 : 1 + 0.15 * (v - 0.4) / 0.6; // 0.35 以上でふつうの明るさ
  eyeCanvas.style.filter = `blur(${blur.toFixed(2)}px) brightness(${bright.toFixed(2)})`;
}

function drawItem(ctx, it, x, y, k) {
  ctx.save();
  ctx.translate(x, y);
  if (it.type === "blob") {
    ctx.rotate(it.rot);
    ctx.fillStyle = it.c;
    ctx.beginPath(); ctx.ellipse(0, 0, it.r * k, it.r * it.e * k, 0, 0, Math.PI * 2); ctx.fill();
  } else if (it.type === "cell") {
    ctx.fillStyle = "rgba(70,140,60,0.8)";
    ctx.beginPath(); ctx.arc(0, 0, it.r * k, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "rgba(40,90,40,0.6)"; ctx.lineWidth = Math.max(0.5, it.r * k * 0.15); ctx.stroke();
  } else {
    ctx.rotate(it.rot);
    ctx.fillStyle = "rgba(176,140,60,0.75)";
    ctx.strokeStyle = "rgba(110,85,30,0.8)"; ctx.lineWidth = Math.max(0.5, it.r * k * 0.05);
    ctx.beginPath(); ctx.ellipse(0, 0, it.r * k, it.r * 0.22 * k, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  ctx.restore();
}

// ミカヅキモ（三日月形の緑色の藻）
function drawClosterium(ctx, x, y, k, rot) {
  const L = 0.3 * k, Wd = 0.045 * k;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  const g = ctx.createLinearGradient(0, -Wd * 1.6, 0, Wd * 0.2);
  g.addColorStop(0, "#2f7d32"); g.addColorStop(0.5, "#4caf50"); g.addColorStop(1, "#7cc576");
  ctx.fillStyle = g;
  ctx.strokeStyle = "#1f5a22"; ctx.lineWidth = Math.max(0.6, Wd * 0.08);
  ctx.beginPath();
  ctx.moveTo(-L / 2, 0);
  ctx.quadraticCurveTo(0, -Wd * 3.2, L / 2, 0);
  ctx.quadraticCurveTo(0, -Wd * 1.2, -L / 2, 0);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  // 中央のくびれと、両はしの透明な部分
  ctx.fillStyle = "rgba(230,245,225,0.9)";
  for (const sx of [-1, 1]) {
    ctx.beginPath(); ctx.arc(sx * L * 0.4, -Wd * 0.55, Wd * 0.28, 0, Math.PI * 2); ctx.fill();
  }
  ctx.strokeStyle = "rgba(220,240,215,0.8)";
  ctx.beginPath(); ctx.moveTo(0, -Wd * 0.75); ctx.lineTo(0, -Wd * 2.0); ctx.stroke();
  ctx.restore();
}

// 接眼レンズをのぞいている間の操作（調節ねじ・反射鏡・しぼり）
let drumDrag = null;
function bindDrum(el, kind) {
  el.addEventListener("pointerdown", (e) => {
    if (!S || drumDrag) return;
    try { el.setPointerCapture(e.pointerId); } catch { /* 続ける */ }
    drumDrag = { kind, id: e.pointerId, y: e.clientY };
  });
  el.addEventListener("pointermove", (e) => {
    if (!drumDrag || drumDrag.id !== e.pointerId) return;
    const dy = e.clientY - drumDrag.y;
    drumDrag.y = e.clientY;
    if (kind === "knob") moveStageBy(-dy * [0.02, 0.01, 0.004][S.obj]); // 倍率が高いほど細かく動く
    else pv.mirror = clamp(pv.mirror + dy * 0.25, 0, 90);
  });
  const end = (e) => { if (drumDrag && drumDrag.id === e.pointerId) { drumDrag = null; flushAll(); } };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
}
bindDrum(knobDrum, "knob");
bindDrum(mirrorDrum, "mirror");
document.getElementById("diaBtn").addEventListener("click", () => { if (S) turnDiaphragm(); });

function showEye(on) {
  eyeEl.hidden = !on;
  stageEl.classList.toggle("eyeMode", on);
}

// プレパラートを動かす枠
let padDrag = null;
padCanvas.addEventListener("pointerdown", (e) => {
  if (!S || !S.slide || padDrag) return;
  try { padCanvas.setPointerCapture(e.pointerId); } catch { /* 続ける */ }
  padDrag = { id: e.pointerId, x: e.clientX, y: e.clientY };
});
padCanvas.addEventListener("pointermove", (e) => {
  if (!padDrag || padDrag.id !== e.pointerId) return;
  const K = 0.015; // 1画素で動く量（mm）
  pv.px = clamp(pv.px + (e.clientX - padDrag.x) * K, -G.PREP_RANGE, G.PREP_RANGE);
  pv.py = clamp(pv.py - (e.clientY - padDrag.y) * K, -G.PREP_RANGE, G.PREP_RANGE); // 上になぞると奥へ
  padDrag.x = e.clientX; padDrag.y = e.clientY;
});
const padEnd = (e) => { if (padDrag && padDrag.id === e.pointerId) { padDrag = null; flushAll(); } };
padCanvas.addEventListener("pointerup", padEnd);
padCanvas.addEventListener("pointercancel", padEnd);

function drawPad() {
  const dpr = Math.min(devicePixelRatio, 2);
  const w = padCanvas.clientWidth, h = padCanvas.clientHeight;
  if (padCanvas.width !== Math.round(w * dpr)) { padCanvas.width = Math.round(w * dpr); padCanvas.height = Math.round(h * dpr); }
  const ctx = padCanvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.fillStyle = "#2e3238"; ctx.fillRect(0, 0, w, h);
  const cx = w / 2, cy = h / 2, k = 2.4; // 1mm = 2.4px（生徒から見た上から見た図）
  ctx.fillStyle = "#fff8d6";
  ctx.beginPath(); ctx.arc(cx, cy, 9 * k, 0, Math.PI * 2); ctx.fill(); // ステージの穴（光が来る）
  const sx = cx + pv.px * k * 4, sy = cy - pv.py * k * 4; // 動きが分かるよう、ずれは4倍にして描く
  ctx.fillStyle = "rgba(200,232,242,0.75)"; ctx.strokeStyle = "#9cc3d1";
  ctx.fillRect(sx - 38 * k, sy - 13 * k, 76 * k, 26 * k); ctx.strokeRect(sx - 38 * k, sy - 13 * k, 76 * k, 26 * k);
  ctx.fillStyle = "rgba(225,245,250,0.9)"; ctx.fillRect(sx - 9 * k, sy - 9 * k, 18 * k, 18 * k);
  ctx.fillStyle = "#f4f1e6"; ctx.fillRect(sx + 20 * k, sy - 12 * k, 16 * k, 24 * k);
}

// ------------------------------------------------------------
// 描画ループ
// ------------------------------------------------------------
function frame() {
  requestAnimationFrame(frame);
  if (!root || !S) return;
  stageGroup.position.z = pv.s;
  slideGroup.visible = S.slide;
  slideGroup.position.set(-pv.py, pv.px, 0); // 生徒（+X 側）から見た 右＝+Y、奥＝−X
  knobPivot.rotation.y = pv.s * Math.PI / 2;
  mirrorPivot.rotation.y = THREE.MathUtils.degToRad(pv.mirror - 45);
  for (const k of ["rev", "dia", "clip_l", "clip_r"]) {
    shown[k] += (anim[k] - shown[k]) * 0.25;
    if (Math.abs(anim[k] - shown[k]) < 1e-3) shown[k] = anim[k];
  }
  revolverPivot.rotation.z = shown.rev;
  diaPivot.rotation.z = shown.dia;
  clipPivot.clip_l.rotation.z = shown.clip_l;
  clipPivot.clip_r.rotation.z = shown.clip_r;
  knobDrum.style.backgroundPositionY = `0px, ${(-pv.s * 60).toFixed(1)}px`;
  mirrorDrum.style.backgroundPositionY = `0px, ${(pv.mirror * 1.5).toFixed(1)}px`;
  padEl.hidden = !S.slide;
  if (S.slide) drawPad();
  if (!eyeEl.hidden) drawEye();
  else renderer.render(scene, camera);
}

new ResizeObserver(() => placeCamera()).observe(stageEl);

// ------------------------------------------------------------
// パネル
// ------------------------------------------------------------
function renderPanel() {
  const task = G.TASKS[key];
  document.getElementById("taskNo").textContent = `課題 ${ti + 1} / ${taskKeys.length}　${task.title}`;
  panel.innerHTML = `
    <h2>${task.title}</h2>
    <p class="instruction">${TEXT[key]}</p>
    <div class="howto"><ul>
      <li>拡大：2本の指を<b>広げる</b>と大きく、<b>せばめる</b>と小さくなります${TOUCH ? "" : "（マウスはホイール）"}。</li>
      <li>調節ねじ：ねじの上を<b>上下になぞる</b>と回ります。</li>
      <li>レボルバー：<b>タップ</b>すると回ります（左右になぞると、その向きに回ります）。</li>
      <li>反射鏡：<b>上下になぞる</b>と向きが変わります。</li>
      <li>しぼり：ステージの下の円板を<b>タップ</b>すると回ります。</li>
      <li>クリップ：<b>タップ</b>すると、とめたり外したりできます。</li>
      <li>プレパラート：画面の下の枠の中を<b>なぞる</b>と動きます。</li>
    </ul></div>
    <div class="btns">
      ${key === "low" ? `<button type="button" id="placeBtn">プレパラートをのせる</button>` : ""}
      <button type="button" id="eyeBtn">接眼レンズをのぞく</button>
      ${answerButton()}
      <button type="button" id="doneBtn" class="primary">できた</button>
    </div>`;
  document.getElementById("placeBtn")?.addEventListener("click", () => {
    if (S.slide || S.view !== "side") return;
    act("prep_place", "slide");
    Object.assign(pv, { px: S.px, py: S.py });
  });
  document.getElementById("eyeBtn").addEventListener("click", () => {
    const mode = S.view === "eyepiece" ? "side" : "eyepiece";
    act("view", mode);
    showEye(mode === "eyepiece");
  });
  document.getElementById("doneBtn").addEventListener("click", submit);
  bindAnswer(modal, "microscope", key, () => ({}));
  renderButtons();
}

function renderButtons() {
  const eye = S && S.view === "eyepiece";
  const pb = document.getElementById("placeBtn");
  if (pb) pb.disabled = !S || S.slide || eye;
  const eb = document.getElementById("eyeBtn");
  if (eb) eb.textContent = eye ? "顕微鏡を横から見る" : "接眼レンズをのぞく";
}

async function submit() {
  flushAll();
  if (!PRACTICE) {
    const i = await modal("<p>これで提出しますか？<br>提出すると、この課題には戻れません。</p>",
      [{ label: "もどる" }, { label: "提出する", cls: "primary" }]);
    if (i !== 1) return;
  }
  drags.clear(); padDrag = null; drumDrag = null;
  flushAll();
  session.log("submit", "task", { state: G.snapshot(S) });
  const criteria = G.grade(key, session.events);
  const score = criteria.filter((c) => c.passed).length;
  session.finish({ score, maxScore: criteria.length, criteria });
  if (PRACTICE && await practiceResult(modal, "microscope", key, criteria, {}, ti === taskKeys.length - 1)) { setupTask(); return; }
  ti++;
  if (ti < taskKeys.length) setupTask(); else showEnd();
}

function showEnd() {
  document.getElementById("taskNo").textContent = "おわり";
  pz.reset();
  S = null;
  showEye(false);
  padEl.hidden = true;
  canvas.style.visibility = "hidden";
  if (PRACTICE) { practiceEnd(panel); return; }
  panel.innerHTML = `
    <h2>おつかれさまでした</h2>
    <p>先生の指示を待ちましょう。</p>
    <p class="note" id="sendState"></p>
    <div id="recode" hidden>
      <label>受付コード <input id="recodeInput" inputmode="numeric" maxlength="6" size="8"></label>
      <button type="button" id="recodeBtn">送信する</button>
    </div>
    <div class="btns"><a href="${backUrl()}"><button type="button" style="width:100%">はじめにもどる</button></a></div>`;
  const state = document.getElementById("sendState");
  const recode = document.getElementById("recode");
  const show = () => {
    const n = pendingCount();
    const e = lastSendError();
    recode.hidden = !(n && (e === "bad_code" || e === "closed"));
    if (!n) state.textContent = "結果は送信されました。";
    else if (e === "bad_code") state.textContent = "受付コードがちがうため、結果を送信できていません。正しいコードを入れてください。";
    else if (e === "closed") state.textContent = "受付時間外のため、結果を送信できていません。先生に知らせてください。";
    else state.textContent = `結果を送信中です（残り ${n} 件）。この画面を閉じないでください。`;
  };
  document.getElementById("recodeBtn").addEventListener("click", async () => {
    const code = document.getElementById("recodeInput").value.trim();
    const r = await checkCode(code);
    if (r === "ok" || r === "offline") { setCode(code); state.textContent = "送信中…"; await retrySend(); show(); }
    else state.textContent = r === "closed" ? "今は受付をしていません。先生に知らせてください。" : "受付コードがちがいます。";
  });
  show();
  retrySend().then(show);
  const timer = setInterval(() => { show(); if (!pendingCount()) clearInterval(timer); }, 2000);
}

// ------------------------------------------------------------
// 小さな部品
// ------------------------------------------------------------
let toastTimer;
function toast(msg) {
  toastEl.textContent = msg;
  toastEl.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { toastEl.hidden = true; }, 3500);
}

function modal(html, buttons) {
  return new Promise((resolve) => {
    modalEl.innerHTML = `<div class="modal-card">${html}<div class="modal-btns">${buttons.map((b, i) =>
      `<button type="button" data-i="${i}" class="${b.cls || ""}">${b.label}</button>`).join("")}</div></div>`;
    modalEl.hidden = false;
    modalEl.onclick = (e) => {
      const b = e.target.closest("button[data-i]");
      if (!b) return;
      modalEl.hidden = true;
      resolve(+b.dataset.i);
    };
  });
}

// ------------------------------------------------------------
loadModel().then(() => {
  document.getElementById("loading").hidden = true;
  setupTask();
  // 動作確認用（?debug=1 のときだけ）
  if (params.get("debug") === "1") {
    window.__ms = { THREE, scene, camera, root, P, pv, get S() { return S; }, act, flushAll, placeCamera, pz, turnRevolver, turnDiaphragm,
      get session() { return session; } };
  }
  requestAnimationFrame(frame);
}).catch((err) => {
  console.error(err);
  document.getElementById("loading").textContent =
    "3Dモデルを読み込めませんでした。インターネットにつながっているか確かめて、ページを開き直してください。";
});
