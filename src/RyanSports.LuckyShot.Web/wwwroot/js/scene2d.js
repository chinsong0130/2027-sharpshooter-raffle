import { projector } from './camera.js';
import { two } from './api.js';

/** Canvas 2D 備援：使用與 3D 相同的模型與視角。 */
export class Scene2D {
  constructor(canvas) { this.canvas = canvas; this.g = canvas.getContext('2d'); }

  resize(width, height) {
    const ratio = Math.min(devicePixelRatio, 1.5);
    [this.canvas.width, this.canvas.height] = [width * ratio, height * ratio];
    [this.width, this.height, this.ratio] = [width, height, ratio];
    this.project = projector(width, height);
  }

  render(model) {
    const { g, width: w, height: h, project } = this;
    g.setTransform(this.ratio, 0, 0, this.ratio, 0, 0);
    const horizon = project({ x: 0, y: 0, z: 20 }).y;
    const wall = g.createLinearGradient(0, 0, 0, horizon);
    wall.addColorStop(0, '#1a0308'); wall.addColorStop(1, '#7d0f20');
    g.fillStyle = wall; g.fillRect(0, 0, w, horizon);
    g.fillStyle = '#9c5527'; g.fillRect(0, horizon, w, h - horizon);
    const lane = [[-1.8, -4], [1.8, -4], [1.8, 20], [-1.8, 20]].map(([x, z]) => project({ x, y: 0, z }));
    g.fillStyle = '#8d0f25'; g.beginPath(); lane.forEach((p, i) => i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)); g.fill();

    const items = model.hoops.map(hoop => ({ depth: project(hoop).depth, draw: () => this.hoop(hoop, model.rimRadius) }));
    if (model.ball.visible) items.push({ depth: project(model.ball).depth, draw: () => this.ball(model.ball, model.ballRadius) });
    items.sort((a, b) => b.depth - a.depth).forEach(i => i.draw());

    g.fillStyle = '#ffe08a';
    (model.guide?.points ?? []).forEach((p, i) => { if (i < 2) return; const q = project(p); g.beginPath(); g.arc(q.x, q.y, Math.max(2, q.s * .055), 0, 7); g.fill(); });
    if (model.guide?.end) {
      const q = project(model.guide.end);
      g.strokeStyle = '#ffe08a'; g.lineWidth = 4; g.beginPath(); g.ellipse(q.x, q.y, q.s * .36, q.s * .12, 0, 0, 7); g.stroke();
    }
  }

  hoop(item, radius) {
    const { g } = this, p = this.project(item), s = p.s * item.scale;
    if (s < 1) return;
    const foot = this.project({ x: item.x, y: 0, z: item.z + radius });
    g.strokeStyle = '#3a1016'; g.lineWidth = s * .1; g.beginPath(); g.moveTo(p.x, p.y); g.lineTo(foot.x, foot.y); g.stroke();
    const [bw, bh] = [s * 1.32, s * .88], top = p.y - s * 1.08;
    g.fillStyle = '#c8102e'; g.fillRect(p.x - bw / 2, top, bw, bh);
    g.fillStyle = '#fff8e8'; g.fillRect(p.x - bw / 2 + s * .07, top + s * .07, bw - s * .14, bh - s * .14);
    g.fillStyle = '#1c0609'; g.font = `700 ${s * .74}px Bahnschrift, "Arial Narrow", sans-serif`;
    g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(two(item.no), p.x, top + bh / 2 + s * .04);
    const [rx, ry, drop] = [s * radius, s * radius * .3, s * .5 * (1 + item.net * .45)];
    g.strokeStyle = 'rgba(255,244,226,.8)'; g.lineWidth = Math.max(1, s * .015); g.beginPath();
    for (let i = 0; i <= 8; i++) { const k = i / 4 - 1; g.moveTo(p.x + k * rx, p.y); g.lineTo(p.x + k * rx * .55, p.y + drop); }
    g.stroke();
    g.strokeStyle = item.glow > .05 ? '#ffd45c' : '#ff5a1f'; g.lineWidth = s * (.09 + item.glow * .05); g.beginPath(); g.ellipse(p.x, p.y, rx, ry, 0, 0, 7); g.stroke();
  }

  ball(ball, radius) {
    const { g } = this, p = this.project(ball), r = p.s * radius;
    g.fillStyle = '#e07124'; g.beginPath(); g.arc(p.x, p.y, r, 0, 7); g.fill();
    g.strokeStyle = '#2a0f05'; g.lineWidth = r * .08; g.beginPath(); g.arc(p.x, p.y, r, 0, 7);
    g.moveTo(p.x - r, p.y); g.lineTo(p.x + r, p.y); g.moveTo(p.x, p.y - r); g.lineTo(p.x, p.y + r); g.stroke();
  }

  dispose() {}
}
