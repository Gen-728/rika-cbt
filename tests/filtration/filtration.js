// =============================================================
// ろ過テスト：3D表示と操作
// URL: tests/filtration/index.html?sid=2-3-15
//
// 3Dモデルは SolidCraft で作った assets/models/filtration.glb。
// モデルの中は mm 単位・Z軸が上。ろうとの軸は x=0, y=0。生徒は -Y 側から見る。
// 液（泥水・ろ液）は、液の量から形を作って表示する。
// =============================================================
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { Session, pendingCount, retrySend, lastSendError, checkCode, setCode } from "../../js/logger.js";
import { params, sid, MODE, PRACTICE, pickTasks, backUrl, answerButton, bindAnswer, practiceResult, practiceEnd } from "../../js/page.js";
import { PinchZoom } from "../../js/pinch.js";

const G = globalThis.FiltrationGrader;
const taskKeys = pickTasks(["filter"]);
const TOUCH = navigator.maxTouchPoints > 0;

const TEXT = {
  filter: "ビーカーの<b>泥水</b>をろ過して、にごっていない<b>ろ液を " + G.NEED_FILTRATE + " mL 以上</b>集めましょう。器具は正しく使いましょう。終わったら「できた」を押します。",
};

const panel = document.getElementById("panel");
const canvas = document.getElementById("view");
const stageEl = document.getElementById("stage");
const toastEl = document.getElementById("toast");
const modalEl = document.getElementById("modal");
const amountEl = document.getElementById("amount");
const foldEl = document.getElementById("fold");
const foldCanvas = document.getElementById("foldView");
const foldMsg = document.getElementById("foldMsg");
const foldInsert = document.getElementById("foldInsert");
const foldUndo = document.getElementById("foldUndo");

const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const RAD = Math.PI / 180;
/** a から b への回転（-180〜180°） */
const signedDiff = (b, a) => ((((b - a) % 360) + 540) % 360) - 180;

// ------------------------------------------------------------
// 3D の準備
// ------------------------------------------------------------
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.localClippingEnabled = true;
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
let funnelGroup, recvGroup, rodGroup, srcGroup;
let funLiquid, filtrate, srcLiquid, srcSurface, pourStream, dripStream, washGroup, washBody;
const squirt = [];
const proxies = [];
const paperMats = [];
const creases = [];
const srcClip = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);

const NAMES = ["stand", "funnel", "paper_cone", "paper_fold", "paper_flat", "beaker_recv", "beaker_src", "recv_marks", "src_marks", "rod", "washbottle", "wash_cap"];
const SPOUT = [90.5, -25, 89];             // 注ぐビーカーの口（モデルの座標）
const ROD_TOP_R = 48, ROD_TOP_Z = 262;     // ガラス棒の上の方（先と同じ側に、少し外へ傾けて持つ）
const NOZZLE = new THREE.Vector3(28, 0, 147.5);       // 洗浄びんのノズルの先（びんの底の中心から）
const NOZZLE_DIR = new THREE.Vector3(1, 0, -0.55).normalize();
const WASH_HOME = new THREE.Vector3(-135, -45, 0);
const WASH_TILT = 20;                                  // 水をかけるときのびんの傾き
const WASH_MS = [500, 1700, 2200];                     // 持ち上げる／水をかける／もどす（ミリ秒）
const PAPER_APEX = 136.5;
const PAPER_H = 47.6;
const TAN30 = Math.tan(30 * RAD);
const SRC_R = 31.5;

// 見る向き（大きさはピンチで変える）
const VIEWS = {
  full: { label: "正面から見る", target: [10, -10, 105], dir: [0.12, -1, 0.42], half: [215, 125] },
  top: { label: "上から見る", target: [0, 0, 172], dir: [0.06, -0.38, 1], half: [46, 40] },
};
let view = "full";

