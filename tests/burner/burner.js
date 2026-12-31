// =============================================================
// ガスバーナーテスト：3D表示と操作
// URL: tests/burner/index.html?sid=2-3-15&tasks=ignite,extinguish
//
// 3Dモデルは SolidCraft で作った assets/models/gas_burner.glb。
// モデルの中は mm 単位・Z軸が上（SolidCraft と同じ）なので、
// このファイルの座標もすべて「モデルの中の mm」で書いている。
// =============================================================
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { Session, pendingCount, retrySend, lastSendError, checkCode, setCode } from "../../js/logger.js";
import { params, sid, MODE, PRACTICE, pickTasks, backUrl, answerButton, bindAnswer, practiceResult, practiceEnd } from "../../js/page.js";
import { PinchZoom } from "../../js/pinch.js";

const G = globalThis.BurnerGrader;
const TASK_ORDER = ["ignite", "extinguish"];
const taskKeys = pickTasks(TASK_ORDER);

const TEXT = {
  ignite: {
    instruction: "ガスバーナーに火をつけ、炎の大きさを<b>約10cm</b>にして、<b>青い炎</b>（適正な炎）に調節しましょう。終わったら「できた」を押します。",
  },
  extinguish: {
    instruction: "ガスバーナーの<b>火を消して</b>、ガスが出ない状態にしましょう。終わったら「できた」を押します。",
  },
};

const panel = document.getElementById("panel");
const canvas = document.getElementById("view");
const stage = document.getElementById("stage");
const toastEl = document.getElementById("toast");
const modalEl = document.getElementById("modal");
const holdMark = document.getElementById("holdMark");
const flameBox = document.getElementById("flameBox");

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
const flameCam = new THREE.PerspectiveCamera(20, 1, 0.005, 10); // ねじを拡大しているときに、炎を映すカメラ

let root;          // モデル全体（この中は mm・Z軸が上）
const P = {};      // 名前で探した部品
let valvePivot, cockPivot, matchPivot, screwMats = {}, shown = {}, flame, matchFlame, boomFx;
const proxies = []; // 指で触りやすくするための、見えない当たり判定

// モデルの寸法（mm）
const TOP = 165;                 // 筒の口の高さ。炎はここから出る
const GAS_Z = 54, AIR_Z = 63;    // ガス調節ねじ・空気調節ねじの中心の高さ
const AIR_REST = -0.9;           // 空気調節ねじを閉めきったとき、ガス調節ねじに接するように下げる量
const GAP_PER_TURN = 2.5;        // 空気調節ねじを1回転開けたときに開く、2つのねじのすき間
const VALVE_AXIS = [250, 0];     // 元栓のつまみの軸
const COCK_AXIS = [30, 0];       // コックのレバーの軸

const VIEW = { target: [110, 0, 160], dir: [0, -1, 0.35], half: [195, 180] };
const FLAME_VIEW = { target: [-32, 0, 240], half: [56, 95] };  // 小窓に映す範囲（炎と定規）
const SCREW_ZOOM = 4.6;          // ねじをタップしたときの倍率
const PX_PER_TURN = 420;         // ねじを1回転させるのに指を動かす長さ（画素）。拡大していなくても同じ

