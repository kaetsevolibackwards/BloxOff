const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
document.body.appendChild(renderer.domElement);
renderer.domElement.style.touchAction = "none";
renderer.domElement.style.cursor = "grab";

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x87CEEB);
scene.fog = new THREE.Fog(0x87CEEB, 30, 90);

const camera = new THREE.PerspectiveCamera(60, window.innerWidth / window.innerHeight, 0.1, 300);
camera.position.set(0, 3, 8);
camera.rotation.order = "YXZ";

scene.add(new THREE.HemisphereLight(0xffffff, 0x88aacc, 1));
const dirLight = new THREE.DirectionalLight(0xffffff, 1);
dirLight.position.set(5, 10, 5);
scene.add(dirLight);

// ---------- World containers ----------
const worldGroup = new THREE.Group();
scene.add(worldGroup);

// ---------- Supplied Roblox Noob avatar ----------
// The rendered model and the collision body are intentionally separate.
// Physics always uses this stable 1.2 x 3.0 capsule-sized body, while the
// noob model only controls how the character looks.
const PLAYER_HALF_HEIGHT = 1.5;
const PLAYER_HALF_WIDTH = 0.6;
const PLAYER_HALF_DEPTH = 0.45;
const AVATAR_FOOT_CLEARANCE = 0.08;
const JUMP_SPEED = 11.5;
let avatarTemplate = null;
const avatarInstances = new Set();

function makeNameLabel(text) {
  if (!text) return null;
  const c = document.createElement('canvas');
  c.width = 256; c.height = 64;
  const ctx = c.getContext('2d');
  ctx.fillStyle = 'rgba(0,0,0,0.62)'; ctx.fillRect(0, 0, 256, 64);
  ctx.font = 'bold 34px Arial, sans-serif'; ctx.fillStyle = '#fff';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, 128, 32);
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(c), depthTest: false }));
  sprite.scale.set(2.5, 0.63, 1); sprite.position.y = 1.95; sprite.renderOrder = 999;
  return sprite;
}

function applyAvatar(group) {
  const mount = group.userData.avatarMount;
  while (mount.children.length) mount.remove(mount.children[0]);
  if (!avatarTemplate) return;
  const visual = avatarTemplate.clone(true);
  // The template is already normalized to stand on its feet and face forward.
  // Keep this visual-only mount free of gameplay rotations and collisions.
  visual.scale.setScalar(1);
  // Leave a tiny visual gap so the noob's boots do not sink into the floor
  // from texture/bounding-box rounding.
  visual.position.y = -PLAYER_HALF_HEIGHT + AVATAR_FOOT_CLEARANCE;
  mount.add(visual);
}

function makeCharacter({ nameLabel = null } = {}) {
  const group = new THREE.Group();
  group.userData.isCharacter = true;
  const mount = new THREE.Group();
  group.userData.avatarMount = mount;
  group.add(mount);
  const label = makeNameLabel(nameLabel);
  if (label) group.add(label);
  group.userData.setWalk = (phase) => {
    mount.position.y = Math.abs(Math.sin(phase)) * 0.05;
    mount.rotation.z = Math.sin(phase) * 0.025;
  };
  group.userData.setJumping = () => { mount.position.y = 0.06; mount.rotation.z = 0; };
  avatarInstances.add(group);
  applyAvatar(group);
  return group;
}

async function loadNoobAvatar() {
  try {
    const [gltf, bin] = await Promise.all([
      fetch('roblox-noob/model/scene.gltf').then(r => r.json()),
      fetch('roblox-noob/model/scene.bin').then(r => r.arrayBuffer())
    ]);
    const meshDef = gltf.meshes[0].primitives[0];
    const viewFor = (accessorIndex) => gltf.bufferViews[gltf.accessors[accessorIndex].bufferView];
    const attributeFor = (accessorIndex) => {
      const a = gltf.accessors[accessorIndex], v = viewFor(accessorIndex);
      const itemSize = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
      const start = v.byteOffset + (a.byteOffset || 0);
      return new THREE.BufferAttribute(new Float32Array(bin, start, a.count * itemSize), itemSize);
    };
    const idx = gltf.accessors[meshDef.indices], idxView = viewFor(meshDef.indices);
    const index = new THREE.BufferAttribute(new Uint32Array(bin, idxView.byteOffset + (idx.byteOffset || 0), idx.count), 1);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', attributeFor(meshDef.attributes.POSITION));
    geo.setAttribute('normal', attributeFor(meshDef.attributes.NORMAL));
    geo.setAttribute('uv', attributeFor(meshDef.attributes.TEXCOORD_0));
    geo.setIndex(index);
    const textureLoader = new THREE.TextureLoader();
    const texture = await new Promise((resolve) => {
      const tryLoad = (paths) => {
        const next = paths.shift();
        if (!next) {
          resolve(null);
          return;
        }
        textureLoader.load(next, (tex) => resolve(tex), undefined, () => tryLoad(paths));
      };
      tryLoad([
        'roblox-noob/model/textures/N00b1Mtl_baseColor.png',
        'roblox-noob/textures/N00b1Mtl_baseColor.png'
      ]);
    });
    if (texture) {
      texture.flipY = false;
      if ('colorSpace' in texture && THREE.SRGBColorSpace) texture.colorSpace = THREE.SRGBColorSpace;
    }
    const mesh = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ map: texture, roughness: 0.65, metalness: 0, side: THREE.DoubleSide }));
    const root = new THREE.Group();
    // Recreate the source glTF scene's orientation node. The raw mesh is Z-up,
    // while the game world is Y-up.
    root.rotation.x = -Math.PI / 2;
    mesh.position.set(-7.238091945648193, -4.799396991729736, -2.1094779968261719);
    root.add(mesh);
    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    const scale = 3 / Math.max(size.y, 0.001);
    root.scale.setScalar(scale);
    root.updateMatrixWorld(true);
    const scaledBox = new THREE.Box3().setFromObject(root);
    root.position.y -= scaledBox.min.y;
    root.updateMatrixWorld(true);
    avatarTemplate = root;
    avatarInstances.forEach(applyAvatar);
  } catch (err) {
    console.warn('Could not load the supplied noob avatar.', err);
    avatarTemplate = buildFallbackNoobAvatar();
    avatarInstances.forEach(applyAvatar);
  }
}

