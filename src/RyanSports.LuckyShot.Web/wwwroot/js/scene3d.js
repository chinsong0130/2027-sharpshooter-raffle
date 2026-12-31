import * as THREE from '../vendor/three/three.module.js';
import { eye, target, fov } from './camera.js';
import { two } from './api.js';

const canvasTexture = (w, h, draw) => {
  const canvas = document.createElement('canvas');
  [canvas.width, canvas.height] = [w, h];
  draw(canvas.getContext('2d'), w, h);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  return texture;
};

const boardTexture = no => canvasTexture(384, 256, (g, w, h) => {
  g.fillStyle = '#fff8e8'; g.fillRect(0, 0, w, h);
  g.strokeStyle = '#c8102e'; g.lineWidth = 22; g.strokeRect(11, 11, w - 22, h - 22);
  g.fillStyle = '#1c0609'; g.font = '700 212px Bahnschrift, "Arial Narrow", sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(two(no), w / 2, h / 2 + 12);
});

const ballTexture = () => canvasTexture(512, 256, (g, w, h) => {
  g.fillStyle = '#d9681d'; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 5000; i++) { g.fillStyle = i % 2 ? 'rgba(90,30,0,.16)' : 'rgba(255,190,120,.12)'; g.fillRect(Math.random() * w, Math.random() * h, 2, 2); }
  g.strokeStyle = '#2a0f05'; g.lineWidth = 6;
  for (const x of [0, w / 4, w / 2, w * 3 / 4, w]) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, h); g.stroke(); }
  g.beginPath(); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke();
});

const floorTexture = () => canvasTexture(1024, 1024, (g, w, h) => {
  g.fillStyle = '#a85c2a'; g.fillRect(0, 0, w, h);
  for (let x = 0; x < w; x += 32) for (let y = -((x * 7) % 200); y < h; y += 200) {
    g.fillStyle = `hsl(${24 + Math.random() * 5} 58% ${36 + Math.random() * 8}%)`; g.fillRect(x + 1, y + 1, 30, 198);
  }
  g.fillStyle = 'rgba(150,12,34,.85)'; g.fillRect(w * .36, 0, w * .28, h);
  g.strokeStyle = '#ffe9c2'; g.lineWidth = 8;
  g.strokeRect(w * .36, -10, w * .28, h + 20);
  g.beginPath(); g.arc(w / 2, h * .9, w * .14, 0, Math.PI * 2); g.stroke();
});

const crowdTexture = () => canvasTexture(2048, 1024, (g, w, h) => {
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#120206'); sky.addColorStop(.45, '#4a0713'); sky.addColorStop(.8, '#7d0f20'); sky.addColorStop(1, '#2a050b');
  g.fillStyle = sky; g.fillRect(0, 0, w, h);
  for (let row = 0; row < 26; row++) for (let i = 0; i < 190; i++) {
    const y = h * .42 + row * 19, x = i * 11 + (row % 2) * 5 + Math.random() * 4;
    g.fillStyle = `rgba(${20 + Math.random() * 60},${4 + Math.random() * 14},${10 + Math.random() * 14},.55)`;
    g.beginPath(); g.arc(x, y, 4.5, 0, 7); g.fill();
  }
  for (let i = 0; i < 9; i++) {
    const x = w * (i + .5) / 9, glow = g.createRadialGradient(x, h * .2, 0, x, h * .2, 120);
    glow.addColorStop(0, 'rgba(255,238,200,.95)'); glow.addColorStop(.12, 'rgba(255,214,140,.5)'); glow.addColorStop(1, 'rgba(255,190,90,0)');
    g.fillStyle = glow; g.fillRect(x - 120, h * .2 - 120, 240, 240);
  }
});

function netGeometry(radius) {
  const points = [], strands = 12, rings = 4, depth = .62;
  const at = (ring, i) => {
    const r = radius * (1 - .48 * ring / rings), a = (i + ring / 2) / strands * Math.PI * 2;
    return new THREE.Vector3(Math.cos(a) * r, -depth * ring / rings, Math.sin(a) * r);
  };
  for (let ring = 0; ring < rings; ring++) for (let i = 0; i < strands; i++) points.push(at(ring, i), at(ring + 1, i), at(ring, i), at(ring + 1, i - 1));
  return new THREE.BufferGeometry().setFromPoints(points);
}

export class Scene3D {
  constructor(canvas) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
    this.scene = new THREE.Scene();
    // 遊戲座標以 +X 為右、+Z 為前；Three.js 相機看向 +Z 時 +X 在左，因此整個世界沿 X 鏡射。
    this.world = new THREE.Group();
    this.scene.add(this.world);
    this.camera = new THREE.PerspectiveCamera(30, 1, .1, 100);
    this.camera.position.set(eye.x, eye.y, eye.z);
    this.camera.lookAt(target.x, target.y, target.z);
    this.scene.add(new THREE.HemisphereLight('#ffe9d0', '#5a1018', 1.7));
    const key = new THREE.DirectionalLight('#fff1d8', 2.4);
    key.position.set(5, 12, -6);
    this.scene.add(key);

