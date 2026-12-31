// 與 C# Core 相同的公式，只用於瞄準提示。實際命中一律以伺服器計算為準。
const rad = Math.PI / 180;

export function predict(c, slots, direction, elevation) {
  const vx = c.speed * Math.cos(elevation * rad) * Math.sin(direction * rad);
  const vy = c.speed * Math.sin(elevation * rad);
  const vz = c.speed * Math.cos(elevation * rad) * Math.cos(direction * rad);
  const fall = y => { const d = vy * vy - 2 * c.gravity * (y - c.startY); return d <= 0 ? null : (vy + Math.sqrt(d)) / c.gravity; };
  const at = t => ({ t, x: c.startX + vx * t, y: c.startY + vy * t - c.gravity * t * t / 2, z: c.startZ + vz * t });
  const capture = c.rimRadius - c.ballRadius + c.tolerance;
  let hit = null;
  for (const slot of slots) {
    const t = fall(slot.y);
    if (t === null) continue;
    const p = at(t);
    if (Math.hypot(p.x - slot.x, p.z - slot.z) <= capture && (!hit || t < hit.t)) hit = { t, no: slot.prizeNo };
  }
  const end = hit ? hit.t : fall(c.ballRadius);
  return { points: Array.from({ length: 49 }, (_, i) => at(end * i / 48)), hit: hit?.no ?? null };
}

export function cycle(value, min, max, step, delta) {
  const count = Math.round((max - min) / step) + 1;
  const index = Math.round((value - min) / step) + delta;
  return min + ((index % count) + count) % count * step;
}

export const position = (trajectory, t) => {
  if (t <= 0) return trajectory[0];
  const last = trajectory[trajectory.length - 1];
  if (t >= last.t) return last;
  let i = 1;
  while (trajectory[i].t < t) i++;
  const a = trajectory[i - 1], b = trajectory[i], k = (t - a.t) / (b.t - a.t);
  return { t, x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k };
};