async function loadModel() {
  const gltf = await new GLTFLoader().loadAsync("../../assets/models/filtration.glb");
  scene.add(gltf.scene);
  root = gltf.scene.getObjectByName("stand").parent; // mm→m・Z上→Y上 の変換を持つノード
  for (const n of NAMES) {
    P[n] = root.getObjectByName(n);
    if (!P[n]) throw new Error(`モデルに部品「${n}」がありません`);
  }

  // ろうと（ろ紙・ろうとの中の液もいっしょに回る）
  funnelGroup = new THREE.Group();
  root.add(funnelGroup);
  funnelGroup.add(P.funnel, P.paper_cone, P.paper_fold);
  for (const n of ["paper_cone", "paper_fold"]) {
    P[n].traverse((o) => {
      if (o.isMesh) {
        o.material = o.material.clone(); o.material.transparent = true;
        const fold = n === "paper_fold";
        paperMats.push({ m: o.material, base: new THREE.Color(fold ? 0xdedbcf : 0xfbfbf6), wet: new THREE.Color(fold ? 0x9e9888 : 0xe2dfd6), op: fold ? 0.98 : 0.85 });
      }
    });
  }
  // ろ紙の折り目（3枚重なっている側の、重なりの端と真ん中の折り目）
  const crease = new THREE.MeshBasicMaterial({ color: 0x9d998a });
  for (const a of [90, 180, 270]) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(0.35, 0.35, 1, 6).translate(0, 0.5, 0), crease);
    const top = new THREE.Vector3(26.6 * Math.cos(a * RAD), 26.6 * Math.sin(a * RAD), 183.6);
    const apex = new THREE.Vector3(0, 0, PAPER_APEX + 1.2);
    const d = top.clone().sub(apex);
    m.position.copy(apex);
    m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.clone().normalize());
    m.scale.set(1, d.length(), 1);
    P.paper_fold.parent.add(m);
    creases.push(m);
  }
  funLiquid = new THREE.Mesh(
    new THREE.ConeGeometry(TAN30, 1, 40, 1, false).rotateX(-Math.PI / 2).translate(0, 0, 0.5),
    new THREE.MeshStandardMaterial({ color: 0x7a5a3a, transparent: true, opacity: 0.85, side: THREE.DoubleSide, roughness: 0.3 }));
  funLiquid.position.set(0, 0, PAPER_APEX + 0.6);
  funnelGroup.add(funLiquid);

  // 受けるビーカー（ろ液といっしょに動く）
  recvGroup = new THREE.Group();
  root.add(recvGroup);
  recvGroup.add(P.beaker_recv, P.recv_marks);
  // ビーカーのガラス（つやのある透明）
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0xf2fafc, transparent: true, opacity: 0.24, roughness: 0.04, metalness: 0,
    clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 1.5, side: THREE.DoubleSide, depthWrite: false,
  });
  for (const n of ["beaker_recv", "beaker_src"]) P[n].traverse((o) => { if (o.isMesh) o.material = glass; });
  for (const n of ["recv_marks", "src_marks"]) P[n].traverse((o) => {
    if (o.isMesh) o.material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, emissive: 0x444444 });
  });
  filtrate = new THREE.Mesh(new THREE.CylinderGeometry(31.2, 31.2, 1, 40).rotateX(Math.PI / 2).translate(0, 0, 0.5),
    new THREE.MeshStandardMaterial({ color: 0xcfe3ea, transparent: true, opacity: 0.5, roughness: 0.2 }));
  filtrate.position.z = 16;
  recvGroup.add(filtrate);

  // ガラス棒（原点が先の方の端、+X 向き）
  rodGroup = new THREE.Group();
  root.add(rodGroup);
  rodGroup.add(P.rod);
  P.rod.traverse((o) => { if (o.isMesh) { o.material = o.material.clone(); o.material.color.set(0xbfe3ec); o.material.opacity = 0.9; } });
  P.rod.position.set(-10, 88, -3);

  // 注ぐビーカー（原点が口）
  srcGroup = new THREE.Group();
  root.add(srcGroup);
  srcGroup.add(P.beaker_src, P.src_marks);
  P.beaker_src.position.set(-SPOUT[0], -SPOUT[1], -SPOUT[2]);
  P.src_marks.position.set(-SPOUT[0], -SPOUT[1], -SPOUT[2]);
  srcLiquid = new THREE.Mesh(new THREE.CylinderGeometry(31, 31, 86, 40).rotateX(Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x7a5a3a, transparent: true, opacity: 0.88, side: THREE.DoubleSide, roughness: 0.3, clippingPlanes: [srcClip] }));
  srcLiquid.position.set(130 - SPOUT[0], 0, 2 + 43 - SPOUT[2]);
  srcGroup.add(srcLiquid);
  // 置いてあるときの液面（上から見ても水面の高さがわかるように）
  srcSurface = new THREE.Mesh(new THREE.CircleGeometry(31, 48),
    new THREE.MeshStandardMaterial({ color: 0x8d6c4a, transparent: true, opacity: 0.96, roughness: 0.25, side: THREE.DoubleSide }));
  srcGroup.add(srcSurface);

  // 液の流れ（細い棒で表す）
  const mud = new THREE.MeshStandardMaterial({ color: 0x7a5a3a, transparent: true, opacity: 0.85 });
  pourStream = beam(mud);
  dripStream = beam(new THREE.MeshStandardMaterial({ color: 0xb9d6e0, transparent: true, opacity: 0.8 }));
  const water = new THREE.MeshStandardMaterial({ color: 0x8cc8f0, transparent: true, opacity: 0.85, roughness: 0.1 });
  for (let i = 0; i < 14; i++) squirt.push(beam(water));

  // 洗浄びん（底の中心が原点。持ち上げて傾け、水をかける）
  washGroup = new THREE.Group();
  root.add(washGroup);
  washBody = new THREE.Group(); // びんをにぎってへこませるため
  washGroup.add(washBody);
  washBody.add(P.washbottle);
  washGroup.add(P.wash_cap);
  P.washbottle.position.set(-WASH_HOME.x, -WASH_HOME.y, 0);
  P.wash_cap.position.set(-WASH_HOME.x, -WASH_HOME.y, 0);
  washGroup.position.copy(WASH_HOME);

  // 指で触りやすくするための、見えない当たり判定
  addProxy(rodGroup, "rod", new THREE.CylinderGeometry(9, 9, 200).rotateZ(-Math.PI / 2).translate(100, 0, 0));
  addProxy(srcGroup, "src", new THREE.CylinderGeometry(38, 38, 94).rotateX(Math.PI / 2).translate(130 - SPOUT[0], 0, 45 - SPOUT[2]));
  addProxy(washGroup, "wash", new THREE.CylinderGeometry(31, 31, 175).rotateX(Math.PI / 2).translate(5, 0, 85));
  addProxy(root, "paper_flat", new THREE.CylinderGeometry(56, 56, 8).rotateX(Math.PI / 2).translate(-125, 45, 2));
  addProxy(recvGroup, "recv", new THREE.CylinderGeometry(37, 37, 92).rotateX(Math.PI / 2).translate(0, 0, 60));
  addProxy(root, "funnel", new THREE.CylinderGeometry(42, 42, 48).rotateX(Math.PI / 2).translate(0, 0, 178));
  addProxy(root, "funnel", new THREE.CylinderGeometry(9, 9, 84).rotateX(Math.PI / 2).translate(0, 0, 102)); // あしをなぞっても回せる

  // 机
  const desk = new THREE.Mesh(new THREE.PlaneGeometry(4000, 3000),
    new THREE.MeshStandardMaterial({ color: 0x9c8466, roughness: 0.9 }));
  desk.position.set(0, 1200, -0.2);
  root.add(desk);
}