async function loadModel() {
  const gltf = await new GLTFLoader().loadAsync("../../assets/models/gas_burner.glb");
  scene.add(gltf.scene);
  // 部品の親（mm→m の縮小と、Z上→Y上の回転を持つノード）を基準にする
  root = gltf.scene.getObjectByName("barrel").parent;
  scene.updateMatrixWorld(true); // local() で座標を変換できるようにする
  for (const n of ["body_base", "gas_screw", "air_screw", "barrel", "cock", "gas_tap", "main_valve", "hose", "match"]) {
    P[n] = root.getObjectByName(n);
    if (!P[n]) throw new Error(`モデルに部品「${n}」がありません`);
  }
  // 元栓のつまみと、コックのレバーは、それぞれの軸（上下方向）を中心に回す
  valvePivot = pivotAt(P.main_valve, VALVE_AXIS);
  cockPivot = pivotAt(P.cock, COCK_AXIS);

  // マッチは頭（原点）を中心に動かす。手に持ったように斜めにする
  matchPivot = new THREE.Group();
  root.add(matchPivot);
  matchPivot.add(P.match);
  P.match.rotation.set(0, 0, Math.PI);
  matchPivot.rotation.set(0, -0.45, 0);
  matchPivot.visible = false;

  // ねじを光らせる（押さえている・回している）ために、材質を自分専用にしておく。
  // 目印の色を面ごとに付けたので、ねじは複数のメッシュに分かれていることがある
  for (const k of ["gas", "air"]) {
    screwMats[k] = [];
    P[`${k}_screw`].traverse((o) => {
      if (o.isMesh) { o.material = o.material.clone(); screwMats[k].push(o.material); }
    });
  }

  addProxy(P.gas_screw, "gas", new THREE.CylinderGeometry(20, 20, 15, 24).rotateX(Math.PI / 2).translate(0, 0, GAS_Z - 3));
  addProxy(P.air_screw, "air", new THREE.CylinderGeometry(20, 20, 15, 24).rotateX(Math.PI / 2).translate(0, 0, AIR_Z + 3));
  addProxy(P.main_valve, "valve", new THREE.BoxGeometry(36, 36, 30).translate(VALVE_AXIS[0], 0, 58));
  addProxy(P.cock, "cock", new THREE.BoxGeometry(18, 40, 18).translate(COCK_AXIS[0], -12, 44));
  addProxy(P.match, "match", new THREE.SphereGeometry(20, 12, 8));

  // 机
  const desk = new THREE.Mesh(new THREE.PlaneGeometry(4000, 3000),
    new THREE.MeshStandardMaterial({ color: 0xd9cfbd, roughness: 0.9 }));
  desk.position.set(110, 1200, -0.2);
  root.add(desk);

  root.add(makeRuler());
  flame = makeFlame();
  root.add(flame);
  matchFlame = makeFlamePart(0xff9a1f, 0.95);
  matchFlame.scale.set(2.6, 2.6, 11);
  root.add(matchFlame);
  boomFx = new THREE.Mesh(new THREE.SphereGeometry(1, 20, 12),
    new THREE.MeshBasicMaterial({ color: 0xff8a00, transparent: true, opacity: 0, depthWrite: false }));
  boomFx.position.set(0, 0, TOP + 25);
  root.add(boomFx);
}

function pivotAt(obj, [x, y]) {
  const g = new THREE.Group();
  g.position.set(x, y, 0);
  root.add(g);
  g.add(obj);
  obj.position.set(-x, -y, 0);
  return g;
}

function addProxy(parent, kind, geom) {
  const m = new THREE.Mesh(geom, new THREE.MeshBasicMaterial({ visible: false }));
  m.userData.kind = kind;
  parent.add(m);
  proxies.push(m);
}

// 炎の形（しずく形の回転体）。高さ 0〜1、半径 1 に正規化してある
function flameGeometry() {
  const pts = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16;
    pts.push(new THREE.Vector2(Math.max(0.001, Math.pow(1 - t, 0.8) * (0.55 + 1.6 * t) / 1.05), t));
  }
  return new THREE.LatheGeometry(pts, 32).rotateX(Math.PI / 2);
}
const FLAME_GEOM = flameGeometry();

function makeFlamePart(color, opacity) {
  const mat = new THREE.ShaderMaterial({
    uniforms: { color: { value: new THREE.Color(color) }, opacity: { value: opacity } },
    vertexShader: "varying float h; void main(){ h = position.z; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }",
    fragmentShader: "uniform vec3 color; uniform float opacity; varying float h;" +
      "void main(){ float a = opacity * (1.0 - smoothstep(0.5, 1.0, h)) * (0.55 + 0.45 * smoothstep(0.0, 0.2, h));" +
      " gl_FragColor = vec4(color, a); }",
    transparent: true, depthWrite: false, side: THREE.DoubleSide,
  });
  return new THREE.Mesh(FLAME_GEOM, mat);
}

function makeFlame() {
  const g = new THREE.Group();
  g.position.set(0, 0, TOP); // 筒の口
  g.userData.outer = makeFlamePart(0xffae34, 0.85);
  g.userData.inner = makeFlamePart(0x2f7dff, 0.8);
  g.userData.inner.renderOrder = 2;
  g.add(g.userData.outer, g.userData.inner);
  g.visible = false;
  return g;
}

