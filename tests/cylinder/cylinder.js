// =============================================================
// メスシリンダーテスト：3D表示と操作
// URL: tests/cylinder/index.html?sid=2-3-15
//
// 3Dモデルは SolidCraft で作った assets/models/cylinder.glb。
// モデルの中は mm 単位・Z軸が上。メスシリンダーの軸は x=0, y=0。生徒は -Y 側から見る。
// 目盛りはガラスの外側、水は内側にあるので、目の高さがずれると読みもずれて見える。
// 水（液面のへこみ＝メニスカスも）は、液の量から形を作って表示する。
// =============================================================
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { Session, pendingCount, retrySend, lastSendError, checkCode, setCode } from "../../js/logger.js";
import { params, sid, MODE, PRACTICE, pickTasks, backUrl, answerButton, bindAnswer, practiceResult, practiceEnd } from "../../js/page.js";
import { PinchZoom } from "../../js/pinch.js";

const G = globalThis.CylinderGrader;
const taskKeys = pickTasks(["read", "measure"]);
const TOUCH = navigator.maxTouchPoints > 0;

const panel = document.getElementById("panel");
const canvas = document.getElementById("view");
const stageEl = document.getElementById("stage");
const toastEl = document.getElementById("toast");
const modalEl = document.getElementById("modal");
const eyeTrack = document.getElementById("eyeTrack");
const eyeKnob = document.getElementById("eyeKnob");

const r1 = (v) => Math.round(v * 10) / 10;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const RAD = Math.PI / 180;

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
const camera = new THREE.PerspectiveCamera(40, 1, 0.005, 10);

const NAMES = ["cylinder", "cyl_base", "cyl_marks", "beaker_src", "src_marks", "pipette", "pipette_bulb"];
const P = {};
let root, cylGroup, beakerGroup, pipGroup, pipInner, liquid, surface, beakerWater, beakerSurface, pipWater;
let pourStream, dropStream, bulbWrap;
const proxies = [];
const beakerClip = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0);

const EYE_D = 380;                              // 目からメスシリンダーまでの距離（mm）
const HELD_TILT = 5;                            // メスシリンダーを手に持ったときの傾き（度）
const SPOUT = [90.5, -25, 89];                  // ビーカーの注ぎ口（モデルの座標）
const BEAKER_C = [130, -25];                    // ビーカーの中心（モデルの座標）
const BEAKER_HOME = new THREE.Vector3(100, 35, 0); // 机の上のビーカーの中心
const POUR_AT = new THREE.Vector3(12, 0, 204);  // 注ぐときの注ぎ口の位置（メスシリンダーの口の上）
const PIP_X = -80;                              // モデルでのピペットの先の位置（x）
const PIP_HOME = new THREE.Vector3(-150, -62, 8); // 机に寝かせたピペットの先
const BEAKER_ML_MM = 1000 / (Math.PI * 31.5 * 31.5);

// 液面の形：中心からの距離 r に対する、へこみの上がり方（ふちで RISE mm 上がる）
const RINGS = [0, 4, 8, 10.5, 11.8, 12.6, 13.05, 13.35, 13.55, 13.68, 13.75];
const SEG = 48;
const R_LIQ = 13.75;
const meniscus = (r) => G.RISE * Math.exp((r - R_LIQ) / 0.9);