function beam(mat) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 10).translate(0, 0.5, 0), mat);
  m.visible = false;
  root.add(m);
  return m;
}
/** 細い棒を a から b へ置く（モデルの座標） */
function setBeam(m, a, b, r) {
  const d = new THREE.Vector3().subVectors(b, a);
  const len = d.length();
  if (len < 0.01) { m.visible = false; return; }
  m.position.copy(a);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), d.normalize());
  m.scale.set(r, len, r);
  m.visible = true;
}

function addProxy(parent, kind, geom) {
  const m = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ visible: false }));
  m.userData.kind = kind;
  parent.add(m);
  proxies.push(m);
}

function local(x, y, z) { return root.localToWorld(new THREE.Vector3(x, y, z)); }

function placeCamera() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h || !root) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  const v = VIEWS[view];
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const dist = Math.max(v.half[1] / tan, v.half[0] / (tan * camera.aspect)) * 1.08;
  const d = new THREE.Vector3(...v.dir).normalize().multiplyScalar(dist);
  camera.position.copy(local(v.target[0] + d.x, v.target[1] + d.y, v.target[2] + d.z));
  camera.up.set(0, 1, 0);
  camera.lookAt(local(...v.target));
  pz.apply(camera, w, h);
  camera.updateMatrixWorld();
}

// 拡大・縮小（ピンチ）
const pz = new PinchZoom(canvas, {
  onChange: () => { if (root) pz.apply(camera, canvas.clientWidth, canvas.clientHeight); },
  onEnd: (z) => { if (S) session.log("camera", view, { zoom: r1(z) }); },
  cancel: (id) => { if (drags.delete(id)) flushAll(); },
});

// ------------------------------------------------------------
// 課題と状態
// ------------------------------------------------------------
let ti = 0, key, S, session;
const pv = { phi: 0, ox: 0, oy: 0, theta: 0, tilt: 0 }; // 指で動かしている途中の値
const toasted = new Set();
let washStart = -1e9; // 洗浄びんで水をかけ始めた時刻

function setupTask() {
  key = taskKeys[ti];
  S = G.newState(key);
  session = new Session({ studentId: sid, testId: `filtration-${key}`, mode: MODE });
  session.log("start", "task", { initial: G.snapshot(S), input: TOUCH ? "touch" : "mouse" });
  Object.assign(pv, { phi: S.phi, ox: S.ox, oy: S.oy, theta: S.theta, tilt: S.tilt });
  toasted.clear();
  drags.clear();
  washStart = -1e9;
  view = "full";
  pz.reset();
  foldEl.hidden = true;
  placeCamera();
  renderPanel();
}

const nowT = () => (performance.now() - session.startedAt) / 1000;
const CONTINUOUS = { funnel_rot: 1, beaker_move: 1, rod_move: 1, tilt: 1 };

/** 操作を記録して、状態に反映する */
function act(action, target, detail = {}) {
  if (!CONTINUOUS[action]) flushAll(); // 途中の操作を先に記録して、順番をそろえる
  const ev = session.log(action, target, detail);
  logDerived(G.apply(S, ev));
  return ev;
}

function logDerived(out) {
  for (const d of out) {
    session.log(d.action, "filtration", { ...d, derived: true });
    notice(d.action);
  }
}

const NOTICE = {
  torn: "ろ紙が破れた！",
  overflow: "液がろ紙のふちを越えた！",
  spill: "ろうとから液があふれた！",
};
function notice(kind) {
  if (toasted.has(kind) || !NOTICE[kind]) return;
  toasted.add(kind);
  toast(NOTICE[kind]);
}

/** 指で動かしている途中の値を、記録に反映する */
function flushAll() {
  if (!S || !session) return;
  for (let n = 0; n < 8; n++) {
    const d = signedDiff(pv.phi, S.phi);
    if (Math.abs(d) < 0.1) break;
    act("funnel_rot", "funnel", { from: S.phi, to: r1(G.norm(S.phi + clamp(d, -80, 80))) });
  }
  pv.phi = S.phi;
  if (S.rod === "hand") {
    for (let n = 0; n < 8; n++) {
      const d = signedDiff(pv.theta, S.theta);
      if (Math.abs(d) < 0.1) break;
      act("rod_move", "rod", { from: S.theta, to: r1(G.norm(S.theta + clamp(d, -80, 80))) });
    }
  }
  pv.theta = S.theta;
  for (let n = 0; n < 8 && (r2(pv.ox) !== S.ox || r2(pv.oy) !== S.oy); n++) {
    const to = [r2(S.ox + clamp(r2(pv.ox) - S.ox, -40, 40)), r2(S.oy + clamp(r2(pv.oy) - S.oy, -40, 40))];
    act("beaker_move", "beaker_recv", { from: [S.ox, S.oy], to });
  }
  pv.ox = S.ox; pv.oy = S.oy;
  if (S.src === "pour") {
    for (let n = 0; n < 8 && Math.abs(r1(pv.tilt) - S.tilt) >= 0.1; n++) {
      act("tilt", "beaker_src", { from: S.tilt, to: r1(S.tilt + clamp(r1(pv.tilt) - S.tilt, -40, 40)) });
    }
  }
  pv.tilt = S.tilt;
}
setInterval(() => { if (drags.size) flushAll(); }, 160);

