import { projector } from './camera.js';
import { two } from './api.js';

/** Canvas 2D 備援：使用與 3D 相同的模型、視角與配色，只省略打光、倒影與鏡頭運動。 */
export class Scene2D {
  constructor(canvas) { this.canvas = canvas; this.g = canvas.getContext('2d'); this.history = []; }

  resize(width, height) {
    const ratio = Math.min(devicePixelRatio, 1.5);
    [this.canvas.width, this.canvas.height] = [width * ratio, height * ratio];
    [this.width, this.height, this.ratio] = [width, height, ratio];
    this.project = projector(width, height);
  }

  /** 把地板上的一串點連成多邊形。 */
  ground(points) {
    const { g } = this;
    g.beginPath();
    points.forEach(([x, z], i) => { const p = this.project({ x, y: 0, z }); if (i) g.lineTo(p.x, p.y); else g.moveTo(p.x, p.y); });
  }

  backdrop() {
    const { g, width: w, height: h, project } = this, horizon = project({ x: 0, y: 0, z: 40 }).y;
    const wall = g.createLinearGradient(0, 0, 0, horizon);
    wall.addColorStop(0, '#02040a'); wall.addColorStop(.45, '#0a1224'); wall.addColorStop(1, '#13203f');
    g.fillStyle = wall; g.fillRect(0, 0, w, horizon + 1);
    for (const x of [.14, .86]) {
      const glow = g.createRadialGradient(w * x, h * .06, 0, w * x, h * .06, h * .3);
      glow.addColorStop(0, 'rgba(255,244,220,.5)'); glow.addColorStop(.25, 'rgba(170,195,255,.16)'); glow.addColorStop(1, 'rgba(120,150,255,0)');
      g.fillStyle = glow; g.fillRect(0, 0, w, horizon);
    }
    const ribbon = project({ x: 0, y: 7.6, z: 40 }).y;
    g.fillStyle = '#05070f'; g.fillRect(0, ribbon - h * .012, w, h * .024);
    g.fillStyle = '#ff3350'; g.fillRect(0, ribbon - h * .003, w, h * .006);
    const floor = g.createLinearGradient(0, horizon, 0, h);
    floor.addColorStop(0, '#5a3418'); floor.addColorStop(.35, '#a2642e'); floor.addColorStop(1, '#c58646');
    g.fillStyle = floor; g.fillRect(0, horizon, w, h - horizon);
    g.fillStyle = '#86121f'; this.ground([[-2.8, -3.6], [2.8, -3.6], [2.8, 5], [-2.8, 5]]); g.fill();
    g.strokeStyle = 'rgba(244,239,224,.9)'; g.lineWidth = Math.max(2, h * .004);
    this.ground([[-2.8, -3.6], [-2.8, 5], [2.8, 5], [2.8, -3.6]]); g.stroke();
    this.ground(Array.from({ length: 49 }, (_, i) => [Math.cos(i / 48 * Math.PI * 2) * 2.8, 5 + Math.sin(i / 48 * Math.PI * 2) * 2.8])); g.stroke();
    for (const x of [-10.5, 10.5]) { this.ground([[x, -3.6], [x, 15.5]]); g.stroke(); }
    this.ground([[-10.5, 15.5], [10.5, 15.5]]); g.stroke();
  }

  render(model) {
    const { g, width: w, height: h, project } = this;
    g.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    this.backdrop();
    const start = project({ x: 0, y: 0, z: 0 });
    g.strokeStyle = model.guide ? '#ffcf5a' : 'rgba(255,207,90,.35)'; g.lineWidth = start.s * .07;
    g.beginPath(); g.ellipse(start.x, start.y, start.s * .46, start.s * .46 * .17, 0, 0, 7); g.stroke();

    const { ball } = model;
    if (model.flying && ball.visible) { this.history.push({ x: ball.x, y: ball.y, z: ball.z }); if (this.history.length > 14) this.history.shift(); } else if (this.history.length) this.history.shift();
    const items = model.hoops.map(hoop => ({ depth: project(hoop).depth, draw: () => this.hoop(hoop, model.rimRadius) }));
    if (ball.visible) {
      const shadow = project({ x: ball.x, y: 0, z: ball.z });
      g.fillStyle = `rgba(0,0,0,${.45 / (1 + ball.y * .5)})`; g.beginPath(); g.ellipse(shadow.x, shadow.y, shadow.s * model.ballRadius * 1.2, shadow.s * model.ballRadius * .3, 0, 0, 7); g.fill();
      this.history.forEach((p, i) => items.push({ depth: project(p).depth + .01, draw: () => { const q = project(p), k = (i + 1) / this.history.length; g.fillStyle = `rgba(255,138,42,${k * .22})`; g.beginPath(); g.arc(q.x, q.y, q.s * model.ballRadius * k, 0, 7); g.fill(); } }));
      items.push({ depth: project(ball).depth, draw: () => this.ball(ball, model.ballRadius) });
    }
    items.sort((a, b) => b.depth - a.depth).forEach(i => i.draw());

    const locked = model.guide?.hit != null;
    g.fillStyle = locked ? '#ffd36a' : '#dfe8ff';
    (model.guide?.points ?? []).forEach((p, i) => { if (i < 3) return; const q = project(p); g.beginPath(); g.arc(q.x, q.y, Math.max(2, q.s * .05), 0, 7); g.fill(); });
    if (model.guide?.end && !locked) {
      const q = project({ ...model.guide.end, y: 0 });
      g.strokeStyle = '#dfe8ff'; g.lineWidth = 4; g.beginPath(); g.ellipse(q.x, q.y, q.s * .36, q.s * .36 * .17, 0, 0, 7); g.stroke();
    }
  }