function buildFallbackNoobAvatar() {
  const root = new THREE.Group();
  const makeMat = (color) => new THREE.MeshStandardMaterial({
    color,
    roughness: 0.9,
    metalness: 0
  });

  const body = new THREE.Mesh(new THREE.BoxGeometry(1.45, 1.55, 0.85), makeMat(0x2ecc71));
  body.position.y = 1.15;
  root.add(body);

  const head = new THREE.Mesh(new THREE.BoxGeometry(1.12, 1.12, 1.12), makeMat(0xf1c40f));
  head.position.y = 2.28;
  root.add(head);

  const leftArm = new THREE.Mesh(new THREE.BoxGeometry(0.28, 1.08, 0.28), makeMat(0xf1c40f));
  leftArm.position.set(-0.88, 1.22, 0);
  leftArm.rotation.z = -0.12;
  root.add(leftArm);

  const rightArm = leftArm.clone();
  rightArm.position.x = 0.88;
  rightArm.rotation.z = 0.12;
  root.add(rightArm);

  const leftLeg = new THREE.Mesh(new THREE.BoxGeometry(0.34, 1.0, 0.34), makeMat(0x1e90ff));
  leftLeg.position.set(-0.36, 0.15, 0);
  root.add(leftLeg);

  const rightLeg = leftLeg.clone();
  rightLeg.position.x = 0.36;
  root.add(rightLeg);

  const face = new THREE.Mesh(new THREE.BoxGeometry(1.13, 0.55, 0.05), makeMat(0x24303f));
  face.position.set(0, 2.22, 0.44);
  root.add(face);

  const eyeMat = makeMat(0xffffff);
  const eyeL = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.12, 0.03), eyeMat);
  eyeL.position.set(-0.22, 2.31, 0.47);
  root.add(eyeL);
  const eyeR = eyeL.clone();
  eyeR.position.x = 0.22;
  root.add(eyeR);

  root.position.y = 0;
  root.scale.setScalar(1.1);
  return root;
}

window.makeCharacter = makeCharacter;

let player = makeCharacter({ nameLabel: 'You' });
player.position.set(0, PLAYER_HALF_HEIGHT, 0);
player.visible = false;
scene.add(player);

// Separate group for multiplayer/bot characters (not cleared by loadGame)
const remotePlayersGroup = new THREE.Group();
scene.add(remotePlayersGroup);
window._remotePlayers = remotePlayersGroup;
loadNoobAvatar();

const platforms = [];      // solid stepping surfaces (used for landing + camera occluders)
const sceneryObjects = [];  // decorations + lava etc. (occluders only, no landing)

function clearWorld() {
  while (worldGroup.children.length) {
    const c = worldGroup.children[0];
    worldGroup.remove(c);
    if (c.geometry) c.geometry.dispose();
    if (c.material) {
      if (Array.isArray(c.material)) c.material.forEach(m => m.dispose());
      else c.material.dispose();
    }
  }
  platforms.length = 0;
  sceneryObjects.length = 0;
}

function addPlatform(x, y, z, color = 0xffa500, size = [2, 0.5, 2]) {
  const p = new THREE.Mesh(
    new THREE.BoxGeometry(size[0], size[1], size[2]),
    new THREE.MeshStandardMaterial({ color })
  );
  p.position.set(x, y, z);
  worldGroup.add(p);
  platforms.push(p);
  return p;
}

function addScenery(x, y, z, color = 0x888888, size = [1, 1, 1]) {
  const m = new THREE.Mesh(
    new THREE.BoxGeometry(size[0], size[1], size[2]),
    new THREE.MeshStandardMaterial({ color })
  );
  m.position.set(x, y, z);
  worldGroup.add(m);
  sceneryObjects.push(m);
  return m;
}

function addGround(x, z, size, color) {
  const g = new THREE.Mesh(
    new THREE.BoxGeometry(size, 0.5, size),
    new THREE.MeshStandardMaterial({ color })
  );
  g.position.set(x, -0.25, z);
  worldGroup.add(g);
  sceneryObjects.push(g);
  return g;
}