/** いまの時刻まで液の流れを進めた、表示用の状態（本当の状態は変えない） */
function preview() {
  const D = JSON.parse(JSON.stringify(S));
  D.vSrc = S.vSrc; // JSON で落ちる値はない（念のため）
  const out = [];
  G.advance(D, nowT(), out);
  for (const d of out) notice(d.action);
  return D;
}

// ------------------------------------------------------------
// 指（マウス）の操作
// ------------------------------------------------------------
const ray = new THREE.Raycaster();
const drags = new Map();
const deskPlane = new THREE.Plane();

function setRay(e) {
  const r = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
}
/** 高さ z の水平な面の上で、指が指している点（モデルの座標） */
function pointOnPlane(z) {
  const n = root.localToWorld(new THREE.Vector3(0, 0, 1)).sub(root.localToWorld(new THREE.Vector3(0, 0, 0))).normalize();
  deskPlane.setFromNormalAndCoplanarPoint(n, local(0, 0, z));
  const hit = new THREE.Vector3();
  if (!ray.ray.intersectPlane(deskPlane, hit)) return null;
  return root.worldToLocal(hit);
}

const ORDER = { rod: 0, src: 1, paper_flat: 2, wash: 3, funnel: 4, recv: 5 };
canvas.addEventListener("pointerdown", (e) => {
  if (!root || !S || drags.has(e.pointerId) || !foldEl.hidden) return;
  setRay(e);
  const hits = ray.intersectObjects(proxies, false).filter((h) => {
    const k = h.object.userData.kind;
    if (k === "paper_flat") return !S.paperIn;
    return ![...drags.values()].some((d) => d.kind === k);
  });
  if (!hits.length) { pz.down(e, null); return; }
  hits.sort((a, b) => ORDER[a.object.userData.kind] - ORDER[b.object.userData.kind] || a.distance - b.distance);
  let kind = hits[0].object.userData.kind;
  if (pz.down(e, kind)) return; // 2本の指でのピンチになった
  let aim = false;
  // ガラス棒を持っているときに、ろうとの中（ろ紙の上）をさわると、先がそこへ動く
  if (kind === "funnel" && S.rod === "hand" && !drags.size) {
    const p = pointOnPlane(178);
    if (p && Math.hypot(p.x, p.y) < 27) { kind = "rod"; aim = true; }
  }
  try { canvas.setPointerCapture(e.pointerId); } catch { /* 取り込めなくても続ける */ }
  const d = { kind, aim, x0: e.clientX, y0: e.clientY, x: e.clientX, y: e.clientY };
  if (aim) aimRod(e);
  if (kind === "recv") { d.p0 = pointOnPlane(50); d.o0 = [pv.ox, pv.oy]; }
  drags.set(e.pointerId, d);
});

canvas.addEventListener("pointermove", (e) => {
  const d = drags.get(e.pointerId);
  if (!d || !S) return;
  const dx = e.clientX - d.x;
  d.x = e.clientX; d.y = e.clientY;
  const far = Math.hypot(e.clientX - d.x0, e.clientY - d.y0) >= 8;
  if (d.kind === "funnel") pv.phi += dx * 0.5;
  if (d.kind === "rod" && S.rod === "hand" && (far || d.aim)) { d.aim = true; aimRod(e); }
  if (d.kind === "src" && S.src === "pour" && far) pv.tilt = clamp(pv.tilt - dx * 0.35, 0, G.TILT_MAX);
  if (d.kind === "recv" && d.p0) {
    setRay(e);
    const p = pointOnPlane(50);
    if (!p) return;
    let x = d.o0[0] + p.x - d.p0.x, y = d.o0[1] + p.y - d.p0.y;
    const r = Math.hypot(x, y), lim = G.OMAX - 0.01;
    if (r > lim - 1.5) { x *= lim / r; y *= lim / r; } // 壁がつく近くでは、ぴったりつける
    pv.ox = x; pv.oy = y;
  }
});

/** 指が指している方向へ、ガラス棒の先を動かす */
function aimRod(e) {
  setRay(e);
  const p = pointOnPlane(175);
  if (!p || Math.hypot(p.x, p.y) < 2) return;
  const a = Math.atan2(p.y, p.x) / RAD;
  pv.theta += signedDiff(a, pv.theta); // 一周したときに値が飛ばないように
}

function endDrag(e) {
  const d = drags.get(e.pointerId);
  if (!d) return;
  drags.delete(e.pointerId);
  if (!S) return;
  const moved = Math.hypot(e.clientX - d.x0, e.clientY - d.y0);
  if (moved < 12) {
    if (d.kind === "rod" && !d.aim) act("rod", "rod", { to: S.rod === "hand" ? "desk" : "hand" });
    if (d.kind === "src") { pv.tilt = S.tilt; act("src", "beaker_src", { to: S.src === "pour" ? "desk" : "pour" }); pv.tilt = S.tilt; }
    if (d.kind === "wash") {
      if (!S.paperIn) toast("ろ紙をろうとに入れてから、水でぬらしましょう。");
      else if (performance.now() - washStart > WASH_MS[2]) { act("wet", "washbottle"); washStart = performance.now(); }
    }
    if (d.kind === "paper_flat") openFold();
  }
  flushAll();
}
canvas.addEventListener("pointerup", endDrag);
canvas.addEventListener("pointercancel", endDrag);