  hoop(item, radius) {
    const { g } = this, p = this.project(item), s = p.s * item.scale * radius;
    if (s < 1) return;
    const lit = Math.max(item.lock ?? 0, item.glow ?? 0), foot = this.project({ x: item.x, y: 0, z: item.z + radius * 1.78 });
    g.strokeStyle = '#0d1018'; g.lineWidth = s * .24; g.beginPath(); g.moveTo(p.x, p.y - s * .95); g.lineTo(foot.x, foot.y); g.stroke();
    g.fillStyle = '#0d1018'; g.fillRect(foot.x - s * .68, foot.y - s * .12, s * 1.36, s * .2);
    const [bw, bh] = [s * 2.1, s * 1.4], top = p.y - s * 1.65;
    g.save();
    if (lit > .05) { g.shadowColor = '#ffc23d'; g.shadowBlur = s * 1.1 * lit; }
    g.fillStyle = lit > .5 ? '#ffd36a' : '#d8a537'; g.fillRect(p.x - bw / 2 - s * .11, top - s * .11, bw + s * .22, bh + s * .22);
    g.restore();
    const glass = g.createLinearGradient(p.x - bw / 2, top, p.x + bw / 2, top + bh);
    glass.addColorStop(0, '#222e4b'); glass.addColorStop(.5, '#0a101e'); glass.addColorStop(1, '#151f38');
    g.fillStyle = glass; g.fillRect(p.x - bw / 2, top, bw, bh);
    g.fillStyle = lit > .5 ? '#ffffff' : '#d5dae6'; g.font = `700 ${s * 1.12}px Bahnschrift, "Arial Narrow", sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(two(item.no), p.x, top + bh / 2 + s * .08);
    const [rx, ry, drop] = [s, s * .2, s * 1.12 * (1 + item.net * .55)];
    g.strokeStyle = 'rgba(242,244,250,.85)'; g.lineWidth = Math.max(1, s * .028); g.beginPath();
    for (let i = 0; i <= 8; i++) { const k = i / 4 - 1; g.moveTo(p.x + k * rx, p.y + Math.sqrt(1 - k * k) * ry); g.lineTo(p.x + k * rx * .56, p.y + drop); }
    for (let i = 1; i <= 3; i++) { const k = i / 4; g.moveTo(p.x - rx * (1 - k * .44), p.y + drop * k); g.lineTo(p.x + rx * (1 - k * .44), p.y + drop * k); }
    g.stroke();
    g.strokeStyle = lit > .3 ? '#ffd36a' : '#ff5a1f'; g.lineWidth = s * (.15 + lit * .06); g.beginPath(); g.ellipse(p.x, p.y, rx, ry, 0, 0, 7); g.stroke();
  }

  ball(ball, radius) {
    const { g } = this, p = this.project(ball), r = p.s * radius;
    g.save();
    g.globalAlpha = ball.fade ?? 1;
    g.translate(p.x, p.y);
    const skin = g.createRadialGradient(-r * .35, -r * .4, r * .1, 0, 0, r);
    skin.addColorStop(0, '#f59542'); skin.addColorStop(.6, '#d8641b'); skin.addColorStop(1, '#8a3a0c');
    g.fillStyle = skin; g.beginPath(); g.arc(0, 0, r, 0, 7); g.fill();
    g.rotate(-ball.spin);
    g.strokeStyle = '#1b0903'; g.lineWidth = r * .08; g.beginPath();
    g.moveTo(-r, 0); g.lineTo(r, 0); g.moveTo(0, -r); g.lineTo(0, r);
    g.moveTo(-r * .72, -r * .69); g.quadraticCurveTo(-r * .2, 0, -r * .72, r * .69);
    g.moveTo(r * .72, -r * .69); g.quadraticCurveTo(r * .2, 0, r * .72, r * .69);
    g.stroke();
    g.restore();
  }

  burst() {}
  dispose() {}
}