// ---------- Game scenes ----------
const GAMES = {
  obby: {
    name: 'Classic Obby',
    build() {
      scene.background = new THREE.Color(0x87CEEB);
      scene.fog = new THREE.Fog(0x87CEEB, 30, 90);
      addGround(0, 0, 100, 0x4caf50);
      addPlatform(0, 1, -3);
      addPlatform(2, 2, -6);
      addPlatform(0, 3, -9);
      addPlatform(3, 4, -12);
      addPlatform(0, 5, -15);
      addPlatform(-3, 6, -18);
      addPlatform(-1, 7, -21);
      addPlatform(0, 8, -24);
      addPlatform(0, 9, -27);
      addPlatform(0, 10, -30, 0x00ff00, [3, 0.5, 3]);
      player.position.set(0, 1.5, 0);
    }
  },
  tower: {
    name: 'Spiral Tower',
    build() {
      scene.background = new THREE.Color(0x1a1a3a);
      scene.fog = new THREE.Fog(0x1a1a3a, 25, 80);
      addGround(0, 0, 80, 0x2a2a4a);
      const N = 12;
      const R = 3.2;
      for (let i = 0; i < N; i++) {
        const angle = i * 0.85;
        const x = Math.cos(angle) * R;
        const z = Math.sin(angle) * R;
        const y = 1.5 + i * 1.2;
        addPlatform(x, y, z, i === N - 1 ? 0xffe066 : 0x9b59b6, [2.2, 0.5, 2.2]);
      }
      addPlatform(0, 1, 0, 0x3498db, [3, 0.5, 3]);
      // center spire for flavor
      addScenery(0, 5, 0, 0x2c3e50, [1.2, 14, 1.2]);
      player.position.set(0, 2.75, 0);
    }
  },
  lava: {
    name: 'Lava Crossing',
    build() {
      scene.background = new THREE.Color(0x331100);
      scene.fog = new THREE.Fog(0x331100, 20, 60);
      // start platform
      addPlatform(-6, 1, 0, 0x2c3e50, [4, 0.5, 4]);
      // stepping stones over lava
      const colors = [0xe67e22, 0xd35400, 0xe74c3c, 0xf39c12];
      for (let i = 0; i < 10; i++) {
        const x = -6 + (i + 1) * 1.5;
        const z = (i % 2 === 0) ? 0 : 0.6;
        const y = 1 + (i % 3) * 0.4;
        addPlatform(x, y, z, colors[i % colors.length], [1.2, 0.5, 1.2]);
      }
      // goal
      addPlatform(10, 1, 0, 0x2ecc71, [4, 0.5, 4]);
      // lava pit floor
      addScenery(0, -0.7, 0, 0xff4500, [22, 0.2, 6]);
      player.position.set(-6, 2.75, 0);
    }
  },
  islands: {
    name: 'Floating Islands',
    build() {
      scene.background = new THREE.Color(0xbfdfff);
      scene.fog = new THREE.Fog(0xbfdfff, 25, 90);
      // main spawn island
      addPlatform(0, 1, 0, 0x8d6e63, [5, 0.8, 5]);
      // grass top
      addScenery(0, 1.45, 0, 0x66bb6a, [5, 0.05, 5]);
      // floating satellite islands
      const data = [
        [6, 3, -4, 0x6d4c41],
        [-5, 4, 3, 0x795548],
        [4, 6, 5, 0x8d6e63],
        [-7, 8, -3, 0x6d4c41],
        [8, 10, -2, 0xa1887f],
        [-3, 12, 7, 0x795548],
        [10, 14, 4, 0xffd54f]
      ];
      data.forEach(([x, y, z, c], i) => {
        addPlatform(x, y, z, c, [3, 0.8, 3]);
        addScenery(x, y + 0.45, z, 0x66bb6a, [3, 0.05, 3]);
      });
      // trees
      const treeSpots = [[6,3,-4],[4,6,5],[10,14,4]];
      treeSpots.forEach(([x,y,z]) => {
        addScenery(x, y + 1, z, 0x5d4037, [0.3, 1.5, 0.3]);
        addScenery(x, y + 1.9, z, 0x2e7d32, [1.1, 1, 1.1]);
      });
      player.position.set(0, 2.9, 0);
    }
  }
};

let currentGame = null;
function loadGame(key) {
  const def = GAMES[key];
  if (!def) return;
  clearWorld();
  def.build();
  currentGame = key;
  if (window.Multiplayer && window.Multiplayer.setGame) window.Multiplayer.setGame(key);
  state.vy = 0;
  state.onGround = true;
  state.walkPhase = 0;
  // reset camera
  camControls.yaw = 0;
  camControls.pitch = 0;
  camControls.velPan.set(0,0,0);
  camCurrentPos.set(0,3,8);
  const label = document.getElementById('currentGameName');
  if (label) label.textContent = def.name;
}

// ---------- State / input ----------
const state = { vy: 0, onGround: true, walkPhase: 0 };
const keys = {};
window.addEventListener("keydown", e => {
  keys[e.code] = true;
  if (e.code === "Space") jump();
});
window.addEventListener("keyup", e => keys[e.code] = false);

const joyStick = document.getElementById("joyStick");
const joyBase = document.getElementById("joyBase");
const jumpBtn = document.getElementById("jumpBtn");
const fsBtn = document.getElementById("fullscreenBtn");

const input = { joystick: { dx: 0, dy: 0, force: 0, active: false } };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const resetStick = () => {
  if (joyStick) joyStick.style.transform = "translate(0,0)";
  input.joystick.dx = 0; input.joystick.dy = 0; input.joystick.force = 0; input.joystick.active = false;
};

