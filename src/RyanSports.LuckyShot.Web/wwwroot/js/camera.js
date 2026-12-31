// 3D 與 2D 共用同一個視角，兩種畫面的籃框位置一致。
export const eye = { x: 0, y: 5.6, z: -6.2 };
export const target = { x: 0, y: 2.35, z: 9 };
export const fov = aspect => Math.max(30, 2 * Math.atan(0.372 / aspect) * 180 / Math.PI);

export function projector(width, height) {
  const dy = target.y - eye.y, dz = target.z - eye.z, length = Math.hypot(dy, dz);
  const cos = dz / length, sin = dy / length;
  const scale = height / 2 / Math.tan(fov(width / height) * Math.PI / 360);
  return p => {
    const y = p.y - eye.y, z = p.z - eye.z;
    const depth = z * cos + y * sin, up = y * cos - z * sin;
    // 相機面向 +Z 時，世界的 +X 在畫面左側；遊戲以 +X 為右，因此鏡射。
    return { x: width / 2 + (p.x - eye.x) * scale / depth, y: height / 2 - up * scale / depth, s: scale / depth, depth };
  };
}
