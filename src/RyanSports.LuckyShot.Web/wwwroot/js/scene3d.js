import * as THREE from '../vendor/three/three.module.js';
import { eye, target, fov } from './camera.js';
import { two } from './api.js';

const rad = Math.PI / 180;
const GOLD = new THREE.Color('#ffd36a'), RIM = new THREE.Color('#ff5a1f'), PALE = new THREE.Color('#dfe8ff'), DIM = new THREE.Color('#dde1ea'), WHITE = new THREE.Color('#ffffff');

const canvasTexture = (w, h, draw, repeat) => {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [w, h];
  draw(canvas.getContext('2d'), w, h);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  if (repeat) { texture.wrapS = texture.wrapT = THREE.RepeatWrapping; texture.repeat.set(...repeat); }
  return texture;
};

// ───────── 貼圖（全部以 Canvas 繪製，沒有外部素材） ─────────

const boardTexture = no => canvasTexture(512, 328, (g, w, h) => {
  const glass = g.createLinearGradient(0, 0, w, h);
  glass.addColorStop(0, '#222e4b'); glass.addColorStop(.5, '#0a101e'); glass.addColorStop(1, '#151f38');
  g.fillStyle = glass; g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(255,255,255,.07)'; // 玻璃上的斜向反光
  g.beginPath(); g.moveTo(w * .06, 0); g.lineTo(w * .3, 0); g.lineTo(w * .1, h); g.lineTo(-w * .14, h); g.fill();
  g.strokeStyle = 'rgba(255,211,106,.5)'; g.lineWidth = 4; g.strokeRect(13, 13, w - 26, h - 26);
  g.font = '700 262px Bahnschrift, "Arial Narrow", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.shadowColor = 'rgba(0,0,0,.75)'; g.shadowBlur = 16; g.shadowOffsetY = 8;
  g.fillStyle = '#ffffff'; g.fillText(two(no), w / 2, h / 2 + 18);
});

/** 經緯展開的籃球皮：赤道、一圈經線，加上兩側的弧形縫線。 */
const ballTexture = () => canvasTexture(1024, 512, (g, w, h) => {
  g.fillStyle = '#d8641b'; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 30000; i++) { g.fillStyle = i % 2 ? 'rgba(70,22,0,.24)' : 'rgba(255,180,110,.17)'; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); }
  g.strokeStyle = '#1b0903'; g.lineWidth = 10; g.lineCap = 'round';
  const line = f => { g.beginPath(); for (let i = 0; i <= 200; i++) { const [u, v] = f(i / 200); if (i) g.lineTo(u * w, v * h); else g.moveTo(u * w, v * h); } g.stroke(); };
  line(t => [t, .5]); line(t => [.25, t]); line(t => [.75, t]);
  const open = Math.cos(52 * rad);
  for (const center of [0, .5, 1]) for (const side of [1, -1]) line(t => { const lon = (t * 2 - 1) * 51.99 * rad; return [center + lon / (2 * Math.PI), .5 - side * Math.acos(Math.min(1, open / Math.cos(lon))) / Math.PI]; });
});

/** 可無縫拼接的楓木地板，一張是 4 公尺見方。 */
const woodTexture = repeat => canvasTexture(1024, 1024, (g, w, h) => {
  const plank = 32;
  for (let x = 0; x < w; x += plank) {
    const cuts = Array.from({ length: 3 }, () => Math.random() * h).sort((a, b) => a - b);
    cuts.forEach((from, i) => {
      const length = (i < 2 ? cuts[i + 1] : cuts[0] + h) - from;
      const tone = `hsl(${26 + Math.random() * 7} ${50 + Math.random() * 12}% ${45 + Math.random() * 10}%)`;
      for (const shift of [0, -h]) {
        g.fillStyle = tone; g.fillRect(x, from + shift, plank, length);
        g.fillStyle = 'rgba(46,20,4,.4)'; g.fillRect(x, from + shift, plank, 2);
      }
    });
    g.fillStyle = 'rgba(96,48,12,.1)';
    for (let k = 0; k < 6; k++) g.fillRect(x + 3 + Math.random() * (plank - 6), 0, 1, h);
    g.fillStyle = 'rgba(46,20,4,.32)'; g.fillRect(x, 0, 1.5, h);
  }
}, repeat);