// ------------------------------------------------------------
// ろ紙を折る
// ------------------------------------------------------------
// ろ紙を折る（電子書籍のページのように、指の左右の動きに合わせて折れる）
//   1回目：円の右半分を左へ折る → できた半円を 90° 回して、折り目を下にする
//   2回目：半円の右半分を左へ折る → 4分の1の扇形
let foldDrag = null;
const foldAnim = { p: 0, rot: 1, back: 0, busy: false, raf: 0 }; // p：いま折っている途中の割合（0〜1）、rot：半円を回す途中の割合
function openFold() {
  foldEl.hidden = false;
  if (!foldAnim.busy) { foldAnim.p = 0; foldAnim.rot = 1; foldAnim.back = 0; }
  drawFold();
}
/** 紙の形：0 円、1 上半分の半円、2 左上の扇形（中心 c, cy、半径 r） */
function paperPath(ctx, k, c, cy, r) {
  ctx.beginPath();
  if (k === 0) ctx.arc(c, cy, r, 0, Math.PI * 2);
  else if (k === 1) { ctx.moveTo(c + r, cy); ctx.arc(c, cy, r, 0, Math.PI, true); ctx.closePath(); }
  else { ctx.moveTo(c, cy); ctx.lineTo(c - r, cy); ctx.arc(c, cy, r, Math.PI, Math.PI * 1.5); ctx.closePath(); }
}
/** 紙の向きと明るさで色を決める（cos が負なら裏側が見えている） */
function paperShade(cos) {
  const l = 84 + 13 * Math.abs(cos);
  return `hsl(48, ${cos >= 0 ? 30 : 18}%, ${l}%)`;
}
function drawFold() {
  drawFoldInner();
  foldUndo.disabled = S.fold === 0 || foldAnim.busy || !!foldDrag;
}
function drawFoldInner() {
  const dpr = Math.min(devicePixelRatio, 2);
  const w = foldCanvas.clientWidth || 300;
  if (foldCanvas.width !== Math.round(w * dpr)) foldCanvas.width = foldCanvas.height = Math.round(w * dpr);
  const ctx = foldCanvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, w);
  const c = w / 2, r = w * 0.4;
  const yHalf = c + r * 0.25; // 半円・扇形のときの中心（画面のまん中に見えるように）
  const k = S.fold;           // いまの形
  const p = k < 2 ? foldAnim.p : 0;
  ctx.lineJoin = "round";

  // 1回目のあとに半円を回している途中（もどすときは逆に回す）
  if ((k === 1 && foldAnim.rot < 1) || (k === 0 && foldAnim.back > 0)) {
    const t = k === 1 ? foldAnim.rot : foldAnim.back, cy = c + (yHalf - c) * t;
    ctx.save();
    ctx.translate(c, cy); ctx.rotate((t - 1) * Math.PI / 2); ctx.translate(-c, -cy);
    paperPath(ctx, 1, c, cy, r);
    ctx.fillStyle = paperShade(1); ctx.fill();
    ctx.strokeStyle = "#a9a493"; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.restore();
    foldMsg.textContent = k === 1 ? "半分に折れました。" : "ひとつもどしています。";
    foldInsert.disabled = true;
    return;
  }

  const cy = k === 0 ? c : yHalf;
  const ax = c; // 折り目（たての線）
  const a = p * Math.PI; // めくっている角度

  // 動かない左側
  ctx.save();
  ctx.beginPath(); ctx.rect(0, 0, k === 2 ? w : ax, w); ctx.clip();
  paperPath(ctx, k, c, cy, r);
  ctx.fillStyle = paperShade(1); ctx.fill();
  ctx.strokeStyle = "#a9a493"; ctx.lineWidth = 1.5; ctx.stroke();
  // めくれた紙の影
  if (p > 0 && k < 2) {
    const g = ctx.createLinearGradient(ax, 0, ax - r * 0.7, 0);
    g.addColorStop(0, `rgba(60,45,20,${0.28 * Math.sin(a)})`);
    g.addColorStop(1, "rgba(60,45,20,0)");
    ctx.fillStyle = g;
    paperPath(ctx, k, c, cy, r); ctx.fill();
  }
  ctx.restore();
  if (k === 2) {
    foldMsg.textContent = "折れました。円すい形に開いて、ろうとに入れましょう。";
    foldInsert.disabled = false;
    return;
  }

  // 折り目の目安（点線）
  if (p === 0) {
    ctx.save();
    ctx.strokeStyle = "#c9c4b3"; ctx.setLineDash([5, 4]); ctx.lineWidth = 1.2;
    ctx.beginPath(); ctx.moveTo(ax, k === 0 ? cy - r : cy - r); ctx.lineTo(ax, k === 0 ? cy + r : cy); ctx.stroke();
    ctx.restore();
  }

  // めくっている右側：細いたての帯に分け、折り目から遠いところほど先にめくれる（紙が丸まる）
  const N = 40, ds = r / N;
  const bend = 1.1 * Math.sin(a);
  let X = ax, Z = 0;
  for (let i = 0; i < N; i++) {
    const s = (i + 0.5) / N;
    const th = Math.min(Math.PI, a + bend * s);
    const cos = Math.cos(th);
    const X2 = X + cos * ds, Z2 = Z + Math.sin(th) * ds;
    const sx = (X2 - X) / ds;
    const tx = X - sx * (ax + i * ds);
    const f = 1 + (Z + Z2) / 2 / (r * 5); // 持ち上がったところは少し大きく見える
    ctx.save();
    ctx.setTransform(dpr * (Math.abs(sx) < 0.02 ? (sx < 0 ? -0.02 : 0.02) : sx), 0, 0, dpr * f, dpr * tx, dpr * (1 - f) * cy);
    ctx.beginPath(); ctx.rect(ax + i * ds - 0.4, 0, ds + 0.8, w); ctx.clip();
    paperPath(ctx, k, c, cy, r);
    ctx.fillStyle = paperShade(cos); ctx.fill();
    ctx.strokeStyle = "#a9a493"; ctx.lineWidth = 1.5; ctx.stroke();
    ctx.restore();
    X = X2; Z = Z2;
  }
  foldMsg.textContent = k === 0
    ? "ろ紙の右側を左へなぞって、半分に折りましょう。"
    : "もう一度、右側を左へなぞって、さらに半分に折りましょう。";
  foldInsert.disabled = true;
}
/** まちがえて折ったとき：ひとつ前にもどす（折ったときと逆の動きで開く） */
foldUndo.addEventListener("click", () => {
  if (S.fold === 0 || S.paperIn || foldAnim.busy || foldDrag) return;
  cancelAnimationFrame(foldAnim.raf);
  const from = S.fold;
  act("unfold", "paper", { to: from - 1 });
  foldAnim.busy = true;
  foldAnim.p = 1;
  const open = () => { // 折った部分を右へめくって開く
    const step = () => {
      foldAnim.p = Math.max(0, foldAnim.p - 0.06);
      drawFold();
      if (foldAnim.p > 0) foldAnim.raf = requestAnimationFrame(step);
      else { foldAnim.busy = false; drawFold(); }
    };
    foldAnim.raf = requestAnimationFrame(step);
  };
  if (from === 2) { foldAnim.rot = 1; open(); return; }
  // 半円を回してもどしてから、開く
  foldAnim.p = 0;
  const t0 = performance.now();
  const turn = () => {
    const t = Math.min(1, (performance.now() - t0) / 450);
    foldAnim.back = 1 - t;
    drawFold();
    if (t < 1) foldAnim.raf = requestAnimationFrame(turn);
    else { foldAnim.back = 0; foldAnim.p = 1; open(); }
  };
  foldAnim.back = 1;
  foldAnim.raf = requestAnimationFrame(turn);
});

