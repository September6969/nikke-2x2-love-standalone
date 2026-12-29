// FROZEN_SYNTHETIC: 扩展粒子 4×4 矩阵数值回归测试（v2）
// 注意：本测试仅证明通用矩阵/坐标变换数学与边界处理正确，不等同于官方原版实机矩阵对照。
const assert = require('node:assert/strict');
const {
  mat4Identity,
  mat4Translation,
  mat4Scale,
  mat4RotationZXY,
  mat4Multiply,
  mat4TRS,
  mat4Inverse,
  mat4TransformPoint,
  buildOrthoNdcMatrix,
  composeParticleMvpMatrix,
  projectCssPointFromMvp,
} = require('./particle-math-bundle.cjs');

const EPS = 1e-5;
const approx = (a, b, tol = EPS, msg = '') => {
  assert.ok(Math.abs(a - b) <= tol, `${msg}: 期望 ${b}，实得 ${a}，误差 ${Math.abs(a - b)}`);
};
const approxVec = (actual, expected, tol = EPS, msg = '') => {
  for (let i = 0; i < expected.length; i++) approx(actual[i], expected[i], tol, `${msg}[${i}]`);
};

// 1. 旋转父节点 + 非均匀缩放子节点组合
{
  const mvp = composeParticleMvpMatrix({
    viewW: 1920,
    viewH: 1080,
    parentOffset: [100, -50],
    parentScale: [1, 1],
    parentRotation: [0, 0, Math.PI / 2],
    anchor: [20, 10],
    unit: 1,
    particlePos: [0, 0],
    rotation: [0, 0, 0],
    size: [40, 10, 40],
  });
  // anchor (20,10) 绕父旋转 +90° 得 (-10,20)，叠加父平移 (100,-50) 得 (90,-30)
  approxVec(projectCssPointFromMvp(mvp, [0, 0, 0], 1920, 1080), [90, -30], EPS, '旋转父节点锚点中心');
  // 局部角点 (0.5, 0) 缩放后为 (20,0)，绕父旋转 +90° 得 (0,20)，中心 (90,-30) + (0,20) = (90,-10)
  approxVec(projectCssPointFromMvp(mvp, [0.5, 0, 0], 1920, 1080), [90, -10], EPS, '旋转父节点+缩放子节点角点');
}

// 2. 不等比容器缩放
{
  const mvp = composeParticleMvpMatrix({
    viewW: 1280,
    viewH: 720,
    parentOffset: [-40, 60],
    parentScale: [1.5, 0.75],
    anchor: [10, 20],
    unit: 12,
    particlePos: [1, -1],
    rotation: [0, 0, 0],
    size: [4, 8, 4],
  });
  // local origin = (10+12, 20-12) = (22, 8); 乘不等比父缩放 => (33, 6); 加父偏移 => (-7, 66)
  approxVec(projectCssPointFromMvp(mvp, [0, 0, 0], 1280, 720), [-7, 66], EPS, '不等比容器缩放中心');
  const pX = projectCssPointFromMvp(mvp, [0.5, 0, 0], 1280, 720);
  const pY = projectCssPointFromMvp(mvp, [0, 0.5, 0], 1280, 720);
  approx(pX[0] - (-7), 0.5 * 4 * 12 * 1.5, EPS, '不等比容器 X 半宽');
  approx(pY[1] - 66, 0.5 * 8 * 12 * 0.75, EPS, '不等比容器 Y 半高');
}

// 3. 非中心 Pivot（绕 pivot 旋转与缩放）
{
  const pivot = [0.5, -0.25, 0];
  const mvp = composeParticleMvpMatrix({
    viewW: 1920,
    viewH: 1080,
    parentOffset: [0, 0],
    parentScale: [1, 1],
    anchor: [0, 0],
    unit: 1,
    particlePos: [10, 20],
    rotation: [0, 0, Math.PI / 2],
    size: [10, 20, 10],
    pivot,
  });
  // pivot 点本身变换后必须严格落在 particlePos (10, 20)
  approxVec(projectCssPointFromMvp(mvp, pivot, 1920, 1080), [10, 20], EPS, '非中心 pivot 不动点');
  // 局部原点 (0,0,0) 相对 pivot 为 (-0.5, 0.25)，缩放 (10,20) 得 (-5, 5)，绕 Z +90° 得 (-5, -5)，加 (10,20) 得 (5, 15)
  approxVec(projectCssPointFromMvp(mvp, [0, 0, 0], 1920, 1080), [5, 15], EPS, '非中心 pivot 原点偏移');
}

// 4. 父级、组锚点与子级同时平移
{
  const mvp = composeParticleMvpMatrix({
    viewW: 1440,
    viewH: 900,
    parentOffset: [120, -80],
    parentScale: [2, 2],
    anchor: [-30, 15],
    unit: 10,
    particlePos: [3, 4],
    rotation: [0, 0, 0],
    size: [1, 1, 1],
  });
  // (120 + (-30 + 30)*2, -80 + (15 + 40)*2) = (120, 30)
  approxVec(projectCssPointFromMvp(mvp, [0, 0, 0], 1440, 900), [120, 30], EPS, '三级同时平移');
}