if (joyStick && joyBase) {
  joyStick.addEventListener("pointerdown", (e) => { e.stopPropagation(); });

  joyStick.addEventListener("touchstart", e => {
    input.joystick.active = true;
    if (e.cancelable) e.preventDefault();
    e.stopPropagation();
  }, { passive: false });

  joyStick.addEventListener("touchmove", e => {
    if (!input.joystick.active) return;
    const t = e.touches[0];
    const rect = joyBase.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = t.clientX - cx;
    const dy = t.clientY - cy;
    const r = Math.min(rect.width, rect.height) * 0.4;
    const mag = Math.hypot(dx, dy);
    const scale = mag > r ? r / mag : 1;
    const sx = dx * scale, sy = dy * scale;
    joyStick.style.transform = `translate(${sx}px,${sy}px)`;
    input.joystick.dx = clamp(dx / r, -1, 1);
    input.joystick.dy = clamp(dy / r, -1, 1);
    input.joystick.force = Math.min(1, mag / r);
    e.stopPropagation();
  }, { passive: false });

  joyStick.addEventListener("touchend", e => { resetStick(); e.stopPropagation(); });
  joyStick.addEventListener("touchcancel", e => { resetStick(); e.stopPropagation(); });

  let mouseDown = false;
  joyStick.addEventListener("mousedown", e => {
    mouseDown = true;
    input.joystick.active = true;
    e.preventDefault();
    e.stopPropagation();
  });
  window.addEventListener("mousemove", e => {
    if (!mouseDown || !input.joystick.active) return;
    const rect = joyBase.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const dx = e.clientX - cx;
    const dy = e.clientY - cy;
    const r = Math.min(rect.width, rect.height) * 0.4;
    const mag = Math.hypot(dx, dy);
    const scale = mag > r ? r / mag : 1;
    const sx = dx * scale, sy = dy * scale;
    joyStick.style.transform = `translate(${sx}px,${sy}px)`;
    input.joystick.dx = clamp(dx / r, -1, 1);
    input.joystick.dy = clamp(dy / r, -1, 1);
    input.joystick.force = Math.min(1, mag / r);
  });
  window.addEventListener("mouseup", () => { mouseDown = false; resetStick(); });
}

function jump() {
  if (state.onGround) {
    // The levels use one- and two-unit rises, so this clears the platform
    // top before the horizontal collider engages.
    state.vy = JUMP_SPEED;
    state.onGround = false;
  }
}
if (jumpBtn) {
  jumpBtn.addEventListener("click", e => { e.preventDefault(); jump(); });
  jumpBtn.addEventListener("touchstart", e => { if (e.cancelable) e.preventDefault(); jump(); }, { passive: false });
  jumpBtn.addEventListener("pointerdown", e => e.stopPropagation());
}

// ---------- First-person camera state ----------
const camControls = {
  yaw: 0,
  pitch: 0,
  minPitch: -0.9,
  maxPitch: 0.8,
  velPan: new THREE.Vector3(0,0,0)
};

const RB_ROTATE_SENS = 0.0026;
const RB_SMOOTH = 0;

const targetEl = renderer.domElement;
function isEventOverUI(e) {
  try {
    const path = (e.composedPath && e.composedPath()) || (e.path) || null;
    if (path && path.length) {
      for (let el of path) {
        if (!el || !el.tagName) continue;
        if (el.id === 'joyStick' || el.id === 'joyBase' || el.id === 'jumpBtn' || el.id === 'fullscreenBtn') return true;
        if (el.classList && (el.classList.contains('joystick') || el.classList.contains('ui') || el.classList.contains('joy-base') || el.classList.contains('joy-stick'))) return true;
        if (el.id === 'topbar' || el.closest && el.closest('#topbar')) return true;
        if (el.id === 'gameMenu' || (el.classList && el.classList.contains('menu-overlay'))) return true;
      }
    } else {
      const x = (e.touches && e.touches[0] && e.touches[0].clientX) || e.clientX;
      const y = (e.touches && e.touches[0] && e.touches[0].clientY) || e.clientY;
      const el = document.elementFromPoint(x, y);
      if (el && (el.closest('#joyStick') || el.closest('.joystick') || el.closest('#jumpBtn') || el.closest('.ui') || el.closest('#topbar') || el.closest('#gameMenu') || el.closest('.menu-overlay'))) return true;
    }
  } catch (err) {}
  return false;
}

let rbIsDragging = false;
let rbPointerId = null;
let rbLastX = 0, rbLastY = 0;
function stopRbDrag() {
  rbIsDragging = false;
  if (rbPointerId != null) {
    try { targetEl.releasePointerCapture && targetEl.releasePointerCapture(rbPointerId); } catch {}
  }
  rbPointerId = null;
  renderer.domElement.style.cursor = "grab";
}

targetEl.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (isEventOverUI(e)) return;
  rbIsDragging = true;
  rbPointerId = e.pointerId;
  rbLastX = e.clientX;
  rbLastY = e.clientY;
  try { targetEl.setPointerCapture && targetEl.setPointerCapture(e.pointerId); } catch {}
  renderer.domElement.style.cursor = "grabbing";
}, { passive: false });