/** p を目標まで動かし、折り終わったら記録する */
function animateFold(target) {
  cancelAnimationFrame(foldAnim.raf);
  const step = () => {
    const d = target - foldAnim.p;
    foldAnim.p += Math.sign(d) * Math.min(Math.abs(d), 0.07);
    if (Math.abs(target - foldAnim.p) < 1e-3) {
      foldAnim.p = target;
      if (target === 1 && S.fold < 2) {
        act("fold", "paper", { to: S.fold + 1 });
        foldAnim.p = 0;
        if (S.fold === 1) { foldAnim.rot = 0; rotateHalf(); return; }
      }
      drawFold();
      return;
    }
    drawFold();
    foldAnim.raf = requestAnimationFrame(step);
  };
  foldAnim.raf = requestAnimationFrame(step);
}
function rotateHalf() {
  const t0 = performance.now();
  const step = () => {
    foldAnim.rot = Math.min(1, (performance.now() - t0) / 450);
    drawFold();
    if (foldAnim.rot < 1) foldAnim.raf = requestAnimationFrame(step);
  };
  foldAnim.raf = requestAnimationFrame(step);
}
foldCanvas.addEventListener("pointerdown", (e) => {
  if (S.fold >= 2 || foldAnim.rot < 1 || foldAnim.busy) return;
  try { foldCanvas.setPointerCapture(e.pointerId); } catch { /* 続ける */ }
  cancelAnimationFrame(foldAnim.raf);
  foldDrag = { id: e.pointerId, x: e.clientX, p0: foldAnim.p };
});
foldCanvas.addEventListener("pointermove", (e) => {
  if (!foldDrag || foldDrag.id !== e.pointerId) return;
  const span = foldCanvas.clientWidth * 0.55; // これだけ左へ動かすと折れきる
  foldAnim.p = clamp(foldDrag.p0 + (foldDrag.x - e.clientX) / span, 0, 1);
  drawFold();
});
function endFoldDrag(e) {
  if (!foldDrag || foldDrag.id !== e.pointerId) return;
  foldDrag = null;
  animateFold(foldAnim.p > 0.5 ? 1 : 0); // 半分より多く折っていれば折りきる。少なければもどる
}
foldCanvas.addEventListener("pointerup", endFoldDrag);
foldCanvas.addEventListener("pointercancel", endFoldDrag);
document.getElementById("foldClose").addEventListener("click", () => { foldEl.hidden = true; });
foldInsert.addEventListener("click", () => {
  if (S.fold !== 2 || S.paperIn) return;
  act("insert", "paper");
  foldEl.hidden = true;
});

// ------------------------------------------------------------
// 描画
// ------------------------------------------------------------
const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3();
const MUD = new THREE.Color(0x9a8060);

function rodTop(theta) {
  return new THREE.Vector3(ROD_TOP_R * Math.cos(theta * RAD), ROD_TOP_R * Math.sin(theta * RAD), ROD_TOP_Z);
}
function rodTip(theta) {
  const r = (158 - PAPER_APEX) * TAN30;
  return new THREE.Vector3(r * Math.cos(theta * RAD), r * Math.sin(theta * RAD), 158);
}

