// 與 C# Core 相同的公式，只用於瞄準提示。實際命中一律以伺服器計算為準。
const rad = Math.PI / 180;

function flight(c, direction, elevation) {
  const vx = c.speed * Math.cos(elevation * rad) * Math.sin(direction * rad);
  const vy = c.speed * Math.sin(elevation * rad);
  const vz = c.speed * Math.cos(elevation * rad) * Math.cos(direction * rad);
  return {
    fall: y => { const d = vy * vy - 2 * c.gravity * (y - c.startY); return d <= 0 ? null : (vy + Math.sqrt(d)) / c.gravity; },
    at: t => ({ t, x: c.startX + vx * t, y: c.startY + vy * t - c.gravity * t * t / 2, z: c.startZ + vz * t }),
  };
}

function firstHit(c, slots, f) {
  const capture = c.rimRadius - c.ballRadius + c.tolerance;
  let hit = null;
  for (const slot of slots) {
    const t = f.fall(slot.y);
    if (t === null) continue;
    const p = f.at(t);
    if (Math.hypot(p.x - slot.x, p.z - slot.z) <= capture && (!hit || t < hit.t)) hit = { t, no: slot.prizeNo };
  }
  return hit;
}

export function predict(c, slots, direction, elevation) {
  const f = flight(c, direction, elevation), hit = firstHit(c, slots, f);
  const end = hit ? hit.t : f.fall(c.ballRadius);
  return { points: Array.from({ length: 73 }, (_, i) => f.at(end * i / 72)), hit: hit?.no ?? null };
}

/**
 * 瞄準時循環的角度範圍：涵蓋所有投得進的角度，四周各留一點會落空的空間。
 * 籃框變少時範圍跟著縮小，不必繞過一大片空的角度。範圍內的刻度都是伺服器接受的一般刻度。
 */
export function aimWindow(c, slots) {
  let d0 = Infinity, d1 = -Infinity, e0 = Infinity, e1 = -Infinity;
  for (let d = c.directionMin; d <= c.directionMax; d += c.directionStep)
    for (let e = c.elevationMin; e <= c.elevationMax; e += c.elevationStep)
      if (firstHit(c, slots, flight(c, d, e))) [d0, d1, e0, e1] = [Math.min(d0, d), Math.max(d1, d), Math.min(e0, e), Math.max(e1, e)];
  if (d0 > d1) return { directionMin: c.directionMin, directionMax: c.directionMax, elevationMin: c.elevationMin, elevationMax: c.elevationMax };
  return {
    directionMin: Math.max(c.directionMin, d0 - c.directionStep), directionMax: Math.min(c.directionMax, d1 + c.directionStep),
    elevationMin: Math.max(c.elevationMin, e0 - c.elevationStep), elevationMax: Math.min(c.elevationMax, e1 + c.elevationStep),
  };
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