targetEl.addEventListener('pointermove', (e) => {
  if (!rbIsDragging) return;
  if (e.pointerId !== rbPointerId) return;
  if (isEventOverUI(e)) { rbLastX = e.clientX; rbLastY = e.clientY; return; }
  const dx = e.clientX - rbLastX;
  const dy = e.clientY - rbLastY;
  rbLastX = e.clientX; rbLastY = e.clientY;
  camControls.yaw -= dx * RB_ROTATE_SENS;
  camControls.pitch -= dy * RB_ROTATE_SENS;
  camControls.pitch = Math.max(camControls.minPitch, Math.min(camControls.maxPitch, camControls.pitch));
}, { passive: false });

targetEl.addEventListener('pointerup', (e) => { if (e.pointerId === rbPointerId) stopRbDrag(); }, { passive: false });
targetEl.addEventListener('pointercancel', (e) => { if (e.pointerId === rbPointerId) stopRbDrag(); }, { passive: false });
targetEl.addEventListener('lostpointercapture', (e) => { if (e.pointerId === rbPointerId) stopRbDrag(); }, { passive: false });
document.addEventListener('visibilitychange', () => { if (document.hidden) stopRbDrag(); });

let rbTouchState = { prevDist: null, prevMid: null };
let rbSingleTouch = { id: null, lastX: 0, lastY: 0, active: false };

targetEl.addEventListener('touchstart', (e) => {
  if (isEventOverUI(e)) return;
  if (e.touches.length === 2) {
    const a = e.touches[0], b = e.touches[1];
    rbTouchState.prevDist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    rbTouchState.prevMid = { x: (a.clientX + b.clientX)/2, y: (a.clientY + b.clientY)/2 };
    rbSingleTouch.active = false;
    rbSingleTouch.id = null;
  } else if (e.touches.length === 1) {
    const t = e.touches[0];
    rbSingleTouch.id = t.identifier;
    rbSingleTouch.lastX = t.clientX;
    rbSingleTouch.lastY = t.clientY;
    rbSingleTouch.active = true;
  }
}, { passive: true });

targetEl.addEventListener('touchmove', (e) => {
  if (isEventOverUI(e)) {
    if (e.touches.length === 2) {
      const a = e.touches[0], b = e.touches[1];
      rbTouchState.prevDist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
      rbTouchState.prevMid = { x: (a.clientX + b.clientX)/2, y: (a.clientY + b.clientY)/2 };
    } else if (e.touches.length === 1) {
      const t = e.touches[0];
      rbSingleTouch.lastX = t.clientX; rbSingleTouch.lastY = t.clientY;
    }
    return;
  }

  if (e.touches.length === 2) {
    const a = e.touches[0], b = e.touches[1];
    rbTouchState.prevDist = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
    rbTouchState.prevMid = { x: (a.clientX + b.clientX)/2, y: (a.clientY + b.clientY)/2 };
    e.preventDefault();
    return;
  }

  if (e.touches.length === 1 && rbSingleTouch.active) {
    const t = e.touches[0];
    if (t.identifier !== rbSingleTouch.id) return;
    const dx = t.clientX - rbSingleTouch.lastX;
    const dy = t.clientY - rbSingleTouch.lastY;
    rbSingleTouch.lastX = t.clientX;
    rbSingleTouch.lastY = t.clientY;
    camControls.yaw -= dx * RB_ROTATE_SENS;
    camControls.pitch -= dy * RB_ROTATE_SENS;
    camControls.pitch = Math.max(camControls.minPitch, Math.min(camControls.maxPitch, camControls.pitch));
    e.preventDefault();
  }
}, { passive: false });

targetEl.addEventListener('touchend', (e) => {
  if (e.touches.length < 2) { rbTouchState.prevDist = null; rbTouchState.prevMid = null; }
  if (!rbSingleTouch.active) return;
  let stillHas = false;
  for (let i = 0; i < e.touches.length; i++) {
    if (e.touches[i].identifier === rbSingleTouch.id) { stillHas = true; break; }
  }
  if (!stillHas) {
    rbSingleTouch.active = false;
    rbSingleTouch.id = null;
  }
}, { passive: true });

targetEl.addEventListener('touchcancel', (e) => {
  rbTouchState.prevDist = null; rbTouchState.prevMid = null;
  rbSingleTouch.active = false; rbSingleTouch.id = null;
}, { passive: true });

targetEl.addEventListener("wheel", (e) => {
  if (isEventOverUI(e)) return;
  const delta = e.deltaY || e.wheelDelta;
  camControls.pitch = clamp(camControls.pitch + delta * 0.0007, camControls.minPitch, camControls.maxPitch);
  e.preventDefault();
}, { passive: false });