/** 球場後方的看台、環形看板與燈架。中央刻意壓暗，籃板上的數字才清楚。 */
const arenaTexture = () => canvasTexture(2048, 1024, (g, w, h) => {
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#02040a'); sky.addColorStop(.3, '#080f20'); sky.addColorStop(.62, '#101b36'); sky.addColorStop(1, '#090e1c');
  g.fillStyle = sky; g.fillRect(0, 0, w, h);
  g.strokeStyle = 'rgba(130,150,200,.13)'; g.lineWidth = 3; g.beginPath();
  for (let x = -128; x < w + 128; x += 128) { g.moveTo(x, h * .04); g.lineTo(x + 64, h * .15); g.lineTo(x + 128, h * .04); }
  g.moveTo(0, h * .04); g.lineTo(w, h * .04); g.moveTo(0, h * .15); g.lineTo(w, h * .15); g.stroke();
  const crowd = (top, bottom, rows, alpha) => {
    for (let r = 0; r < rows; r++) {
      const y = top + (bottom - top) * r / rows, size = 4.6 + r * .16;
      g.fillStyle = 'rgba(2,4,10,.5)'; g.fillRect(0, y + size * .9, w, 2);
      for (let x = (r % 2) * 6; x < w; x += 11.5) {
        const t = Math.random();
        g.fillStyle = t < .07 ? `rgba(226,196,168,${alpha})` : t < .3 ? `rgba(74,96,160,${alpha})` : t < .46 ? `rgba(156,42,58,${alpha})` : t < .56 ? `rgba(190,150,70,${alpha * .8})` : `rgba(22,30,56,${alpha})`;
        g.beginPath(); g.arc(x + Math.random() * 4, y + Math.random() * 3, size * .5, 0, 7); g.fill();
      }
    }
  };
  crowd(h * .24, h * .47, 15, .42); crowd(h * .57, h * .99, 24, .7);
  g.fillStyle = '#05070f'; g.fillRect(0, h * .485, w, h * .07);
  g.shadowColor = '#ff2d4a'; g.shadowBlur = 26; g.fillStyle = '#ff3350';
  for (let x = 0; x < w; x += 256) g.fillRect(x + 10, h * .505, 236, h * .013);
  g.shadowColor = '#3f7dff'; g.shadowBlur = 14; g.fillStyle = 'rgba(110,160,255,.9)'; g.fillRect(0, h * .535, w, h * .004);
  g.shadowBlur = 0;
  for (const [u, strength] of [[.1, .6], [.27, 1], [.41, .45], [.59, .45], [.73, 1], [.9, .6]]) {
    const cx = u * w, cy = h * .095, glow = g.createRadialGradient(cx, cy, 0, cx, cy, 230);
    glow.addColorStop(0, `rgba(255,246,224,${.55 * strength})`); glow.addColorStop(.3, `rgba(190,210,255,${.2 * strength})`); glow.addColorStop(1, 'rgba(120,150,255,0)');
    g.fillStyle = glow; g.fillRect(cx - 230, cy - 230, 460, 460);
    for (let row = 0; row < 3; row++) for (let i = 0; i < 6; i++) {
      const x = cx + (i - 2.5) * 21, y = cy + (row - 1) * 19, lamp = g.createRadialGradient(x, y, 0, x, y, 11);
      lamp.addColorStop(0, `rgba(255,255,255,${strength})`); lamp.addColorStop(.45, `rgba(255,240,205,${.75 * strength})`); lamp.addColorStop(1, 'rgba(255,220,160,0)');
      g.fillStyle = lamp; g.fillRect(x - 11, y - 11, 22, 22);
    }
  }
  const shade = g.createRadialGradient(w / 2, h * .62, 0, w / 2, h * .62, w * .3);
  shade.addColorStop(0, 'rgba(2,4,10,.6)'); shade.addColorStop(1, 'rgba(2,4,10,0)');
  g.fillStyle = shade; g.fillRect(0, 0, w, h);
});

const netTexture = () => canvasTexture(128, 128, (g, w, h) => {
  g.strokeStyle = '#ffffff'; g.lineWidth = 9; g.lineCap = 'square';
  g.beginPath(); g.moveTo(0, 0); g.lineTo(w, h); g.moveTo(w, 0); g.lineTo(0, h); g.stroke();
}, [11, 3]);