async function loadModel() {
  const gltf = await new GLTFLoader().loadAsync("../../assets/models/cylinder.glb");
  scene.add(gltf.scene);
  root = gltf.scene.getObjectByName("cyl_base").parent; // mm→m・Z上→Y上 の変換を持つノード
  // ファイル名と同じ名前の部品（cylinder）は、読み込むと「cylinder_2」などに名前が変わる
  const byName = (n) => root.children.find((o) => o.name === n) ||
    (n === "cylinder" ? root.children.find((o) => /^cylinder_\d+$/.test(o.name)) : null);
  for (const n of NAMES) {
    P[n] = byName(n);
    if (!P[n]) throw new Error(`モデルに部品「${n}」がありません`);
  }
  const glass = new THREE.MeshPhysicalMaterial({
    color: 0xf2fafc, transparent: true, opacity: 0.22, roughness: 0.04, metalness: 0,
    clearcoat: 1, clearcoatRoughness: 0.04, envMapIntensity: 1.5, side: THREE.DoubleSide, depthWrite: false,
  });
  for (const n of ["cylinder", "beaker_src", "pipette"]) P[n].traverse((o) => { if (o.isMesh) { o.material = glass; o.renderOrder = 3; } });
  P.cyl_marks.traverse((o) => { if (o.isMesh) o.material = new THREE.MeshStandardMaterial({ color: 0x15213d, roughness: 0.7 }); });
  P.src_marks.traverse((o) => { if (o.isMesh) o.material = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.6, emissive: 0x444444 }); });

  const waterSide = new THREE.MeshStandardMaterial({ color: 0x2f86d6, transparent: true, opacity: 0.42, roughness: 0.15, side: THREE.DoubleSide, depthWrite: false });
  const waterTop = new THREE.MeshStandardMaterial({ color: 0x1b5594, transparent: true, opacity: 0.85, roughness: 0.1, side: THREE.DoubleSide, depthWrite: false });

  // メスシリンダー（原点が底の中心。手に持つと上がって傾く）
  cylGroup = new THREE.Group();
  root.add(cylGroup);
  cylGroup.add(P.cylinder, P.cyl_base, P.cyl_marks);
  liquid = new THREE.Mesh(liquidGeometry(), waterSide);
  surface = new THREE.Mesh(surfaceGeometry(), waterTop);
  liquid.renderOrder = 1; surface.renderOrder = 2;
  cylGroup.add(liquid, surface);

  // ビーカー（原点が注ぎ口。注ぐときは注ぎ口を中心に傾く）
  beakerGroup = new THREE.Group();
  root.add(beakerGroup);
  beakerGroup.add(P.beaker_src, P.src_marks);
  for (const n of ["beaker_src", "src_marks"]) P[n].position.set(-SPOUT[0], -SPOUT[1], -SPOUT[2]);
  beakerWater = new THREE.Mesh(new THREE.CylinderGeometry(31, 31, 88, 40).rotateX(Math.PI / 2),
    new THREE.MeshStandardMaterial({ color: 0x4a9be0, transparent: true, opacity: 0.45, roughness: 0.15, side: THREE.DoubleSide, clippingPlanes: [beakerClip], depthWrite: false }));
  beakerWater.position.set(BEAKER_C[0] - SPOUT[0], 0, 2 + 44 - SPOUT[2]);
  beakerWater.renderOrder = 1;
  beakerSurface = new THREE.Mesh(new THREE.CircleGeometry(31, 48), waterTop.clone());
  beakerSurface.material.opacity = 0.6;
  beakerSurface.renderOrder = 2;
  beakerGroup.add(beakerWater, beakerSurface);

  // こまごめピペット（原点が先。机の上では寝かせて置く）
  pipGroup = new THREE.Group();
  root.add(pipGroup);
  pipInner = new THREE.Group();
  pipGroup.add(pipInner);
  bulbWrap = new THREE.Group(); // ゴム球を軸のまわりでへこませるため
  pipInner.add(P.pipette, bulbWrap);
  bulbWrap.add(P.pipette_bulb);
  P.pipette.position.set(-PIP_X, 0, 0);
  P.pipette_bulb.position.set(-PIP_X, 0, 0);
  pipWater = new THREE.Mesh(new THREE.CylinderGeometry(1.6, 0.35, 1, 16).rotateX(-Math.PI / 2).translate(0, 0, 0.5), waterSide.clone());
  pipWater.material.opacity = 0.75;
  pipWater.position.z = 0.3;
  pipWater.renderOrder = 1;
  pipGroup.add(pipWater);

  // 水の流れ（細い棒で表す）
  const stream = new THREE.MeshStandardMaterial({ color: 0x4a9be0, transparent: true, opacity: 0.7, roughness: 0.1 });
  pourStream = beam(stream);
  dropStream = beam(stream);

  // 指で触りやすくするための、見えない当たり判定
  addProxy(cylGroup, "cyl", new THREE.CylinderGeometry(24, 24, 205).rotateX(Math.PI / 2).translate(0, 0, 102));
  addProxy(beakerGroup, "beaker", new THREE.CylinderGeometry(40, 40, 94).rotateX(Math.PI / 2).translate(BEAKER_C[0] - SPOUT[0], 0, 45 - SPOUT[2]));
  addProxy(pipInner, "pipette", new THREE.CylinderGeometry(14, 14, 160).rotateX(Math.PI / 2).translate(0, 0, 75));

  // 机
  const desk = new THREE.Mesh(new THREE.PlaneGeometry(4000, 3000), new THREE.MeshStandardMaterial({ color: 0xb59a78, roughness: 0.9 }));
  desk.position.set(0, 1200, -0.2);
  root.add(desk);
}