const ease = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
/** ろ紙がぬれて見える割合（水をかけている間に少しずつぬれる） */
function wetShown() {
  const k = performance.now() - washStart;
  return k >= WASH_MS[1] ? 1 : ease((k - WASH_MS[0]) / (WASH_MS[1] - WASH_MS[0]));
}
// 水をかけるときの洗浄びんの位置：ノズルの先が、ろうとのふちの少し外の上に来る
const WASH_AT = new THREE.Vector3(-46, -18, 220);
function drawWash() {
  const k = performance.now() - washStart;
  const [t1, t2, t3] = WASH_MS;
  const lift = k < t1 ? ease(k / t1) : k < t2 ? 1 : ease(1 - (k - t2) / (t3 - t2));
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), WASH_TILT * lift * RAD);
  const tipAt = NOZZLE.clone().applyQuaternion(q);
  const pose = WASH_AT.clone().sub(tipAt);
  washGroup.position.copy(WASH_HOME).lerp(pose, lift);
  washGroup.quaternion.copy(q);
  // にぎっている間は、びんが少しへこむ
  const sq = k > t1 && k < t2 ? Math.min(1, (k - t1) / 150, (t2 - k) / 150) : 0;
  washBody.scale.set(1 - 0.07 * sq, 1, 1);
  // 水の流れ：ノズルから弧をえがいて、ろ紙の内側に当たる。当たるところはろ紙を一周する
  const on = k > t1 && k < t2;
  if (!on) { for (const b of squirt) b.visible = false; return; }
  washGroup.updateMatrix();
  const p0 = NOZZLE.clone().applyMatrix4(washGroup.matrix);
  const dir = NOZZLE_DIR.clone().applyQuaternion(q);
  const u = (k - t1) / (t2 - t1);
  const psi = (200 + 360 * u) * RAD;
  const zr = 181, rr = (zr - PAPER_APEX) * TAN30 - 0.6;
  const p2 = new THREE.Vector3(rr * Math.cos(psi), rr * Math.sin(psi), zr);
  const p1 = p0.clone().addScaledVector(dir, p0.distanceTo(p2) * 0.45);
  const grow = Math.min(1, (k - t1) / 120), shrink = Math.min(1, (t2 - k) / 120);
  const n = squirt.length;
  const bez = (t) => new THREE.Vector3()
    .addScaledVector(p0, (1 - t) * (1 - t)).addScaledVector(p1, 2 * t * (1 - t)).addScaledVector(p2, t * t);
  const ta = 1 - shrink, tb = grow; // 出始めは先が伸び、止めるときは後ろから切れる
  for (let i = 0; i < n; i++) {
    const a = ta + (tb - ta) * (i / n), b = ta + (tb - ta) * ((i + 1) / n);
    if (b - a < 1e-4) { squirt[i].visible = false; continue; }
    setBeam(squirt[i], bez(a), bez(b), 1.1);
  }
}