// 炎の高さを見るための、筒の口を 0 にした定規（cm）
function makeRuler() {
  const H = 160, W = 26, PX = 4; // mm と、1mm あたりの画素数
  const c = document.createElement("canvas");
  c.width = W * PX; c.height = H * PX;
  const x = c.getContext("2d");
  x.fillStyle = "#fffdf5"; x.fillRect(0, 0, c.width, c.height);
  x.strokeStyle = "#333"; x.fillStyle = "#333"; x.lineWidth = 2;
  x.font = `bold ${7 * PX}px sans-serif`;
  for (let mm = 0; mm <= 150; mm += 5) {
    const y = c.height - (mm + 5) * PX;
    const len = mm % 10 === 0 ? 9 : 5;
    x.beginPath(); x.moveTo(0, y); x.lineTo(len * PX, y); x.stroke();
    if (mm % 10 === 0) x.fillText(String(mm / 10), 11 * PX, y + 2.5 * PX);
  }
  x.font = `${5 * PX}px sans-serif`;
  x.fillText("cm", 13 * PX, 6 * PX);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const m = new THREE.Mesh(new THREE.PlaneGeometry(W, H), new THREE.MeshBasicMaterial({ map: tex }));
  m.rotation.x = Math.PI / 2;     // 手前（-Y）を向ける
  const RX = -66; // 台にぶつからないよう、左に立てる
  m.position.set(RX, 0, TOP - 5 + H / 2);
  // 定規を立てるスタンド
  const g = new THREE.Group();
  const metal = new THREE.MeshStandardMaterial({ color: 0x777d86, metalness: 0.6, roughness: 0.4 });
  const pole = new THREE.Mesh(new THREE.CylinderGeometry(2, 2, TOP - 5, 12).rotateX(Math.PI / 2), metal);
  pole.position.set(RX, 2.5, (TOP - 5) / 2);
  const foot = new THREE.Mesh(new THREE.CylinderGeometry(14, 14, 4, 24).rotateX(Math.PI / 2), metal);
  foot.position.set(RX, 2.5, 2);
  g.add(m, pole, foot);
  return g;
}

function local(x, y, z) { return root.localToWorld(new THREE.Vector3(x, y, z)); }

function placeCamera() {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (!w || !h || !root) return;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  const v = VIEW;
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const dist = Math.max(v.half[1] / tan, v.half[0] / (tan * camera.aspect)) * 1.08;
  const d = new THREE.Vector3(...v.dir).normalize().multiplyScalar(dist);
  camera.position.copy(local(v.target[0] + d.x, v.target[1] + d.y, v.target[2] + d.z));
  camera.up.set(0, 1, 0);
  camera.lookAt(local(...v.target));
  camera.updateMatrixWorld(); // 次の描画を待たずに、タップの判定に使えるようにする
  applyZoom();
}

// ------------------------------------------------------------
// 拡大・縮小（ピンチ）と、炎の小窓
// ------------------------------------------------------------
const pz = new PinchZoom(canvas, {
  onChange: applyZoom,
  onEnd: (z) => { if (S) session.log("view", "camera", { zoom: Math.round(z * 10) / 10 }); },
  cancel: (id) => { drags.delete(id); if (S) { updateFingerHold(); paintScrews(); } },
});

/** 点（モデルの座標）が画面のどこに見えるか（左上が 0,0、右下が 1,1） */
function screenAt(x, y, z) {
  const p = local(x, y, z).project(camera);
  return [(p.x + 1) / 2, (1 - p.y) / 2];
}

function applyZoom() {
  if (!root) return;
  pz.apply(camera, canvas.clientWidth, canvas.clientHeight);
  // 炎のところが画面の外に出たら、小窓で見せる
  const [fx, fy] = screenAt(0, 0, TOP + 100);
  flameBox.hidden = !S || pz.s < 1.2 || (fx > 0.05 && fx < 0.95 && fy > 0.02 && fy < 0.95);
}

/** ねじのあたりを大きく見る */
function zoomToScrews() {
  pz.animateTo(pz.toBase(screenAt(6, 0, 62)), SCREW_ZOOM);
}
flameBox.addEventListener("click", () => pz.animateTo([0.5, 0.5], 1));