/** メスシリンダーの中の水の側面と底（形は毎回 setLiquid で決める） */
function liquidGeometry() {
  const g = new THREE.BufferGeometry();
  const pos = new Float32Array((SEG + 1) * 2 * 3 + (SEG + 1) * 3 + 3);
  g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  const idx = [];
  for (let i = 0; i < SEG; i++) { // 側面
    const a = i * 2, b = (i + 1) * 2;
    idx.push(a, b, a + 1, b, b + 1, a + 1);
  }
  const c = (SEG + 1) * 2 + (SEG + 1); // 底の中心
  for (let i = 0; i < SEG; i++) idx.push(c, (SEG + 1) * 2 + i + 1, (SEG + 1) * 2 + i);
  g.setIndex(idx);
  return g;
}
/** 水面（へこんだ形） */
function surfaceGeometry() {
  const g = new THREE.BufferGeometry();
  const n = RINGS.length;
  g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * (SEG + 1) * 3), 3));
  const idx = [];
  for (let j = 0; j < n - 1; j++) for (let i = 0; i < SEG; i++) {
    const a = j * (SEG + 1) + i, b = a + 1, c = a + SEG + 1, d = c + 1;
    idx.push(a, c, b, b, c, d);
  }
  g.setIndex(idx);
  return g;
}
/** 液の量 v（mL）と傾き tilt（度、Y軸まわり）から、水の形を作る */
function setLiquid(v, tilt) {
  const zc = G.levelZ(v);
  const tn = Math.tan(tilt * RAD);
  const h = (x, r) => zc + x * tn + meniscus(r);
  const lp = liquid.geometry.attributes.position.array;
  let k = 0;
  for (let i = 0; i <= SEG; i++) {
    const a = (i / SEG) * Math.PI * 2, x = R_LIQ * Math.cos(a), y = R_LIQ * Math.sin(a);
    lp[k++] = x; lp[k++] = y; lp[k++] = G.Z0 + 0.2;
    lp[k++] = x; lp[k++] = y; lp[k++] = Math.max(G.Z0 + 0.2, h(x, R_LIQ));
  }
  for (let i = 0; i <= SEG; i++) {
    const a = (i / SEG) * Math.PI * 2;
    lp[k++] = R_LIQ * Math.cos(a); lp[k++] = R_LIQ * Math.sin(a); lp[k++] = G.Z0 + 0.2;
  }
  lp[k++] = 0; lp[k++] = 0; lp[k++] = G.Z0 + 0.2;
  liquid.geometry.attributes.position.needsUpdate = true;
  liquid.geometry.computeVertexNormals();
  liquid.geometry.computeBoundingSphere();

  const sp = surface.geometry.attributes.position.array;
  k = 0;
  for (const r of RINGS) for (let i = 0; i <= SEG; i++) {
    const a = (i / SEG) * Math.PI * 2, x = r * Math.cos(a), y = r * Math.sin(a);
    sp[k++] = x; sp[k++] = y; sp[k++] = Math.max(G.Z0 + 0.25, h(x, r));
  }
  surface.geometry.attributes.position.needsUpdate = true;
  surface.geometry.computeVertexNormals();
  surface.geometry.computeBoundingSphere();
  const show = v > 0.05;
  liquid.visible = show; surface.visible = show;
}

function beam(mat) {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(1, 1, 1, 10).translate(0, 0.5, 0), mat);
  m.visible = false;
  m.renderOrder = 1;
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