// ---------- Movement + collision ----------
const WALK_SPEED = 16;
const GRAVITY = -25;
function updateMovement(dt) {
  const speed = 5;
  if (!player) return;

  let dx = 0, dz = 0;
  if (input.joystick.active && input.joystick.force > 0.05) {
  dx = input.joystick.dx;
  dz = -input.joystick.dy;
} else {
  if (keys["ArrowLeft"] || keys["KeyA"]) dx -= 1;
  if (keys["ArrowRight"] || keys["KeyD"]) dx += 1;
  if (keys["ArrowUp"] || keys["KeyW"]) dz += 1;
  if (keys["ArrowDown"] || keys["KeyS"]) dz -= 1;
}

  const len = Math.hypot(dx, dz);
  if (len > 0.001) {
    const nx = dx / len, nz = dz / len;
    // Camera forward at yaw 0 is world -Z. Right must therefore be +X.
    const forward = new THREE.Vector3(-Math.sin(camControls.yaw), 0, -Math.cos(camControls.yaw));
    const right = new THREE.Vector3(-forward.z, 0, forward.x).normalize();
    const moveDir = new THREE.Vector3();
    moveDir.addScaledVector(forward, nz);
    moveDir.addScaledVector(right, nx);
    moveDir.normalize();
    const moveVec = moveDir.multiplyScalar(speed * dt * (input.joystick.force || 1));

    // Platforms are solid on their sides, too. Resolve each horizontal axis
    // separately so a player can slide along an edge instead of getting stuck.
    const collidesAt = (x, z) => platforms.some((platform) => {
      const box = new THREE.Box3().setFromObject(platform);
      const overlapsX = x + PLAYER_HALF_WIDTH > box.min.x && x - PLAYER_HALF_WIDTH < box.max.x;
      const overlapsZ = z + PLAYER_HALF_DEPTH > box.min.z && z - PLAYER_HALF_DEPTH < box.max.z;
      const overlapsY = player.position.y + PLAYER_HALF_HEIGHT > box.min.y + 0.02 &&
        player.position.y - PLAYER_HALF_HEIGHT < box.max.y - 0.02;
      return overlapsX && overlapsZ && overlapsY;
    });
    const nextX = player.position.x + moveVec.x;
    if (!collidesAt(nextX, player.position.z)) player.position.x = nextX;
    const nextZ = player.position.z + moveVec.z;
    if (!collidesAt(player.position.x, nextZ)) player.position.z = nextZ;

    const targetYaw = Math.atan2(moveDir.x, moveDir.z);
    player.rotation.y = lerpAngle(player.rotation.y, targetYaw, 0.16);

    state.walkPhase += dt * 9;
    if (player.userData && player.userData.setWalk) player.userData.setWalk(state.walkPhase);
  }

  if (len <= 0.001 && state.onGround) {
    // Idle pose
    if (player.userData && player.userData.setWalk) player.userData.setWalk(0);
  }

  if (!state.onGround && player.userData && player.userData.setJumping) {
    player.userData.setJumping();
  }

  const previousFootY = player.position.y - PLAYER_HALF_HEIGHT;
  state.vy += GRAVITY * dt;
  player.position.y += state.vy * dt;

  const halfHeight = PLAYER_HALF_HEIGHT;
  const halfW = PLAYER_HALF_WIDTH;
  const halfD = PLAYER_HALF_DEPTH;
  let landed = false;
  const footY = player.position.y - halfHeight;

  for (let i = 0; i < platforms.length; i++) {
    const pBox = new THREE.Box3().setFromObject(platforms[i]);
    const overlapsX = player.position.x + halfW > pBox.min.x && player.position.x - halfW < pBox.max.x;
    const overlapsZ = player.position.z + halfD > pBox.min.z && player.position.z - halfD < pBox.max.z;
    const crossedTop = previousFootY >= pBox.max.y - 0.08 && footY <= pBox.max.y + 0.08;

    // Landing is based on crossing the platform top, so it remains reliable
    // at different frame rates and cannot fall through a thin platform.
    if (state.vy <= 0 && overlapsX && overlapsZ && crossedTop) {
      player.position.y = pBox.max.y + halfHeight;
      state.vy = 0;
      state.onGround = true;
      landed = true;
      break;
    }
  }

if (!landed) {
  if (player.position.y <= halfHeight) {
    player.position.y = halfHeight;
    state.vy = 0;
    state.onGround = true;
  } else {
    state.onGround = false;
  }
}
}

function lerpAngle(a, b, t) {
  let delta = b - a;
  delta = ((delta + Math.PI) % (2 * Math.PI)) - Math.PI;
  return a + delta * t;
}