/** 炎の小窓を描く */
function renderFlameBox() {
  const c = canvas.getBoundingClientRect(), b = flameBox.getBoundingClientRect();
  const x = b.left - c.left, y = c.bottom - b.bottom, w = b.width, h = b.height;
  flameCam.aspect = w / h;
  const tan = Math.tan(THREE.MathUtils.degToRad(flameCam.fov / 2)), v = FLAME_VIEW;
  const dist = Math.max(v.half[1] / tan, v.half[0] / (tan * flameCam.aspect));
  flameCam.position.copy(local(v.target[0], v.target[1] - dist, v.target[2] + dist * 0.08));
  flameCam.lookAt(local(...v.target));
  flameCam.updateProjectionMatrix();
  renderer.setScissorTest(true);
  renderer.setScissor(x, y, w, h);
  renderer.setViewport(x, y, w, h);
  renderer.render(scene, flameCam);
  renderer.setScissorTest(false);
  renderer.setViewport(0, 0, c.width, c.height);
}

// ------------------------------------------------------------
// 課題と状態
// ------------------------------------------------------------
let ti = 0, key, S, session;
const MATCH_HOME = [110, -40, 120]; // マッチをすったときの位置
let valveAngle = 0, cockAngle = 0;
let smellShown = false;
let matchHideAt = 0;

function setupTask() {
  key = taskKeys[ti];
  S = G.newState(key);
  session = new Session({ studentId: sid, testId: `burner-${key}`, mode: MODE });
  // input：タッチ（指で押さえる）か、マウス（押さえるボタン）か
  session.log("start", "task", { initial: G.snapshot(S), input: TOUCH ? "touch" : "mouse" });
  drags.clear();
  shown = { gas: S.gas, air: S.air };
  valveAngle = S.tap ? Math.PI / 2 : 0;
  cockAngle = S.cock ? Math.PI / 2 : 0;
  smellShown = false;
  matchPivot.visible = false;
  matchPivot.position.set(MATCH_HOME[0], MATCH_HOME[1], MATCH_HOME[2]);
  pz.reset();
  placeCamera();
  renderPanel();
  updateVisual();
}

/** 操作を記録して、状態に反映する */
function act(action, target, detail = {}) {
  const ev = session.log(action, target, detail);
  const out = G.apply(S, ev);
  for (const d of out) {
    session.log(d.action, d.target || "burner", { ...d, derived: true });
    if (d.action === "ignite") matchHideAt = performance.now() + 700;
    if (d.action === "boom") { boomFx.userData.until = performance.now() + 700; toast("ボッ！ と大きな炎が出た！"); }
  }
  updateVisual();
  return out;
}

const now = () => (performance.now() - session.startedAt) / 1000;

function updateVisual() {
  // ねじの回転は描画ループで少しずつ追いかける（回っている様子が見えるように）
  paintScrews();
  holdMark.hidden = !S.held;
  if (S.match === "lit") { matchPivot.visible = true; matchHideAt = 0; }
  const btn = document.getElementById("holdBtn");
  if (btn) {
    btn.classList.toggle("on", S.held);
    btn.textContent = S.held ? "ガス調節ねじを はなす" : "ガス調節ねじを押さえる";
  }
}

// ------------------------------------------------------------
// 指（マウス）の操作
//
// タブレットでは何本もの指を同時に使える。ガス調節ねじに指を置いている間は
// 「押さえている」ことになり、そのまま別の指で空気調節ねじを回せる。
// マウスでは2か所を同時に触れないので、代わりに「押さえる」ボタンを出す。
// ------------------------------------------------------------
const TOUCH = navigator.maxTouchPoints > 0;
const drags = new Map(); // pointerId → そのポインタの操作
const isFinger = (e) => e.pointerType === "touch" || e.pointerType === "pen";

/** ねじの光り方：押さえているガス調節ねじは黄色、指で回しているねじは水色 */
function paintScrews() {
  const moving = new Set([...drags.values()].map((d) => d.kind));
  for (const k of ["gas", "air"]) {
    const hex = k === "gas" && S.held ? 0x5a4200 : moving.has(k) ? 0x1d4f6e : 0x000000;
    for (const m of screwMats[k]) m.emissive?.setHex(hex);
  }
}