// ------------------------------------------------------------
// 目の高さとカメラ
// ------------------------------------------------------------
const pv = { eye: 150 };   // 指で動かしている途中の目の高さ
let shownLift = 0, shownTilt = 0;

function placeCamera() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h || !root) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  const eye = new THREE.Vector3(0, -EYE_D, pv.eye);
  let target, half;
  if (key === "read") {
    target = new THREE.Vector3(0, 0, 108 + shownLift * 0.6); // 手に持って上げたときも見えるように
    half = Math.max(118 + shownLift * 0.4, 80 / camera.aspect);
  } else {
    target = new THREE.Vector3(-10, 0, 140 + shownLift * 0.3);
    half = Math.max(175, 205 / camera.aspect);
  }
  const dist = eye.distanceTo(target);
  camera.fov = 2 * Math.atan(half / dist) / RAD;
  camera.position.copy(local(eye.x, eye.y, eye.z));
  camera.up.set(0, 1, 0);
  camera.lookAt(local(target.x, target.y, target.z));
  camera.updateMatrixWorld();
  // 拡大しているときは、目の高さや水の量が変わっても、液面が画面の同じところに見えるようにする
  // （目の位置は変えないので、目の高さによる見え方のずれはそのまま）
  camera.clearViewOffset();
  camera.updateProjectionMatrix();
  const p = local(0, 0, G.levelZ(shownV) + shownLift).project(camera);
  const lv = [(p.x + 1) / 2, (1 - p.y) / 2];
  if (levelAt) pz.follow(lv[0] - levelAt[0], lv[1] - levelAt[1]);
  levelAt = lv;
  pz.apply(camera, w, h);
  // 目の高さのつまみ
  const th = eyeTrack.clientHeight;
  eyeKnob.style.top = `${(1 - (pv.eye - G.EYE_MIN) / (G.EYE_MAX - G.EYE_MIN)) * th}px`;
}
new ResizeObserver(() => { levelAt = null; placeCamera(); }).observe(stageEl);

// 拡大・縮小（ピンチ）。表示は毎フレーム placeCamera で直す
let levelAt = null; // 直前の液面の位置（拡大していないときの画面での割合）
const pz = new PinchZoom(canvas, {
  max: 9,
  pan: false, // 1本の指で上下になぞるのは、目の高さを変える操作
  onChange: () => {},
  onEnd: (z) => { if (S && (z >= 2) !== S.zoom) act("zoom", "camera", { on: z >= 2 }); },
  cancel: (id) => { if (drag && drag.id === id) { setEye(drag.eye0); drag = null; } },
});

function setEye(z) { pv.eye = clamp(z, G.EYE_MIN, G.EYE_MAX); }
function flushEye() {
  if (!S || !session) return;
  const z = r1(pv.eye);
  if (z !== S.eye) act("eye", "eye", { to: z });
}

// 目の高さのつまみ（上下になぞる）
let eyeDrag = null;
eyeTrack.addEventListener("pointerdown", (e) => {
  eyeDrag = e.pointerId;
  try { eyeTrack.setPointerCapture(e.pointerId); } catch { /* 取り込めなくても続ける */ }
  eyeFromTrack(e);
});
eyeTrack.addEventListener("pointermove", (e) => { if (eyeDrag === e.pointerId) eyeFromTrack(e); });
const endEye = (e) => { if (eyeDrag === e.pointerId) { eyeDrag = null; flushEye(); } };
eyeTrack.addEventListener("pointerup", endEye);
eyeTrack.addEventListener("pointercancel", endEye);
function eyeFromTrack(e) {
  const r = eyeTrack.getBoundingClientRect();
  setEye(G.EYE_MIN + (1 - clamp((e.clientY - r.top) / r.height, 0, 1)) * (G.EYE_MAX - G.EYE_MIN));
}
// ▲▼：少しずつ動かす（押し続けると続けて動く）
for (const [id, dz] of [["eyeUp", 1], ["eyeDown", -1]]) {
  const b = document.getElementById(id);
  let timer = null;
  const stop = () => { if (timer) { clearInterval(timer); timer = null; flushEye(); } };
  b.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    setEye(pv.eye + dz);
    let n = 0;
    timer = setInterval(() => { n++; setEye(pv.eye + dz * (n > 8 ? 3 : 1)); }, 90);
  });
  b.addEventListener("pointerup", stop);
  b.addEventListener("pointerleave", stop);
  b.addEventListener("pointercancel", stop);
}
// ------------------------------------------------------------
// 課題と状態
// ------------------------------------------------------------
let ti = 0, key, S, session, shownV = 0;
const toasted = new Set();

