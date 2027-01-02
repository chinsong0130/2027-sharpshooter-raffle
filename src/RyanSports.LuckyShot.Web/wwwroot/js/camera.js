// 3D 與 2D 共用同一個視角，兩種畫面的籃框位置一致。
// 鏡頭放在球的後上方、離球不遠，前排籃框明顯比後排大，景深才出得來。
export const eye = { x: 0, y: 3.8, z: -5.5 };
export const target = { x: 0, y: 2.79, z: 9 };
/** 垂直視角。球場區域是 4:3 時為 42°；畫面較窄時加大，左右兩側的籃框仍完整入鏡。 */
export const fov = aspect => Math.max(42, 2 * Math.atan(0.5118 / aspect) * 180 / Math.PI);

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