function isFullscreen() {
  return !!(document.fullscreenElement || document.webkitFullscreenElement || document.msFullscreenElement);
}
async function enterFullscreen(elem = document.body) {
  try {
    if (elem.requestFullscreen) await elem.requestFullscreen();
    else if (elem.webkitRequestFullscreen) await elem.webkitRequestFullscreen();
    else if (elem.msRequestFullscreen) await elem.msRequestFullscreen();
    if (screen.orientation && screen.orientation.lock) {
      try { await screen.orientation.lock("landscape"); } catch {}
    }
    enableGestureBlock();
  } catch (err) {}
}
async function exitFullscreen() {
  try {
    if (document.exitFullscreen) await document.exitFullscreen();
    else if (document.webkitExitFullscreen) await document.webkitExitFullscreen();
    else if (document.msExitFullscreen) await document.msExitFullscreen();
  } catch (err) {}
  try { if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch {}
  disableGestureBlock();
}
if (fsBtn) {
  fsBtn.addEventListener("click", async (e) => {
    e.preventDefault();
    try {
      if (!isFullscreen()) {
        await enterFullscreen(document.documentElement);
      } else {
        await exitFullscreen();
      }
    } catch (err) {
      console.error("Fullscreen toggle error:", err);
    }
    fsBtn.style.display = "none";
  });

  const restoreBtn = () => {
    fsBtn.style.display = "block";
    if (isFullscreen()) {
      fsBtn.textContent = "Вийти з повного екрану";
    } else {
      fsBtn.textContent = "⛶ Повний екран";
    }
  };

  document.addEventListener("fullscreenchange", restoreBtn);
  document.addEventListener("webkitfullscreenchange", restoreBtn);
  document.addEventListener("msfullscreenchange", restoreBtn);
}

  const syncBtnText = () => {
    if (isFullscreen()) {
      fsBtn.textContent = "Вийти з повного екрану";
    } else {
      fsBtn.textContent = "⛶ Повний екран";
    }
  };

function preventDefaultNonPassive(e) { if (e.cancelable) e.preventDefault(); }
function preventDefaultIfGameActive(e) {
  const gameActive = !!document.fullscreenElement || window.isGameActive;
  if (gameActive && e.cancelable) e.preventDefault();
}
function enableGestureBlock() {
  window.addEventListener("wheel", preventDefaultNonPassive, { passive: false });
  window.addEventListener("touchstart", preventDefaultIfGameActive, { passive: false });
  window.addEventListener("touchmove", preventDefaultIfGameActive, { passive: false });
  try { window.addEventListener("gesturestart", preventDefaultNonPassive); } catch {}
}
function disableGestureBlock() {
  window.removeEventListener("wheel", preventDefaultNonPassive, { passive: false });
  window.removeEventListener("touchstart", preventDefaultIfGameActive, { passive: false });
  window.removeEventListener("touchmove", preventDefaultIfGameActive, { passive: false });
  try { window.removeEventListener("gesturestart", preventDefaultNonPassive); } catch {}
}

const raycaster = new THREE.Raycaster();
const cameraCollisionOffset = 0.3;
let camCurrentPos = new THREE.Vector3();

function updateCameraRobloxStyle(dt) {
  // The fix: never let the camera's world-space Y drop below the player's head.
  // We compute the desired spherical position then clamp the camera so it stays
  // at least a small margin above the player — this prevents the view from
  // "going under" things when the player ducks beneath a platform.
  const d = clamp(camControls.distance, camControls.minDistance, camControls.maxDistance);
  const phi = clamp(camControls.polar, camControls.minPolar, camControls.maxPolar);
  const theta = camControls.azimuth;
  const sinPhi = Math.sin(phi), cosPhi = Math.cos(phi);
  const x = d * sinPhi * Math.sin(theta);
  const z = d * sinPhi * Math.cos(theta);
  let yOffset = d * cosPhi;

  // Minimum vertical clearance above player (head height + a bit)
  const headHeight = 1.2;
  const minClearance = headHeight - 0.2; // camera must sit at least this high above player
  if (yOffset < minClearance) yOffset = minClearance;

  const desiredPos = new THREE.Vector3(x, yOffset, z).add(player.position);
  const headOffset = new THREE.Vector3(0, headHeight, 0);
  const origin = player.position.clone().add(headOffset);
  const dir = desiredPos.clone().sub(origin);
  let dist = dir.length();
  if (dist > 0.0001) dir.normalize();
  raycaster.set(origin, dir);
  raycaster.far = dist;

  // Include platforms + scenery as occluders, but exclude the player and the ground plane
  const occluders = [];
  for (let i = 0; i < platforms.length; i++) occluders.push(platforms[i]);
  for (let i = 0; i < sceneryObjects.length; i++) occluders.push(sceneryObjects[i]);

  const intersects = raycaster.intersectObjects(occluders, true);
  let finalPos = desiredPos.clone();
  if (intersects.length > 0) {
    let hit = null;
    for (let i = 0; i < intersects.length; i++) {
      const it = intersects[i];
      if (!it.object) continue;
      hit = it;
      break;
    }
    if (hit) {
      const back = origin.clone().sub(hit.point).normalize();
      finalPos.copy(hit.point).add(back.multiplyScalar(cameraCollisionOffset));
      // After pulling in, make sure we're still above the player's head
      if (finalPos.y < player.position.y + minClearance) {
        finalPos.y = player.position.y + minClearance;
      }
    }
  }

  // Re-apply the under-stuff fix: if anything would put the camera below the
  // minimum clearance, lift it back up. This catches occlusion-edges that
  // would otherwise let the camera peek under a platform.
  if (finalPos.y < player.position.y + minClearance) {
    finalPos.y = player.position.y + minClearance;
  }

  if (RB_SMOOTH <= 0) {
    camCurrentPos.copy(finalPos);
  } else {
    let alpha = 1 - Math.exp(-RB_SMOOTH * 60 * dt);
    alpha = Math.min(1, Math.max(0, alpha));
    camCurrentPos.lerp(finalPos, alpha);
  }

  camera.position.copy(camCurrentPos);
  const lookTarget = player.position.clone().add(camControls.velPan);
  camera.lookAt(lookTarget);
  camControls.velPan.multiplyScalar(Math.max(0, 1 - (5 * dt)));
  if (camControls.velPan.length() < 0.0001) camControls.velPan.set(0,0,0);
}

function updateFirstPersonCamera(dt) {
  const eyeHeight = 1.45;
  camCurrentPos.copy(player.position).add(new THREE.Vector3(0, eyeHeight, 0)).add(camControls.velPan);
  camera.position.copy(camCurrentPos);
  camera.rotation.order = "YXZ";
  camera.rotation.x = camControls.pitch;
  camera.rotation.y = camControls.yaw;
  camera.rotation.z = 0;
  camControls.velPan.multiplyScalar(Math.max(0, 1 - (5 * dt)));
  if (camControls.velPan.length() < 0.0001) camControls.velPan.set(0,0,0);
}

// ---------- Rotate / orientation (top-level) ----------
const rotateOverlay = document.getElementById('rotateOverlay');

const isMobileDevice = (() => {
  try {
    const ua = navigator.userAgent || navigator.vendor || window.opera || '';
    const uaMobile = /Mobi|Android|iPhone|iPad|iPod|Mobile|IEMobile|BlackBerry/i.test(ua);
    const hasTouch = ('ontouchstart' in window) || (navigator.maxTouchPoints && navigator.maxTouchPoints > 0);
    const narrow = window.innerWidth <= 900;
    return uaMobile && hasTouch && narrow;
  } catch (e) {
    return false;
  }
})();

let pausedByRotate = false;

function needsRotatePrompt() {
  return window.innerWidth < window.innerHeight;
}

function showRotatePrompt() {
  if (!rotateOverlay) return;
  rotateOverlay.style.display = 'flex';
  rotateOverlay.setAttribute('aria-hidden', 'false');
  pausedByRotate = true;
  try { resetStick && resetStick(); } catch {}
  try { stopRbDrag && stopRbDrag(); } catch {}
  try {
    rbTouchState.prevDist = null;
    rbTouchState.prevMid = null;
    rbSingleTouch.active = false;
    rbSingleTouch.id = null;
  } catch (e) {}
}

function hideRotatePrompt() {
  if (!rotateOverlay) return;
  rotateOverlay.style.display = 'none';
  rotateOverlay.setAttribute('aria-hidden', 'true');
  pausedByRotate = false;
  try {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  } catch (e) {}
}

function checkOrientationAndPrompt() {
  if (!isMobileDevice) { hideRotatePrompt(); return; }
  if (needsRotatePrompt()) showRotatePrompt();
  else hideRotatePrompt();
}

if (isMobileDevice) {
  window.addEventListener('orientationchange', () => { setTimeout(checkOrientationAndPrompt, 200); });
  window.addEventListener('resize', () => { setTimeout(checkOrientationAndPrompt, 120); });
  checkOrientationAndPrompt();
} else {
  if (rotateOverlay) { rotateOverlay.style.display = 'none'; rotateOverlay.setAttribute('aria-hidden', 'true'); }
}

// ---------- Menu wiring ----------
const menuEl = document.getElementById('gameMenu');
const menuBtn = document.getElementById('menuBtn');
const closeMenuBtn = document.getElementById('closeMenu');

function openMenu() {
  if (!menuEl) return;
  menuEl.style.display = 'flex';
  menuEl.setAttribute('aria-hidden', 'false');
}
function closeMenu() {
  if (!menuEl) return;
  menuEl.style.display = 'none';
  menuEl.setAttribute('aria-hidden', 'true');
}

if (menuBtn) {
  menuBtn.addEventListener('click', (e) => {
    e.preventDefault();
    if (menuEl && menuEl.style.display === 'flex') closeMenu();
    else openMenu();
  });
}
if (closeMenuBtn) {
  closeMenuBtn.addEventListener('click', (e) => { e.preventDefault(); closeMenu(); });
}
// Click on backdrop closes the menu
if (menuEl) {
  menuEl.addEventListener('click', (e) => {
    if (e.target && e.target.classList && e.target.classList.contains('menu-backdrop')) {
      closeMenu();
    }
  });
}
// ESC closes the menu
window.addEventListener('keydown', (e) => {
  if (e.code === 'Escape') closeMenu();
});

document.querySelectorAll('.game-card').forEach(card => {
  const key = card.getAttribute('data-game');
  const btn = card.querySelector('.play-btn');
  const handler = (e) => {
    e.preventDefault();
    e.stopPropagation();
    loadGame(key);
    closeMenu();
  };
  card.addEventListener('click', handler);
  if (btn) btn.addEventListener('click', handler);
});

// ---------- Boot ----------
loadGame('obby');

const clock = new THREE.Clock();
function animate() {
  requestAnimationFrame(animate);
  const dt = Math.min(0.033, clock.getDelta());
  if (!pausedByRotate) {
    updateMovement(dt);
    updateFirstPersonCamera(dt);
  }
  if (window.Multiplayer && window.Multiplayer.tickBots) {
    window.Multiplayer.tickBots(dt);
  }
  if (window.Multiplayer && window.Multiplayer.sendState) {
    window.Multiplayer.sendState(player.position, player.rotation.y, state.vy, currentGame);
  }
  renderer.render(scene, camera);
}
animate();

function resetUIOnOrientationChange() {
  try { resetStick(); } catch (e) {}

  try { stopRbDrag(); } catch (e) {}

  try {
    rbTouchState.prevDist = null;
    rbTouchState.prevMid = null;
    rbSingleTouch.active = false;
    rbSingleTouch.id = null;
  } catch (e) {}

  try { mouseDown = false; } catch (e) {}

  try {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  } catch (e) {}
}

window.addEventListener('orientationchange', () => {
  setTimeout(resetUIOnOrientationChange, 50);
});
window.addEventListener('resize', () => {
  try {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  } catch (e) {}
  setTimeout(resetUIOnOrientationChange, 30);
});