function setupTask() {
  key = taskKeys[ti];
  const setup = G.makeSetup(key);
  S = G.newState(key, setup);
  session = new Session({ studentId: sid, testId: `cylinder-${key}`, mode: MODE });
  session.log("start", "task", { setup, initial: G.snapshot(S), input: TOUCH ? "touch" : "mouse" });
  pv.eye = S.eye;
  pz.reset();
  levelAt = null;
  toasted.clear();
  const measure = key === "measure";
  beakerGroup.visible = measure;
  pipGroup.visible = measure;
  shownV = S.vCyl;
  canvas.style.visibility = "visible";
  renderPanel();
  placeCamera();
}

const nowT = () => (performance.now() - session.startedAt) / 1000;

/** 操作を記録して、状態に反映する */
function act(action, target, detail = {}) {
  if (action !== "eye") flushEye(); // 動かした目の高さを先に記録して、順番をそろえる
  const ev = session.log(action, target, detail);
  for (const d of G.apply(S, ev)) {
    session.log(d.action, "cylinder", { ...d, derived: true });
    if (d.action === "spill" && !toasted.has("spill")) { toasted.add("spill"); toast("メスシリンダーから水があふれた！"); }
  }
  renderTools();
  return ev;
}

/** いまの時刻まで流れを進めた、表示用の状態（本当の状態は変えない） */
function preview() {
  const D = JSON.parse(JSON.stringify(S));
  const out = [];
  G.advance(D, nowT(), out);
  if (out.length && !toasted.has("spill")) { toasted.add("spill"); toast("メスシリンダーから水があふれた！"); }
  return D;
}

// ------------------------------------------------------------
// 指（マウス）の操作：器具をタップする／画面を上下になぞって目の高さを変える
// ------------------------------------------------------------
const ray = new THREE.Raycaster();
let drag = null;

function setRay(e) {
  const r = canvas.getBoundingClientRect();
  ray.setFromCamera(new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1), camera);
}

canvas.addEventListener("pointerdown", (e) => {
  if (!root || !S || pz.down(e, null) || drag) return;
  try { canvas.setPointerCapture(e.pointerId); } catch { /* 取り込めなくても続ける */ }
  drag = { id: e.pointerId, x0: e.clientX, y0: e.clientY, y: e.clientY, eye0: pv.eye, moved: false };
});
canvas.addEventListener("pointermove", (e) => {
  if (!drag || drag.id !== e.pointerId) return;
  if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) >= 10) drag.moved = true;
  if (drag.moved) { // 指を上へ動かすと目が上がる
    const mmPerPx = pz.s >= 2 ? 0.25 : (G.EYE_MAX - G.EYE_MIN) / canvas.clientHeight;
    setEye(drag.eye0 + (drag.y0 - e.clientY) * mmPerPx);
  }
});
function endDrag(e) {
  if (!drag || drag.id !== e.pointerId) return;
  const d = drag;
  drag = null;
  if (!S) return;
  if (d.moved) { flushEye(); return; }
  setRay(e);
  const hits = ray.intersectObjects(proxies.filter((p) => p.parent.visible !== false && visibleTree(p)), false);
  if (hits.length) tap(hits[0].object.userData.kind);
}
canvas.addEventListener("pointerup", endDrag);
canvas.addEventListener("pointercancel", (e) => { if (drag && drag.id === e.pointerId) { drag = null; flushEye(); } });
function visibleTree(o) { for (; o; o = o.parent) if (!o.visible) return false; return true; }