/** 指がガス調節ねじに触れているかどうかで、押さえている状態を変える */
function updateFingerHold() {
  const on = [...drags.values()].some((d) => d.kind === "gas" && d.finger);
  if (on !== S.held) act("hold", "gas_screw", { on, by: "finger" });
}

const ray = new THREE.Raycaster();

function pick(e) {
  const r = canvas.getBoundingClientRect();
  const ndc = new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  ray.setFromCamera(ndc, camera);
  return ray;
}

canvas.addEventListener("pointerdown", (e) => {
  if (!root || !S || drags.has(e.pointerId)) return;
  const busy = new Set([...drags.values()].map((d) => d.kind));
  const hits = pick(e).intersectObjects(proxies, false)
    .filter((h) => h.object.userData.kind !== "match" || matchPivot.visible)
    .filter((h) => !busy.has(h.object.userData.kind)); // ほかの指で操作中の部品は選ばない
  if (!hits.length) { pz.down(e, null); return; }
  // マッチ・元栓・コックを優先し、2つのねじは手前（先に当たった方）を選ぶ
  const order = { match: 0, valve: 1, cock: 1, air: 2, gas: 2 };
  hits.sort((a, b) => order[a.object.userData.kind] - order[b.object.userData.kind] || a.distance - b.distance);
  const kind = hits[0].object.userData.kind;
  if (pz.down(e, kind)) return; // 2本の指でのピンチになった
  try { canvas.setPointerCapture(e.pointerId); } catch { /* 取り込めなくても操作は続ける */ }
  let d;
  if (kind === "match") {
    const head = matchPivot.getWorldPosition(new THREE.Vector3());
    const normal = camera.getWorldDirection(new THREE.Vector3());
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(normal, head);
    const hit = ray.ray.intersectPlane(plane, new THREE.Vector3());
    d = { kind, plane, offset: head.clone().sub(hit || head) };
  } else if (kind === "valve" || kind === "cock") {
    d = { kind, x: e.clientX, y: e.clientY };
  } else {
    d = { kind, x: e.clientX, acc: 0, blocked: false, finger: isFinger(e), x0: e.clientX, y0: e.clientY, t0: performance.now(), alone: drags.size === 0 };
  }
  drags.set(e.pointerId, d);
  if (kind === "gas" && d.finger) updateFingerHold();
  paintScrews();
});

canvas.addEventListener("pointermove", (e) => {
  const d = drags.get(e.pointerId);
  if (!d || !S) return;
  if (d.kind === "match") {
    const hit = pick(e).ray.intersectPlane(d.plane, new THREE.Vector3());
    if (!hit) return;
    const p = root.worldToLocal(hit.add(d.offset));
    p.x = THREE.MathUtils.clamp(p.x, -120, 260);
    p.z = THREE.MathUtils.clamp(p.z, 30, 330);
    matchPivot.position.copy(p);
    const near = Math.hypot(p.x, p.y) < 22 && p.z > TOP - 10 && p.z < TOP + 28;
    if (S.match === "lit" && near !== S.near) {
      act("match_move", "match", { near, x: Math.round(p.x), y: Math.round(p.y), z: Math.round(p.z) });
    }
  } else if (d.kind === "gas" || d.kind === "air") {
    d.acc += (e.clientX - d.x) / PX_PER_TURN;
    d.x = e.clientX;
    while (Math.abs(d.acc) >= G.STEP) {
      const dir = Math.sign(d.acc);
      const from = S[d.kind];
      const to = Math.round((from + dir * G.STEP) * 100) / 100;
      if (to < 0 || to > G.MAX_TURNS + 1e-9) {
        // これ以上は回らない（閉まりきっている／開ききっている）
        if (!d.blocked) {
          session.log("rotate_blocked", d.kind, { dir: dir > 0 ? "open" : "close", derived: true });
          d.blocked = true;
        }
        d.acc = 0;
        break;
      }
      act("rotate", d.kind, { from, to });
      d.acc -= dir * G.STEP;
    }
  }
});