// 5. 负缩放与坐标轴方向
{
  const mvp = composeParticleMvpMatrix({
    viewW: 1280,
    viewH: 720,
    parentOffset: [0, 0],
    parentScale: [-1, 1],
    anchor: [50, 10],
    unit: 1,
    particlePos: [10, 5],
    rotation: [0, 0, 0],
    size: [-4, 6, 4],
  });
  // X 被父级镜像：-(50+10) = -60；局部 (-0.5, 0) 经子 -4 得 +2 再经父 -1 得 -2 => -62
  approxVec(projectCssPointFromMvp(mvp, [0, 0, 0], 1280, 720), [-60, 15], EPS, '负缩放中心镜像');
  approxVec(projectCssPointFromMvp(mvp, [-0.5, 0, 0], 1280, 720), [-62, 15], EPS, '双重负缩放恢复正向');
  approxVec(projectCssPointFromMvp(mvp, [0, 0.5, 0], 1280, 720), [-60, 18], EPS, 'Y 轴正向不变');
}

// 6. DPR 1 / 1.25 / 1.5 / 2 / 3（物理像素缩放与 CSS 投影解耦）
{
  const w = 1440, h = 900;
  for (const dpr of [1, 1.25, 1.5, 2, 3]) {
    const clamped = Math.min(dpr, 2);
    const mvp = composeParticleMvpMatrix({
      viewW: w, viewH: h, parentOffset: [25, -35], parentScale: [0.82, 0.82],
      anchor: [10, 20], unit: 12, particlePos: [0, 0], rotation: [0, 0, 0], size: [15, 15, 15],
    });
    const cssC = projectCssPointFromMvp(mvp, [0, 0, 0], w, h);
    approxVec(cssC, [25 + 10 * 0.82, -35 + 20 * 0.82], EPS, `DPR=${dpr} CSS 中心稳定`);
    const backW = Math.round(w * clamped);
    const ndcX = mat4TransformPoint(mvp, [0.5, 0, 0])[0] - mat4TransformPoint(mvp, [0, 0, 0])[0];
    approx(ndcX * (backW / 2), 0.5 * 15 * 12 * 0.82 * clamped, 1e-2, `DPR=${dpr} 物理半宽比例精确`);
  }
}

// 7. 横屏 -> 竖屏 -> 横屏切换
{
  const seq = [[1920, 1080], [390, 844], [1920, 1080]];
  const results = seq.map(([w, h]) => projectCssPointFromMvp(
    composeParticleMvpMatrix({
      viewW: w, viewH: h, parentOffset: [12, -18], parentScale: [0.9, 0.9],
      anchor: [5, -10], unit: 12, particlePos: [1, 2], rotation: [0.1, 0.2, 0.3], size: [6, 4, 6],
    }),
    [0, 0, 0],
    w,
    h,
  ));
  approxVec(results[0], results[1], EPS, '横屏与竖屏 CSS 像素中心一致');
  approxVec(results[0], results[2], 0, '横->竖->横恢复零误差');
}

// 8. 窗口连续缩放序列 + 正逆往返误差
{
  const sizes = [[1920, 1080], [1600, 900], [1440, 900], [1280, 720], [1024, 768], [768, 1024], [390, 844]];
  for (const [w, h] of sizes) {
    const mWorld = mat4Multiply(
      mat4TRS([15, -25, 0], [0, 0, 0.4], [1.2, 0.8, 1]),
      mat4TRS([5, -8, 0], [0.2, -0.3, 0.9], [10, 6, 10]),
    );
    const mWorldInv = mat4Inverse(mWorld);
    assert.ok(mWorldInv, `${w}x${h} 世界矩阵可逆`);
    const pt = [0.35, -0.42, 0.1];
    approxVec(mat4TransformPoint(mWorldInv, mat4TransformPoint(mWorld, pt)), pt, 1e-5, `${w}x${h} 正逆往返误差`);
    const ortho = buildOrthoNdcMatrix(w, h);
    const ndc = mat4TransformPoint(ortho, [w * 0.25, -h * 0.25, 0]);
    approxVec(ndc, [0.5, -0.5, 0], EPS, `${w}x${h} 正交映射`);
  }
}

// 9. 连续 100 次创建与销毁零累计误差
{
  const base = composeParticleMvpMatrix({
    viewW: 1920, viewH: 1080, parentOffset: [-12, 34], parentScale: [0.82, 0.82],
    parentRotation: [0, 0, 0.25], anchor: [10, -20], unit: 12,
    particlePos: [2, -3], rotation: [0.3, -0.4, 0.5], size: [8, 5, 8], pivot: [0.1, -0.2, 0],
  });
  for (let i = 0; i < 100; i++) {
    const cur = composeParticleMvpMatrix({
      viewW: 1920, viewH: 1080, parentOffset: [-12, 34], parentScale: [0.82, 0.82],
      parentRotation: [0, 0, 0.25], anchor: [10, -20], unit: 12,
      particlePos: [2, -3], rotation: [0.3, -0.4, 0.5], size: [8, 5, 8], pivot: [0.1, -0.2, 0],
    });
    for (let k = 0; k < 16; k++) approx(cur[k], base[k], 0, `第 ${i + 1} 轮零误差[${k}]`);
  }
}

// 10. 验证矩阵行列布局（列主序平移分量位于索引 12, 13, 14）
{
  const T = mat4Translation(7, -8, 9);
  approxVec([T[12], T[13], T[14]], [7, -8, 9], 0, '列主序平移向量在 [12..14]');
  approxVec([T[3], T[7], T[11]], [0, 0, 0], 0, '列主序齐次底行第 0..2 列为 0');
  approx(T[15], 1, 0, '列主序 [15] 为 1');
  approxVec(mat4TransformPoint(mat4Multiply(mat4Identity(), T), [0, 0, 0]), [7, -8, 9], 0, '单位乘平移');
}

console.log('FROZEN_SYNTHETIC PARTICLE MATRIX V2 TESTS PASS (10/10 extended categories)');