const LABEL = { beaker: "ビーカー", pipette: "こまごめピペット", cyl: "メスシリンダー" };
function tap(kind) {
  if (S.flow) return;
  const h = S.hand;
  if (h === "pipette" && kind !== "pipette") { act("tip", "pipette", { to: kind === "cyl" ? "cyl" : "beaker" }); return; }
  if (h === "beaker" && kind === "cyl") return; // ビーカーはもうメスシリンダーの口にある
  if (h === kind) { act("hold", kind, { what: "none" }); return; }
  if (h !== "none") { toast(`持っている${LABEL[h]}を置いてから、ほかの器具を持ちましょう。`); return; }
  act("hold", kind, { what: kind });
}

// ------------------------------------------------------------
// 毎フレームの表示
// ------------------------------------------------------------
const tmpA = new THREE.Vector3(), tmpB = new THREE.Vector3();
const pipQ = new THREE.Quaternion(), qLying = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.PI / 2, 0));
const qUp = new THREE.Quaternion();
let beakerTilt = 0;

function frame() {
  requestAnimationFrame(frame);
  if (!S) return;
  const D = preview();
  shownV = D.vCyl;
  const k = 0.2; // 動きのなめらかさ

  // メスシリンダー：手に持つと上がって少し傾く
  const held = D.hand === "cyl";
  shownLift += ((held ? G.LIFT : 0) - shownLift) * k;
  shownTilt += ((held ? HELD_TILT : 0) - shownTilt) * k;
  if (Math.abs(shownLift - (held ? G.LIFT : 0)) < 0.05) shownLift = held ? G.LIFT : 0;
  cylGroup.position.set(0, 0, shownLift);
  cylGroup.rotation.set(0, shownTilt * RAD, 0);
  setLiquid(D.vCyl, shownTilt);

  if (key === "measure") {
    // ビーカー：持つとメスシリンダーの口へ。注いでいる間は大きく傾ける
    const atMouth = D.hand === "beaker";
    const goalTilt = !atMouth ? 0 : D.flow === "pour" ? 78 : 42;
    beakerTilt += (goalTilt - beakerTilt) * k;
    const home = tmpA.set(BEAKER_HOME.x - (BEAKER_C[0] - SPOUT[0]), BEAKER_HOME.y, SPOUT[2]);
    const goal = atMouth ? POUR_AT : home;
    beakerGroup.position.lerp(goal, k);
    beakerGroup.rotation.set(0, -beakerTilt * RAD, 0);
    // ビーカーの水：注ぎ口から底の中心までの軸にそって、水の量に合う高さで切る
    beakerGroup.updateMatrixWorld();
    const hB = D.vBeaker * BEAKER_ML_MM;
    const bottom = new THREE.Vector3(BEAKER_C[0] - SPOUT[0], 0, 2 - SPOUT[2]).applyMatrix4(beakerGroup.matrix);
    const axis = new THREE.Vector3(0, 0, 1).applyQuaternion(beakerGroup.quaternion);
    const zs = bottom.z + axis.z * hB;
    const n = local(0, 0, 1).sub(local(0, 0, 0)).normalize();
    beakerClip.setFromNormalAndCoplanarPoint(n.clone().negate(), local(0, 0, zs));
    beakerWater.visible = D.vBeaker > 0.3;
    beakerSurface.visible = beakerWater.visible && beakerTilt < 1;
    beakerSurface.position.set(BEAKER_C[0] - SPOUT[0], 0, 2 + hB - SPOUT[2]);
    // 注いでいる水
    const lvl = G.levelZ(D.vCyl) + shownLift;
    if (D.flow === "pour" && D.vBeaker > 0 && beakerTilt > 60) setBeam(pourStream, beakerGroup.position, tmpB.set(9, 0, lvl), 1.3);
    else pourStream.visible = false;

    // こまごめピペット：机に寝かせてある／持つと先をビーカーかメスシリンダーに入れる
    let goalP, goalQ;
    if (D.hand !== "pipette") { goalP = PIP_HOME; goalQ = qLying; }
    else if (D.tip === "cyl") {
      const z = D.flow === "suck" ? Math.max(G.Z0 + 4, G.levelZ(D.vCyl) - 4) : 162;
      goalP = tmpB.set(4, 0, z + shownLift); goalQ = qUp;
    } else goalP = tmpB.set(BEAKER_HOME.x - 8, BEAKER_HOME.y, 9), goalQ = qUp;
    pipGroup.position.lerp(goalP, k);
    pipQ.copy(pipGroup.quaternion).slerp(goalQ, k);
    pipGroup.quaternion.copy(pipQ);
    const squeezed = D.flow === "squeeze" ? 0.72 : D.flow === "suck" ? 0.88 : 1;
    bulbWrap.scale.set(squeezed, squeezed, 1);
    pipWater.visible = D.vPip > 0.01;
    pipWater.scale.set(1, 1, 8 + (D.vPip / G.PIP_CAP) * 62);
    // ピペットから出る水
    if (D.hand === "pipette" && D.tip === "cyl" && D.flow === "squeeze" && D.vPip > 0) {
      setBeam(dropStream, tmpA.set(4, 0, lvl), pipGroup.position, 0.45);
    } else dropStream.visible = false;
  }
  placeCamera();
  renderer.render(scene, camera);
}