    const floor = new THREE.Mesh(new THREE.PlaneGeometry(26, 26), new THREE.MeshStandardMaterial({ map: floorTexture(), roughness: .45 }));
    floor.rotation.x = -Math.PI / 2; floor.position.z = 8;
    const crowd = new THREE.Mesh(new THREE.PlaneGeometry(46, 23), new THREE.MeshBasicMaterial({ map: crowdTexture() }));
    crowd.position.set(0, 7, 21); crowd.rotation.y = Math.PI;
    this.scene.add(floor, crowd);

    this.shared = {
      rim: new THREE.TorusGeometry(1, .055, 10, 40).rotateX(Math.PI / 2),
      board: new THREE.PlaneGeometry(1.32, .88).rotateY(Math.PI),
      back: new THREE.BoxGeometry(1.4, .96, .06),
      pole: new THREE.CylinderGeometry(.05, .05, 1, 8),
      net: new THREE.LineBasicMaterial({ color: '#fff4e2', transparent: true, opacity: .75 }),
      metal: new THREE.MeshStandardMaterial({ color: '#3a1016', roughness: .5, metalness: .6 }),
      frame: new THREE.MeshStandardMaterial({ color: '#e0a526', roughness: .35, metalness: .7 }),
    };
    this.hoops = new Map();

    this.ball = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), new THREE.MeshStandardMaterial({ map: ballTexture(), roughness: .75 }));
    this.shadow = new THREE.Mesh(new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#000', transparent: true, opacity: .35, depthWrite: false }));
    this.dots = new THREE.InstancedMesh(new THREE.SphereGeometry(.055, 8, 6), new THREE.MeshBasicMaterial({ color: '#ffe08a' }), 49);
    this.dots.frustumCulled = false;
    this.marker = new THREE.Mesh(new THREE.RingGeometry(.3, .4, 32).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: '#ffe08a', side: THREE.DoubleSide, transparent: true, opacity: .9, depthTest: false }));
    this.scene.add(this.ball, this.shadow, this.dots, this.marker);
    this.matrix = new THREE.Matrix4();
  }

  hoop(no, radius) {
    let hoop = this.hoops.get(no);
    if (hoop) return hoop;
    const group = new THREE.Group();
    const rim = new THREE.Mesh(this.shared.rim, new THREE.MeshStandardMaterial({ color: '#ff5a1f', roughness: .35, metalness: .3, emissive: '#ff7a1a', emissiveIntensity: .25 }));
    rim.scale.setScalar(radius);
    const net = new THREE.LineSegments(netGeometry(radius), this.shared.net);
    const board = new THREE.Mesh(this.shared.board, new THREE.MeshBasicMaterial({ map: boardTexture(no) }));
    board.position.set(0, .56, radius + .12);
    const back = new THREE.Mesh(this.shared.back, this.shared.frame);
    back.position.set(0, .56, radius + .16);
    const pole = new THREE.Mesh(this.shared.pole, this.shared.metal);
    group.add(rim, net, board, back, pole);
    this.scene.add(group);
    hoop = { group, rim, net, pole, board };
    this.hoops.set(no, hoop);
    return hoop;
  }

  resize(width, height) {
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.fov = fov(this.camera.aspect);
    this.camera.updateProjectionMatrix();
  }

  render(model) {
    const present = new Set(model.hoops.map(x => x.no));
    for (const [no, hoop] of this.hoops) if (!present.has(no)) {
      this.scene.remove(hoop.group);
      hoop.net.geometry.dispose(); hoop.board.material.map.dispose(); hoop.board.material.dispose(); hoop.rim.material.dispose();
      this.hoops.delete(no);
    }
    for (const item of model.hoops) {
      const hoop = this.hoop(item.no, model.rimRadius);
      hoop.group.position.set(-item.x, item.y, item.z);
      hoop.group.scale.setScalar(Math.max(item.scale, .001));
      hoop.rim.material.emissiveIntensity = .25 + item.glow * 2.2;
      hoop.net.scale.set(1 + item.net * .18, 1 + item.net * .45, 1 + item.net * .18);
      hoop.pole.scale.y = Math.max(item.y, .01);
      hoop.pole.position.set(0, -item.y / 2, model.rimRadius + .22);
    }
    const { ball } = model;
    this.ball.visible = this.shadow.visible = ball.visible;
    this.ball.position.set(-ball.x, ball.y, ball.z);
    this.ball.scale.setScalar(model.ballRadius);
    this.ball.rotation.set(-ball.spin, .5, 0);
    this.shadow.position.set(-ball.x, .02, ball.z);
    this.shadow.scale.setScalar(model.ballRadius * (1 + ball.y * .12));
    const points = model.guide?.points ?? [];
    for (let i = 0; i < 49; i++) {
      const p = points[i];
      if (p && i > 1) this.matrix.makeTranslation(-p.x, p.y, p.z); else this.matrix.makeScale(0, 0, 0);
      this.dots.setMatrixAt(i, this.matrix);
    }
    this.dots.instanceMatrix.needsUpdate = true;
    const end = model.guide?.end;
    this.marker.visible = Boolean(end);
    if (end) this.marker.position.set(-end.x, end.y + .02, end.z);
    this.renderer.render(this.scene, this.camera);
  }

  dispose() { this.renderer.dispose(); }
}