const glowTexture = () => canvasTexture(128, 128, (g, w) => {
  const glow = g.createRadialGradient(w / 2, w / 2, 0, w / 2, w / 2, w / 2);
  glow.addColorStop(0, 'rgba(255,255,255,1)'); glow.addColorStop(.25, 'rgba(255,255,255,.55)'); glow.addColorStop(.6, 'rgba(255,255,255,.12)'); glow.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = glow; g.fillRect(0, 0, w, w);
});

const beamTexture = () => canvasTexture(32, 256, (g, w, h) => {
  const fade = g.createLinearGradient(0, 0, 0, h);
  fade.addColorStop(0, 'rgba(255,255,255,1)'); fade.addColorStop(.5, 'rgba(255,255,255,.28)'); fade.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = fade; g.fillRect(0, 0, w, h);
});

const additive = (map, color, opacity) => new THREE.MeshBasicMaterial({ map, color, opacity, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, toneMapped: false });
const flat = geometry => geometry.rotateX(-Math.PI / 2);

const GRACE = 1500; // 毫秒

/** 3D 球場。畫面內容完全由 render(model) 傳入的資料決定，本身不保存遊戲狀態。 */
export class Scene3D {
  constructor(canvas) {
    const forced = new URLSearchParams(location.search).get('quality');
    this.quality = forced === null ? 2 : Math.max(0, Math.min(2, Number(forced) || 0)); // 2 完整、1 關閉陰影、0 再關閉倒影與氣氛效果
    this.adaptive = forced === null;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#04060d');
    this.scene.fog = new THREE.FogExp2('#0a1020', .022);
    // 遊戲座標以 +X 為右、+Z 為前；Three.js 相機看向 +Z 時 +X 在左，因此擺放時一律使用 -x。
    this.camera = new THREE.PerspectiveCamera(42, 1, .3, 140);
    this.look = new THREE.Vector3(target.x, target.y, target.z);
    [this.follow, this.punch, this.shake, this.tilt, this.pan, this.last, this.clock, this.frames, this.since] = [0, 0, 0, 0, 0, performance.now(), 0, 0, performance.now() + GRACE];
    this.matrix = new THREE.Matrix4();
    this.glow = glowTexture();
    this.lights();
    this.arena();
    this.court();
    this.props();
    this.hoops = new Map();
    this.applyQuality();
  }