function frame() {
  requestAnimationFrame(frame);
  if (!root || !S) return;
  const D = preview();

  // ろうと・ろ紙
  funnelGroup.rotation.z = pv.phi * RAD;
  P.paper_cone.visible = P.paper_fold.visible = S.paperIn;
  P.paper_flat.visible = !S.paperIn;
  const dirt = Math.min(1, D.track.vPoured / 60);
  const wt = S.wet ? wetShown() : 0;
  for (const pm of paperMats) {
    pm.m.color.copy(pm.base).lerp(pm.wet, wt);
    pm.m.color.lerp(MUD, dirt * 0.7);
    pm.m.opacity = 1 + (pm.op - 1) * wt;
  }
  for (const c of creases) c.visible = S.paperIn;
  const hL = PAPER_H * G.levelRatio(D.vFun);
  funLiquid.visible = hL > 0.3;
  funLiquid.scale.setScalar(Math.max(hL, 0.01));

  // 受けるビーカーとろ液
  recvGroup.position.set(pv.ox, pv.oy, 0);
  const hF = D.vFil * 1000 / (Math.PI * SRC_R * SRC_R);
  filtrate.visible = hF > 0.2;
  filtrate.scale.set(1, 1, Math.max(hF, 0.01));
  filtrate.material.color.set(D.cloudy ? 0x8f7454 : 0xcfe3ea);
  filtrate.material.opacity = D.cloudy ? 0.75 : 0.5;

  // ガラス棒
  const tip = rodTip(pv.theta);
  const rodDir = new THREE.Vector3().subVectors(rodTop(pv.theta), tip).normalize();
  if (S.rod === "hand") {
    rodGroup.position.copy(tip);
    rodGroup.quaternion.setFromUnitVectors(new THREE.Vector3(1, 0, 0), rodDir);
  } else {
    rodGroup.position.set(10, -88, 3);
    rodGroup.quaternion.identity();
  }

  // 注ぐビーカー
  const touchPt = tip.clone().addScaledVector(rodDir, 70);
  if (S.src === "pour") {
    // ビーカーの口をガラス棒に当て、からだはガラス棒の横（奥の側）に出す
    let yaw = 0;
    if (S.rod === "hand") {
      const sg = Math.cos(pv.theta * RAD) >= 0 ? 1 : -1;
      const t = new THREE.Vector2(-Math.sin(pv.theta * RAD) * sg, Math.cos(pv.theta * RAD) * sg);
      srcGroup.position.set(touchPt.x + t.x * 3.5, touchPt.y + t.y * 3.5, touchPt.z);
      yaw = Math.atan2(t.y, t.x);
    } else srcGroup.position.set(20, -5, 212);
    srcGroup.quaternion.setFromEuler(new THREE.Euler(0, -pv.tilt * RAD, yaw, "ZYX"));
  } else {
    srcGroup.position.set(...SPOUT);
    srcGroup.quaternion.identity();
  }
  srcLiquid.visible = D.vSrc > 0.3;
  srcGroup.updateMatrixWorld(true);
  const fill = D.vSrc * 1000 / (Math.PI * SRC_R * SRC_R);
  const lvl = srcGroup.localToWorld(new THREE.Vector3(130 - SPOUT[0], 0, 2 + fill - SPOUT[2]));
  srcClip.set(new THREE.Vector3(0, -1, 0), lvl.y);
  srcSurface.visible = srcLiquid.visible && pv.tilt < 0.5;
  srcSurface.position.set(130 - SPOUT[0], 0, 2 + fill - SPOUT[2]);

  // 液の流れ
  const pouring = G.pourRate(D) > 0;
  if (pouring && S.rod === "hand") setBeam(pourStream, touchPt, tip, 1.3);
  else if (pouring) {
    tmpA.copy(srcGroup.position);
    setBeam(pourStream, tmpA, tmpB.set(tmpA.x, tmpA.y, PAPER_APEX + Math.max(hL, 8)), 1.6);
  } else pourStream.visible = false;
  // ろうとのあしから出るろ液
  const tipA = (pv.phi + G.TIP0) * RAD;
  const stem = new THREE.Vector3(3.5 * Math.cos(tipA), 3.5 * Math.sin(tipA), 61);
  if (D.vFun > 0.05) {
    const surf = 16 + hF;
    if (G.touching({ ox: pv.ox, oy: pv.oy, phi: pv.phi })) {
      const u = new THREE.Vector2(-pv.ox, -pv.oy).normalize();
      setBeam(dripStream, stem, tmpB.set(pv.ox + u.x * 31.2, pv.oy + u.y * 31.2, surf), 0.9);
    } else {
      setBeam(dripStream, stem, tmpB.set(stem.x, stem.y, surf), 0.7);
    }
  } else dripStream.visible = false;
  drawWash();

  amountEl.textContent = S.paperIn || D.vFil > 0 ? `集めたろ液：約 ${Math.floor(D.vFil)} mL` : "";
  renderer.render(scene, camera);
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
      <li>ろ紙：机の上のろ紙を<b>タップ</b>して折ります。</li>
      <li>洗浄びん：<b>タップ</b>すると、ろうとの中に水をかけます。</li>
      <li>ろうと：ろうとのふちか、あしを<b>左右になぞる</b>と回ります。</li>
      <li>下のビーカー：<b>なぞる</b>と動きます。</li>
      <li>ガラス棒：<b>タップ</b>で持つ／置く。持っているときは、ろうとの中の<b>当てたいところをさわる</b>と、先がそこへ動きます（「上から見る」と合わせやすい）。</li>
      <li>泥水のビーカー：<b>タップ</b>で持つ／置く。持っているときは<b>左になぞる</b>と傾き、右になぞるともどります。</li>
    </ul></div>
    <div class="btns">
      <div class="views">${Object.entries(VIEWS).map(([k, v]) =>
      `<button type="button" data-view="${k}" class="${k === view ? "on" : ""}">${v.label}</button>`).join("")}</div>
      ${answerButton()}
      <button type="button" id="doneBtn" class="primary">できた</button>
    </div>`;
  panel.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => {
    view = b.dataset.view;
    session.log("camera", view);
    pz.reset();
    placeCamera();
    panel.querySelectorAll("[data-view]").forEach((x) => x.classList.toggle("on", x.dataset.view === view));
  }));
  document.getElementById("doneBtn").addEventListener("click", submit);
  bindAnswer(modal, "filtration", key, () => ({}));
}

async function submit() {
  flushAll();
  if (!PRACTICE) {
    const i = await modal("<p>これで提出しますか？<br>提出すると、この課題には戻れません。</p>",
      [{ label: "もどる" }, { label: "提出する", cls: "primary" }]);
    if (i !== 1) return;
  }
  drags.clear();
  flushAll();
  // 提出の時刻まで液の流れを進めた状態を、提出の記録に入れる
  const ev = session.log("submit", "task", {});
  logDerived(G.apply(S, ev));
  ev.state = G.snapshot(S);
  const criteria = G.grade(key, session.events);
  const score = criteria.filter((c) => c.passed).length;
  session.finish({ score, maxScore: criteria.length, criteria });
  if (PRACTICE && await practiceResult(modal, "filtration", key, criteria, {}, ti === taskKeys.length - 1)) { setupTask(); return; }
  ti++;
  if (ti < taskKeys.length) setupTask(); else showEnd();
}

function showEnd() {
  document.getElementById("taskNo").textContent = "おわり";
  pz.reset();
  S = null;
  amountEl.textContent = "";
  foldEl.hidden = true;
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
    window.__ft = { THREE, scene, camera, root, P, pv, get S() { return S; }, act, flushAll, placeCamera, preview, pz,
      get session() { return session; } };
  }
  requestAnimationFrame(frame);
}).catch((err) => {
  console.error(err);
  document.getElementById("loading").textContent =
    "3Dモデルを読み込めませんでした。インターネットにつながっているか確かめて、ページを開き直してください。";
});