// ------------------------------------------------------------
// パネル
// ------------------------------------------------------------
function renderPanel() {
  const task = G.TASKS[key];
  document.getElementById("taskNo").textContent = `課題 ${ti + 1} / ${taskKeys.length}　${task.title}`;
  const read = key === "read";
  panel.innerHTML = `
    <h2>${task.title}</h2>
    <p class="instruction">${read
      ? "メスシリンダーに入っている<b>水の体積</b>を、目盛りを正しく読んで答えましょう。"
      : `メスシリンダーに、水を <b>${S.target}.0 mL</b> 正しくはかりとりましょう。`}</p>
    <div class="howto"><ul>
      <li>目の高さ：右の<b>つまみ</b>を上下に動かすか、画面を<b>上下になぞる</b>と変わります（▲▼で少しずつ）。</li>
      <li>拡大：2本の指を<b>広げる</b>と大きく、<b>せばめる</b>と小さくなります${TOUCH ? "" : "（マウスはホイール）"}。目の高さは変わりません。</li>
      ${read ? "<li>メスシリンダー：<b>タップ</b>すると手に持ちます。もう一度タップで置きます。</li>"
        : `<li>器具：<b>タップ</b>で持つ／置く。</li>
      <li>ビーカー：持つとメスシリンダーの口に当てます。「注ぐ」を<b>押している間</b>、水が入ります。</li>
      <li>こまごめピペット：持ったら、先を入れたい器具（ビーカー・メスシリンダー）を<b>タップ</b>します。「吸い上げる」「ゴム球を押す」は<b>押している間</b>はたらきます（軽く押すと1滴）。</li>`}
    </ul></div>
    <div class="tools" id="tools"></div>
    ${read ? `<label class="answer">読んだ値 <input id="answer" inputmode="decimal" autocomplete="off" maxlength="6"> mL</label>` : ""}
    <div class="btns">
      ${answerButton()}
      <button type="button" id="doneBtn" class="primary">できた</button>
    </div>`;
  document.getElementById("doneBtn").addEventListener("click", submit);
  bindAnswer(modal, "cylinder", key, () => ({ S }));
  renderTools();
}