function endDrag(e) {
  const d = drags.get(e.pointerId);
  if (!d) return;
  drags.delete(e.pointerId);
  if (!S) return;
  if ((d.kind === "valve" || d.kind === "cock") && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 12) {
    if (d.kind === "valve") act("valve", "main_valve", { open: !S.tap });
    if (d.kind === "cock") act("cock", "cock", { open: !S.cock });
  }
  if (d.kind === "gas" && d.finger) updateFingerHold();
  paintScrews();
  // ねじを軽くタップすると、ねじを大きく見る
  if ((d.kind === "gas" || d.kind === "air") && e.type === "pointerup" && d.alone && !drags.size && pz.s < 2.5 &&
      performance.now() - d.t0 < 350 && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 8) zoomToScrews();
}
canvas.addEventListener("pointerup", endDrag);
canvas.addEventListener("pointercancel", endDrag);

function setHold(on) {
  act("hold", "gas_screw", { on, by: "button" });
}

// ------------------------------------------------------------
// 描画ループ
// ------------------------------------------------------------
function frame(ms) {
  requestAnimationFrame(frame);
  if (!root || !S) return;
  const t = ms / 1000;

  // 元栓のつまみ・コックのレバー（開くと、ガスの通り道と同じ向きになる）
  valveAngle += ((S.tap ? Math.PI / 2 : 0) - valveAngle) * 0.25;
  valvePivot.rotation.z = valveAngle;
  cockAngle += ((S.cock ? Math.PI / 2 : 0) - cockAngle) * 0.25;
  cockPivot.rotation.z = cockAngle;

  // ねじ（目標の角度まで少しずつ回す）
  // 空気調節ねじはガス調節ねじにはまっているので、ガス調節ねじを回すといっしょに回る。
  // 空気調節ねじだけを回すと、空気調節ねじが上がり、2つのねじの間にすき間が開く。
  for (const k of ["gas", "air"]) {
    shown[k] += (S[k] - shown[k]) * 0.3;
    if (Math.abs(S[k] - shown[k]) < 0.001) shown[k] = S[k];
  }
  P.gas_screw.rotation.z = shown.gas * Math.PI * 2;
  P.air_screw.rotation.z = (shown.gas + shown.air) * Math.PI * 2;
  P.air_screw.position.z = AIR_REST + shown.air * GAP_PER_TURN;

  // バーナーの炎
  flame.visible = S.lit;
  if (S.lit) {
    const kind = G.flameKind(S);
    const h = G.flameHeight(S) * 10; // mm
    const o = flame.userData.outer, i = flame.userData.inner;
    const wob = 1 + 0.05 * Math.sin(t * 13) + 0.03 * Math.sin(t * 31);
    if (kind === "yellow") {
      o.material.uniforms.color.value.setHex(0xffa424);
      o.material.uniforms.opacity.value = 0.9;
      o.scale.set(9 * wob, 9 * wob, h * 1.1 * (1 + 0.08 * Math.sin(t * 9)));
      i.visible = false;
    } else if (kind === "mixed") {
      o.material.uniforms.color.value.setHex(0xffc070);
      o.material.uniforms.opacity.value = 0.65;
      o.scale.set(8 * wob, 8 * wob, h * wob);
      i.visible = true;
      i.material.uniforms.opacity.value = 0.45;
      i.scale.set(4.5, 4.5, h * 0.4);
    } else {
      o.material.uniforms.color.value.setHex(0x8a90ff);
      o.material.uniforms.opacity.value = 0.5;
      o.scale.set(7, 7, h * (1 + 0.02 * Math.sin(t * 17)));
      i.visible = true;
      i.material.uniforms.opacity.value = 0.85;
      i.scale.set(4.2, 4.2, h * 0.38);
    }
  }

  // マッチ（バーナーに火がついたら少しして片付ける）
  if (matchHideAt && performance.now() > matchHideAt) { matchPivot.visible = false; matchHideAt = 0; }
  matchFlame.visible = matchPivot.visible && (S.match === "lit" || matchHideAt > 0);
  if (matchFlame.visible) {
    matchFlame.position.copy(matchPivot.position).add(new THREE.Vector3(0, 0, 1));
    const w = 1 + 0.08 * Math.sin(t * 21);
    matchFlame.scale.set(2.6 * w, 2.6 * w, 11 * w);
  }

  // 大きな炎（火のついていないガスに火をつけたとき）
  const until = boomFx.userData.until || 0;
  const left = (until - performance.now()) / 700;
  boomFx.material.opacity = left > 0 ? 0.7 * left : 0;
  const sz = 20 + 70 * (1 - Math.max(0, left));
  boomFx.scale.set(sz, sz, sz * 1.4);

  // 火のついていないガスが出ている
  if (!S.lit && G.flow(S) > 0 && S.unburntStart != null && now() - S.unburntStart >= 2) {
    if (!smellShown) {
      smellShown = true;
      session.log("gas_smell", "burner", { derived: true });
      toast("ガスのにおいがします");
    }
  } else smellShown = false;

  renderer.render(scene, camera);
  if (!flameBox.hidden) renderFlameBox();
}