  lights() {
    this.scene.add(new THREE.HemisphereLight('#c9d8ff', '#3a1c10', .55));
    // 主光從籃框後上方打下來，影子朝鏡頭方向落在地板上；正面另有補光。
    this.key = new THREE.DirectionalLight('#fff1dc', 2.5);
    this.key.position.set(-6, 19, 15); this.key.target.position.set(0, 0, 4.5);
    Object.assign(this.key.shadow.camera, { left: -11, right: 11, top: 12, bottom: -12, near: 2, far: 50 });
    this.key.shadow.mapSize.set(2048, 2048); this.key.shadow.bias = -.0005; this.key.shadow.normalBias = .03;
    const fill = new THREE.DirectionalLight('#dfe7ff', 1.15);
    fill.position.set(2, 7, -9); fill.target.position.set(0, 2, 8);
    this.scene.add(this.key, this.key.target, fill, fill.target);
    try {
      // 金屬框需要環境反射才像金屬：用幾塊發光板當作攝影棚。
      const studio = new THREE.Scene(), panel = (color, power, x, y, z, w, h) => {
        const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), side: THREE.DoubleSide }));
        mesh.position.set(x, y, z); mesh.lookAt(0, 0, 0); studio.add(mesh);
      };
      studio.add(new THREE.Mesh(new THREE.BoxGeometry(60, 30, 60), new THREE.MeshBasicMaterial({ color: '#080d1a', side: THREE.BackSide })));
      panel('#fff0d0', 16, -9, 10, 9, 7, 3); panel('#cfe0ff', 12, 10, 10, 7, 7, 3); panel('#ffffff', 7, 0, 10, -8, 12, 2.5); panel('#ff9a50', 1.2, 0, -6, 0, 40, 40);
      const generator = new THREE.PMREMGenerator(this.renderer);
      this.scene.environment = generator.fromScene(studio, .035).texture;
      this.scene.environmentIntensity = .75;
      generator.dispose();
    } catch (error) { console.warn('環境反射無法建立，改用一般打光。', error); }
  }

  arena() {
    const wall = new THREE.Mesh(new THREE.CylinderGeometry(40, 40, 17, 72, 1, true, -105 * rad, 210 * rad), new THREE.MeshBasicMaterial({ map: arenaTexture(), side: THREE.BackSide, fog: false }));
    wall.position.set(0, 8.3, 0);
    this.scene.add(wall);
    this.mood = new THREE.Group(); // 光束、浮塵、閃光燈：畫質調降時整組關閉
    const beam = new THREE.CylinderGeometry(.5, 4.6, 1, 28, 1, true).translate(0, -.5, 0).rotateX(-Math.PI / 2), map = beamTexture();
    this.beams = [[-15, 15.5, 33, -2.5, 6.5], [15, 15.5, 33, 2.5, 6.5], [-29, 15, 20, -4, 3], [29, 15, 20, 4, 3]].map(([x, y, z, tx, tz], i) => {
      const mesh = new THREE.Mesh(beam, additive(map, i < 2 ? '#fff0d2' : '#bcd0ff', .1));
      mesh.material.side = THREE.DoubleSide;
      mesh.position.set(x, y, z); mesh.lookAt(tx, 0, tz); mesh.scale.set(1, 1, mesh.position.distanceTo(new THREE.Vector3(tx, 0, tz)));
      const flare = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glow, color: i < 2 ? '#fff3dc' : '#cfdcff', blending: THREE.AdditiveBlending, depthWrite: false, fog: false, opacity: .8 }));
      flare.position.set(x, y, z); flare.scale.setScalar(i < 2 ? 13 : 9);
      this.mood.add(mesh, flare);
      return mesh;
    });
    const dust = new Float32Array(150 * 3);
    for (let i = 0; i < 150; i++) dust.set([(Math.random() - .5) * 22, .4 + Math.random() * 8.5, -2 + Math.random() * 18], i * 3);
    this.dust = new THREE.Points(new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(dust, 3)), new THREE.PointsMaterial({ map: this.glow, size: .09, color: '#ffe9c4', opacity: .4, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    // 看台上此起彼落的相機閃光
    const spots = new Float32Array(90 * 3);
    for (let i = 0; i < 90; i++) { const a = (Math.random() - .5) * 150 * rad, upper = Math.random() < .4; spots.set([Math.sin(a) * 39, upper ? 9.2 + Math.random() * 3.4 : .6 + Math.random() * 6.4, Math.cos(a) * 39], i * 3); }
    this.flashLevel = new Float32Array(90 * 3);
    const flashes = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(spots, 3)).setAttribute('color', new THREE.BufferAttribute(this.flashLevel, 3));
    this.flashes = new THREE.Points(flashes, new THREE.PointsMaterial({ map: this.glow, size: 1.5, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    this.mood.add(this.dust, this.flashes);
    this.scene.add(this.mood);
  }

  court() {
    // 地板是半透明的亮面：下方放一份上下顛倒的籃框與球，看起來就是地板的倒影。
    const layer = (geometry, material, order, x = 0, z = 0, y = 0) => {
      const mesh = new THREE.Mesh(flat(geometry), material);
      mesh.position.set(x, y, z); mesh.renderOrder = order; mesh.receiveShadow = true;
      this.scene.add(mesh);
      return mesh;
    };
    const paint = (color, opacity) => new THREE.MeshStandardMaterial({ color, roughness: .3, transparent: true, opacity, depthWrite: false });
    this.floor = new THREE.MeshStandardMaterial({ map: woodTexture([24, 24]), roughness: .3, transparent: true, opacity: .88, depthWrite: false });
    layer(new THREE.PlaneGeometry(96, 96), this.floor, -6, 0, 8);
    const red = paint('#8a1224', .86), white = paint('#f4efe0', .92);
    layer(new THREE.PlaneGeometry(5.6, 14.6), red, -5, 0, -2.3);
    layer(new THREE.CircleGeometry(2.8, 64, Math.PI, Math.PI), red, -5, 0, 5);
    for (const x of [-2.8, 2.8]) layer(new THREE.PlaneGeometry(.09, 14.6), white, -4, x, -2.3);
    layer(new THREE.RingGeometry(2.755, 2.845, 96), white, -4, 0, 5);
    layer(new THREE.PlaneGeometry(5.6, .09), white, -4, 0, 5);
    for (const x of [-10.5, 10.5]) layer(new THREE.PlaneGeometry(.12, 40), white, -4, x, 8);
    layer(new THREE.PlaneGeometry(21.1, .12), white, -4, 0, 15.5);
    layer(new THREE.RingGeometry(9.1, 9.22, 128, 1, Math.PI, Math.PI), white, -4, 0, 2.2);
    // 出手點的金色光圈
    this.ring = layer(new THREE.RingGeometry(.42, .5, 64), additive(null, '#ffcf5a', .95), -3);
    this.pool = layer(new THREE.CircleGeometry(1.5, 48), additive(this.glow, '#ffb93a', .42), -3);
    this.ring.receiveShadow = this.pool.receiveShadow = false;
  }

  props() {
    const sphere = new THREE.SphereGeometry(1, 48, 32);
    this.ballMaterial = new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: .62, emissive: '#3a1402', emissiveIntensity: .5 });
    this.ball = new THREE.Mesh(sphere, this.ballMaterial);
    this.ball.castShadow = true;
    this.ballMirror = new THREE.Mesh(sphere, this.ballMaterial);
    this.blob = new THREE.Mesh(flat(new THREE.CircleGeometry(1, 32)), new THREE.MeshBasicMaterial({ map: this.glow, color: '#000000', transparent: true, opacity: .55, depthWrite: false }));
    this.blob.renderOrder = -2;
    this.trail = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 14, 10), additive(null, '#ff8a2a', .2), 18);
    this.history = [];
    this.dots = new THREE.InstancedMesh(new THREE.SphereGeometry(.06, 10, 8), additive(null, '#ffd36a', 1), 73);
    this.marker = new THREE.Mesh(flat(new THREE.RingGeometry(.3, .4, 40)), additive(null, '#dfe8ff', .85));
    this.marker.material.depthTest = false;
    this.trail.frustumCulled = this.dots.frustumCulled = false;
    // 進球時噴出的火花
    this.sparks = { position: new Float32Array(140 * 3), color: new Float32Array(140 * 3), velocity: new Float32Array(140 * 3), life: new Float32Array(140) };
    const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.BufferAttribute(this.sparks.position, 3)).setAttribute('color', new THREE.BufferAttribute(this.sparks.color, 3));
    this.sparks.points = new THREE.Points(geometry, new THREE.PointsMaterial({ map: this.glow, size: .34, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    this.sparks.points.frustumCulled = false;
    this.flash = new THREE.Sprite(new THREE.SpriteMaterial({ map: this.glow, color: '#fff1c2', blending: THREE.AdditiveBlending, depthWrite: false, fog: false, opacity: 0 }));
    this.scene.add(this.ball, this.ballMirror, this.blob, this.trail, this.dots, this.marker, this.sparks.points, this.flash);

    const r = 1; // 籃框零件以半徑 1 建立，使用時再依實際半徑縮放
    this.shared = {
      rim: new THREE.TorusGeometry(r, .075, 12, 56).rotateX(Math.PI / 2),
      net: new THREE.CylinderGeometry(r * .97, r * .56, 1.12, 22, 4, true).translate(0, -.56, 0),
      face: new THREE.PlaneGeometry(2.1, 1.4).rotateY(Math.PI),
      frame: new THREE.BoxGeometry(2.3, 1.6, .14),
      halo: new THREE.PlaneGeometry(4.4, 3.4).rotateY(Math.PI),
      arm: new THREE.BoxGeometry(.3, .16, .62),
      pole: new THREE.CylinderGeometry(.085, .085, 1, 12),
      base: new THREE.BoxGeometry(1.05, .16, .9),
      netMaterial: new THREE.MeshBasicMaterial({ map: netTexture(), color: '#f2f4fa', alphaTest: .4, side: THREE.DoubleSide }),
      dark: new THREE.MeshStandardMaterial({ color: '#0d1018', roughness: .42, metalness: .75 }),
    };
  }

  /** 建立一個籃框的零件；正本與倒影各呼叫一次，共用同一組材質。 */
  parts(materials, mirrored) {
    const s = this.shared, root = new THREE.Group(), add = (geometry, material, x, y, z, shadow = !mirrored) => {
      const mesh = new THREE.Mesh(geometry, material);
      mesh.position.set(x, y, z); mesh.castShadow = shadow;
      root.add(mesh);
      return mesh;
    };
    const rim = add(s.rim, materials.rim, 0, 0, 0), net = add(s.net, s.netMaterial, 0, 0, 0, false);
    add(s.face, materials.face, 0, .95, 1.2, false);
    add(s.frame, materials.frame, 0, .95, 1.28);
    const pole = add(s.pole, s.dark, 0, 0, 1.78), base = mirrored ? null : add(s.base, s.dark, 0, 0, 1.78);
    if (!mirrored) { add(s.arm, s.dark, 0, .06, 1.1); add(s.arm, s.dark, 0, .95, 1.68); }
    const halo = mirrored ? null : add(s.halo, materials.halo, 0, .95, 1.38, false);
    return { root, rim, net, pole, base, halo };
  }

  hoop(no) {
    let hoop = this.hoops.get(no);
    if (hoop) return hoop;
    const materials = {
      rim: new THREE.MeshStandardMaterial({ color: RIM, roughness: .3, metalness: .55, emissive: '#ff5a1f', emissiveIntensity: .3 }),
      frame: new THREE.MeshStandardMaterial({ color: '#d8a537', roughness: .26, metalness: 1, emissive: '#ffcb52', emissiveIntensity: .08 }),
      face: new THREE.MeshBasicMaterial({ map: boardTexture(no), toneMapped: false }),
      halo: additive(this.glow, '#ffc23d', 0),
    };
    const real = this.parts(materials, false), mirror = this.parts(materials, true);
    mirror.root.visible = this.quality > 0;
    this.scene.add(real.root, mirror.root);
    hoop = { materials, real, mirror };
    this.hoops.set(no, hoop);
    return hoop;
  }

  /** 在籃框位置噴出火花並閃一下。 */
  burst(point) {
    const { position, velocity, life } = this.sparks;
    for (let i = 0; i < life.length; i++) {
      const a = Math.random() * Math.PI * 2, speed = 1.6 + Math.random() * 4.2, up = 1.2 + Math.random() * 4.6;
      position.set([-point.x, point.y, point.z], i * 3);
      velocity.set([Math.cos(a) * speed, up, Math.sin(a) * speed * .7], i * 3);
      life[i] = .7 + Math.random() * .8;
    }
    this.flash.position.set(-point.x, point.y + .3, point.z - .4);
    this.flash.material.opacity = 1;
    this.shake = 1;
  }

  applyQuality() {
    const q = this.quality;
    this.renderer.domElement.dataset.quality = q;
    this.renderer.setPixelRatio(q === 2 ? Math.min(devicePixelRatio, 1.5) : 1);
    this.key.castShadow = q === 2;
    this.mood.visible = this.ballMirror.visible = q > 0;
    for (const hoop of this.hoops?.values() ?? []) hoop.mirror.root.visible = q > 0;
    if (this.size) this.renderer.setSize(...this.size, false);
  }

  resize(width, height) {
    this.size = [width, height];
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.baseFov = fov(this.camera.aspect);
  }

  render(model) {
    const now = performance.now(), gap = now - this.last, dt = Math.min(.05, gap / 1000), ease = rate => 1 - Math.exp(-dt * rate);
    this.last = now;
    this.clock += dt;
    const t = this.clock, R = model.rimRadius;

    const present = new Set(model.hoops.map(x => x.no));
    for (const [no, hoop] of this.hoops) if (!present.has(no)) {
      this.scene.remove(hoop.real.root, hoop.mirror.root);
      hoop.materials.face.map.dispose();
      for (const material of Object.values(hoop.materials)) material.dispose();
      this.hoops.delete(no);
    }
    for (const item of model.hoops) {
      const hoop = this.hoop(item.no), lock = item.lock ?? 0, glow = item.glow ?? 0, size = Math.max(item.scale, .001) * R, m = hoop.materials;
      const pulse = lock * (.82 + .18 * Math.sin(t * 7));
      m.rim.color.copy(RIM).lerp(GOLD, Math.max(lock, glow));
      m.rim.emissive.copy(m.rim.color);
      m.rim.emissiveIntensity = .3 + pulse * 1.3 + glow * 3;
      m.frame.emissiveIntensity = .08 + pulse * 2.4 + glow * 3;
      m.face.color.copy(DIM).lerp(WHITE, Math.max(lock, glow));
      m.halo.opacity = Math.min(1, pulse * .85 + glow);
      const height = item.y / size, swing = Math.sin(t * 26) * (item.shake ?? 0);
      for (const [parts, flip] of [[hoop.real, 1], [hoop.mirror, -1]]) {
        parts.root.position.set(-item.x, item.y * flip, item.z);
        parts.root.scale.set(size, size * flip, size);
        parts.rim.rotation.x = swing * .16;
        parts.net.scale.set(1 - item.net * .16, 1 + item.net * .55, 1 - item.net * .16);
        parts.net.rotation.set(swing * .16, item.net * .5, 0);
        parts.pole.scale.y = height + .95;
        parts.pole.position.y = (.95 - height) / 2;
        if (parts.base) parts.base.position.y = .08 - height;
      }
    }

    const { ball } = model, r = model.ballRadius;
    this.ball.visible = ball.visible;
    this.ballMirror.visible = ball.visible && this.quality > 0;
    this.blob.visible = ball.visible && this.quality < 2;
    const squash = ball.squash ?? 0;
    for (const [mesh, flip] of [[this.ball, 1], [this.ballMirror, -1]]) {
      mesh.position.set(-ball.x, (ball.y - squash * r * .3) * flip, ball.z);
      mesh.scale.set(r * (1 + squash * .18), r * (1 - squash * .3) * flip, r * (1 + squash * .18));
      mesh.rotation.set(-ball.spin, .6, ball.spin * .13);
    }
    this.ballMaterial.opacity = ball.fade ?? 1;
    this.ballMaterial.transparent = (ball.fade ?? 1) < 1;
    this.blob.position.set(-ball.x, .012, ball.z);
    this.blob.scale.setScalar(r * (1.5 + ball.y * .22));
    this.blob.material.opacity = .55 / (1 + ball.y * .5);

    // 飛行時留下的殘影
    if (model.flying && ball.visible) { this.history.push([-ball.x, ball.y, ball.z]); if (this.history.length > 18) this.history.shift(); }
    else if (this.history.length) this.history.shift();
    for (let i = 0; i < 18; i++) {
      const p = this.history[i];
      if (p) { const k = (i + 1) / this.history.length; this.matrix.makeScale(r * k * .92, r * k * .92, r * k * .92).setPosition(p[0], p[1], p[2]); } else this.matrix.makeScale(0, 0, 0);
      this.trail.setMatrixAt(i, this.matrix);
    }
    this.trail.instanceMatrix.needsUpdate = true;

    // 瞄準虛線：亮點沿著軌跡往前流動；對準籃框時變成金色
    const points = model.guide?.points ?? [], locked = model.guide?.hit != null;
    this.dots.material.color.lerp(locked ? GOLD : PALE, ease(14));
    for (let i = 0; i < 73; i++) {
      const p = points[i];
      if (p && i > 2) { const s = .6 + .55 * Math.max(0, Math.sin(i * .42 - t * 7)); this.matrix.makeScale(s, s, s).setPosition(-p.x, p.y, p.z); } else this.matrix.makeScale(0, 0, 0);
      this.dots.setMatrixAt(i, this.matrix);
    }
    this.dots.instanceMatrix.needsUpdate = true;
    const end = model.guide?.end;
    this.marker.visible = Boolean(end) && !locked;
    if (end) this.marker.position.set(-end.x, .03, end.z);
    const aiming = Boolean(model.guide);
    this.ring.material.opacity += ((aiming ? .75 + .2 * Math.sin(t * 3) : .25) - this.ring.material.opacity) * ease(6);
    this.pool.material.opacity = this.ring.material.opacity * .42;

    const s = this.sparks;
    for (let i = 0; i < s.life.length; i++) {
      if (s.life[i] <= 0) { s.color.fill(0, i * 3, i * 3 + 3); continue; }
      s.life[i] -= dt;
      s.velocity[i * 3 + 1] -= 9.8 * dt;
      for (let k = 0; k < 3; k++) s.position[i * 3 + k] += s.velocity[i * 3 + k] * dt;
      const level = Math.max(0, Math.min(1, s.life[i] * 1.6));
      s.color.set([level, level * .72, level * .22], i * 3);
    }
    s.points.geometry.attributes.position.needsUpdate = s.points.geometry.attributes.color.needsUpdate = true;
    this.flash.material.opacity *= Math.exp(-dt * 7);
    this.flash.scale.setScalar(3 + (1 - this.flash.material.opacity) * 5);

    if (this.quality > 0) {
      const level = this.flashLevel;
      for (let i = 0; i < level.length; i++) level[i] *= .8;
      if (Math.random() < dt * (model.flying ? 26 : 5)) level.fill(1, Math.floor(Math.random() * 90) * 3, undefined).fill(0, Math.ceil(level.length)); // 單點閃光
      this.flashes.geometry.attributes.color.needsUpdate = true;
      this.dust.position.y = Math.sin(t * .13) * .5;
      this.dust.rotation.y = Math.sin(t * .05) * .06;
      this.beams.forEach((beam, i) => { beam.material.opacity = .09 + .025 * Math.sin(t * .6 + i * 1.7); });
    }

    // 鏡頭：平時緩慢橫移讓前後排產生視差，球飛行時跟著球，進球時往籃框推近。
    const c = model.camera ?? {};
    this.follow += ((c.follow ?? 0) - this.follow) * ease(5);
    this.punch += ((c.punch ?? 0) - this.punch) * ease(9);
    this.shake *= Math.exp(-dt * 6);
    const sway = this.quality > 0 ? Math.sin(t * .33) * .2 : 0, jitter = this.shake * .07, position = this.camera.position;
    position.set(-eye.x + sway + (Math.random() - .5) * jitter, eye.y + Math.sin(t * .27) * .04 + (Math.random() - .5) * jitter, eye.z - this.follow * .5 + this.punch * 1.5);
    this.camera.fov = this.baseFov + this.follow * 7 - this.punch * 5;
    // 球飛得比畫面高時，鏡頭跟著抬頭，球落下時再低回來
    const basePitch = Math.atan2(target.y - eye.y, target.z - eye.z), depth = Math.max(1, (c.z ?? target.z) - position.z);
    const pitch = Math.atan2((c.y ?? target.y) - position.y, depth), yaw = Math.atan2(-(c.x ?? 0) - position.x, depth), room = this.camera.fov * rad * .34;
    this.tilt += (this.follow * Math.max(0, pitch - basePitch - room) + this.punch * (pitch - basePitch) * .4 - this.tilt) * ease(9);
    this.pan += ((this.follow * .22 + this.punch * .4) * yaw - this.pan) * ease(9);
    const up = basePitch + this.tilt;
    this.look.set(position.x + Math.sin(this.pan) * Math.cos(up) * 12, position.y + Math.sin(up) * 12, position.z + Math.cos(this.pan) * Math.cos(up) * 12);
    this.camera.lookAt(this.look);
    this.camera.updateProjectionMatrix();
    this.renderer.render(this.scene, this.camera);

    // 每兩秒看一次，低於 24 格就降一級畫質，讓舊電腦也能順暢。
    // 剛載入、剛換畫質（要重新編譯著色器）或視窗被切到背景時的停頓不算。
    if (this.adaptive && this.quality > 0) {
      if (gap > 1500 || now < this.since) [this.frames, this.since] = [0, Math.max(now, this.since)];
      else if (++this.frames && now - this.since > 2000) {
        const slowFrames = this.frames * 1000 / (now - this.since) < 24;
        [this.frames, this.since] = [0, slowFrames ? now + GRACE : now];
        if (slowFrames) { this.quality--; this.applyQuality(); }
      }
    }
  }

  dispose() { this.renderer.dispose(); }
}