/** 持っている器具に合わせた操作ボタン */
function renderTools() {
  const box = document.getElementById("tools");
  if (!box || !S) return;
  const h = S.hand;
  let html = "";
  if (h === "none") html = `<p class="hint">${key === "read" ? "" : "使う器具をタップして持ちましょう。"}</p>`;
  if (h === "cyl") html = `<p class="hint">メスシリンダーを手に持っています。</p><button type="button" data-put="cyl">メスシリンダーを机に置く</button>`;
  if (h === "beaker") html = `<p class="hint">ビーカーをメスシリンダーの口に当てています。</p>
    <button type="button" class="hold" data-flow="pour">押している間、注ぐ</button>
    <button type="button" data-put="beaker">ビーカーを置く</button>`;
  if (h === "pipette") html = `<p class="hint">ピペットの先：<b>${S.tip === "cyl" ? "メスシリンダーの中" : "ビーカーの水の中"}</b>（中の水 約 ${r1(S.vPip)} mL）</p>
    <div class="row2">
      <button type="button" class="hold" data-flow="suck">吸い上げる</button>
      <button type="button" class="hold" data-flow="squeeze">ゴム球を押す</button>
    </div>
    <div class="row2">
      <button type="button" data-tip="beaker" class="${S.tip === "beaker" ? "on" : ""}">先をビーカーへ</button>
      <button type="button" data-tip="cyl" class="${S.tip === "cyl" ? "on" : ""}">先をメスシリンダーへ</button>
    </div>
    <button type="button" data-put="pipette">ピペットを置く</button>`;
  box.innerHTML = html;
  box.querySelectorAll("[data-put]").forEach((b) => b.addEventListener("click", () => { if (!S.flow) act("hold", b.dataset.put, { what: "none" }); }));
  box.querySelectorAll("[data-tip]").forEach((b) => b.addEventListener("click", () => {
    if (!S.flow && S.tip !== b.dataset.tip) act("tip", "pipette", { to: b.dataset.tip });
  }));
  box.querySelectorAll("[data-flow]").forEach((b) => {
    const f = b.dataset.flow;
    const target = f === "pour" ? "beaker" : "pipette";
    const stop = () => {
      if (S && S.flow === f) act(f + "_stop", target);
      b.classList.remove("on");
    };
    b.addEventListener("pointerdown", (e) => {
      e.preventDefault();
      if (S.flow) return;
      try { b.setPointerCapture(e.pointerId); } catch { /* 取り込めなくても続ける */ }
      act(f + "_start", target);
      // act で作り直したボタンではなく、押したボタンで離すのを待つ
      const nb = document.querySelector(`[data-flow="${f}"]`);
      if (nb) nb.classList.add("on");
      const up = () => { window.removeEventListener("pointerup", up); window.removeEventListener("pointercancel", up); stop(); };
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    });
    b.addEventListener("contextmenu", (e) => e.preventDefault());
  });
}

async function submit() {
  if (!S) return;
  if (S.flow) act(S.flow + "_stop", S.flow === "pour" ? "beaker" : "pipette");
  let answer;
  if (key === "read") {
    answer = String(document.getElementById("answer").value || "").trim()
      .replace(/[０-９．]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));
    if (!/^\d+(\.\d+)?$/.test(answer)) { toast("読んだ値を、数字で入力しましょう。"); return; }
  }
  const msg = key === "read" ? `<p>「${answer} mL」で提出しますか？<br>提出すると、この課題には戻れません。</p>` : "<p>これで提出しますか？<br>提出すると、この課題には戻れません。</p>";
  if (!PRACTICE) {
    const i = await modal(msg, [{ label: "もどる" }, { label: "提出する", cls: "primary" }]);
    if (i !== 1) return;
  }
  flushEye();
  const ev = session.log("submit", "task", key === "read" ? { answer } : {});
  G.apply(S, ev);
  ev.state = G.snapshot(S);
  const criteria = G.grade(key, session.events);
  const score = criteria.filter((c) => c.passed).length;
  session.finish({ score, maxScore: criteria.length, criteria });
  if (PRACTICE && await practiceResult(modal, "cylinder", key, criteria, { S }, ti === taskKeys.length - 1)) { setupTask(); return; }
  ti++;
  if (ti < taskKeys.length) setupTask(); else showEnd();
}

function showEnd() {
  document.getElementById("taskNo").textContent = "おわり";
  pz.reset();
  S = null;
  canvas.style.visibility = "hidden";
  document.getElementById("eyeCtl").hidden = true;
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
  pipGroup.position.copy(PIP_HOME);
  pipGroup.quaternion.copy(qLying);
  beakerGroup.position.set(BEAKER_HOME.x - (BEAKER_C[0] - SPOUT[0]), BEAKER_HOME.y, SPOUT[2]);
  setupTask();
  // 動作確認用（?debug=1 のときだけ）
  if (params.get("debug") === "1") {
    window.__cy = { THREE, scene, camera, root, P, pv, get S() { return S; }, act, tap, flushEye, placeCamera, preview, pz, get session() { return session; } };
  }
  requestAnimationFrame(frame);
}).catch((err) => {
  console.error(err);
  document.getElementById("loading").textContent =
    "3Dモデルを読み込めませんでした。インターネットにつながっているか確かめて、ページを開き直してください。";
});