new ResizeObserver(() => placeCamera()).observe(stage);

// ------------------------------------------------------------
// パネル
// ------------------------------------------------------------
function renderPanel() {
  const task = G.TASKS[key];
  document.getElementById("taskNo").textContent = `課題 ${ti + 1} / ${taskKeys.length}　${task.title}`;
  panel.innerHTML = `
    <h2>${task.title}</h2>
    <p class="instruction">${TEXT[key].instruction}</p>
    <div class="howto"><ul>
      <li>拡大：2本の指を<b>広げる</b>と大きく、<b>せばめる</b>と小さくなります${TOUCH ? "" : "（マウスはホイール）"}。ねじを<b>タップ</b>すると、ねじが大きく映り、右上に炎も見えます。</li>
      <li>ねじ：ねじの上を<b>左右になぞる</b>と回ります。${TOUCH
        ? "ねじに指を<b>置いたまま</b>にすると、そのねじを押さえたことになります（別の指で、ほかの部分を操作できます）。"
        : ""}</li>
      <li>元栓（右の机の上）：つまみを<b>タップ</b>すると、開け閉めできます。</li>
      <li>コック（バーナーの横の黒いレバー）：<b>タップ</b>すると、開け閉めできます。</li>
      <li>マッチ：「マッチをする」を押してから、火のついたマッチを<b>なぞって</b>動かします。</li>
    </ul></div>
    <div class="btns">
      <button type="button" id="matchBtn">マッチをする</button>
      ${TOUCH ? "" : `<button type="button" id="holdBtn">ガス調節ねじを押さえる</button>`}
      ${answerButton()}
      <button type="button" id="doneBtn" class="primary">できた</button>
    </div>`;
  document.getElementById("matchBtn").addEventListener("click", () => {
    matchPivot.position.set(MATCH_HOME[0], MATCH_HOME[1], MATCH_HOME[2]);
    if (pz.s > 1) pz.animateTo([0.5, 0.5], 1); // マッチは全体を見て動かす
    act("match_strike", "match");
  });
  // マウスで操作するとき（タッチパネルのないパソコン）だけ、押さえるボタンを使う
  document.getElementById("holdBtn")?.addEventListener("click", () => setHold(!S.held));
  document.getElementById("doneBtn").addEventListener("click", submit);
  bindAnswer(modal, "burner", key, () => ({}));
  updateVisual();
}

async function submit() {
  if (!PRACTICE) {
    const i = await modal("<p>これで提出しますか？<br>提出すると、この課題には戻れません。</p>",
      [{ label: "もどる" }, { label: "提出する", cls: "primary" }]);
    if (i !== 1) return;
  }
  drags.clear();
  pz.reset();
  session.log("submit", "task", { state: G.snapshot(S) });
  const criteria = G.grade(key, session.events);
  const score = criteria.filter((c) => c.passed).length;
  session.finish({ score, maxScore: criteria.length, criteria });
  if (PRACTICE && await practiceResult(modal, "burner", key, criteria, {}, ti === taskKeys.length - 1)) { setupTask(); return; }
  ti++;
  if (ti < taskKeys.length) setupTask(); else showEnd();
}

function showEnd() {
  document.getElementById("taskNo").textContent = "おわり";
  S = null;
  flameBox.hidden = true;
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
  if (params.get("debug") === "1") window.__burner = { THREE, scene, camera, root, P, get S() { return S; }, act, placeCamera, pz, get session() { return session; }, get drags() { return drags; } };
  requestAnimationFrame(frame);
}).catch((err) => {
  console.error(err);
  document.getElementById("loading").textContent =
    "3Dモデルを読み込めませんでした。インターネットにつながっているか確かめて、ページを開き直してください。";
});
