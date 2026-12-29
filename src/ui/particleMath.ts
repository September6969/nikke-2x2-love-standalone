// 粒子采样、球体发射形状、Birth 子发射器树展开与混合模式的纯函数实现（可在 Node 中独立回归验证）。

/** 单通道 Hermite 曲线键格式 [time, value, inSlope, outSlope]。 */
export function sampleSizeCurve(keys: number[][], t: number): number {
  if (!keys.length) return 1;
  const first = keys[0], last = keys[keys.length - 1];
  if (t <= first[0]) return first[1];
  if (t >= last[0]) return last[1];
  const i = keys.findIndex((k) => k[0] >= t);
  if (i <= 0) return first[1];
  const a = keys[i - 1], b = keys[i], d = b[0] - a[0];
  if (d <= 0) return b[1];
  const u = Math.max(0, Math.min(1, (t - a[0]) / d));
  const m0 = Number.isFinite(a[3]) ? a[3] : 0;
  const m1 = Number.isFinite(b[2]) ? b[2] : 0;
  const u2 = u * u, u3 = u2 * u;
  const v = (2 * u3 - 3 * u2 + 1) * a[1] + (u3 - 2 * u2 + u) * d * m0 + (-2 * u3 + 3 * u2) * b[1] + (u3 - u2) * d * m1;
  return Number.isFinite(v) ? v : a[1];
}

/** 颜色或透明度梯度线性插值：输入键为 [t, v1, ...]，按通道线性插值（同刻重复键作为阶跃处理）。 */
export function sampleLinearChannels(keys: number[][], t: number): number[] {
  if (!keys.length) return [1];
  if (t <= keys[0][0]) return keys[0].slice(1);
  const last = keys[keys.length - 1];
  if (t >= last[0]) return last.slice(1);
  const i = keys.findIndex((k) => k[0] >= t);
  const a = keys[i - 1], b = keys[i], d = b[0] - a[0];
  if (d <= 0) return b.slice(1);
  const u = (t - a[0]) / d;
  return b.slice(1).map((v, idx) => a[idx + 1] + (v - a[idx + 1]) * u);
}

/** 球体体积半径采样：thickness 为体积比例（1=实心球，0=球壳），u 为 [0,1) 随机数。 */
export function volumeRadius(radius: number, thickness: number, u: number): number {
  const inner = Math.max(0, Math.min(1, 1 - thickness));
  return radius * Math.cbrt(inner ** 3 + u * (1 - inner ** 3));
}

/** 球体三维均匀方向 XY 投影偏移：r 只算一次径向体积分布，不重复乘 sqrt(1-z^2)。 */
export function sphereShapeOffset(radius: number, thickness: number, r1: number, r2: number, r3: number): [number, number] {
  const theta = r1 * Math.PI * 2;
  const z = r2 * 2 - 1;
  const r = volumeRadius(radius, thickness, r3);
  const s = Math.sqrt(Math.max(0, 1 - z * z));
  return [r * s * Math.cos(theta), r * s * Math.sin(theta)];
}

/** 子发射器发射原点：父发射原点 + 子与父本地位置差。 */
export function childEmitterPosition(parentOrigin: number[], childLocalPos: number[], parentLocalPos: number[]): number[] {
  return [parentOrigin[0] + (childLocalPos[0] - parentLocalPos[0]), parentOrigin[1] + (childLocalPos[1] - parentLocalPos[1])];
}

export interface BirthSubSystem {
  id: string;
  sub: string[];
  // JSON 反序列化后元组类型会放宽为数组，统一按 [time, countRange] 结构在运行时解构。
  bursts: Array<Array<number | number[]>>;
  delay: number[];
  position: number[];
}

export interface PlannedSubParticle<T> {
  q: T;
  birth: number;
  origin: number[];
}

/**
 * 按 Birth（type=0）规则递归展开父粒子出生时触发的全部后代粒子：
 * - 每个父粒子实例触发一次自身每个直接子系统的 burst，并递归到子粒子自己的子发射器；
 * - 同一父系统列表内重复 id 去重，祖先链 cycle 防护避免环引用无限递归；
 * - 严格限制返回条数不超过 capacity（调用方传入剩余活跃容量）。
 */
export function planBirthSubParticles<T extends BirthSubSystem>(
  systems: T[],
  rootQ: T,
  rootBirth: number,
  rootOrigin: number[],
  pick: (range: number[]) => number,
  capacity: number,
): Array<PlannedSubParticle<T>> {
  const out: Array<PlannedSubParticle<T>> = [];
  const spawnChildren = (parentQ: T, pBirth: number, pOrigin: number[], ancestors: ReadonlySet<string>) => {
    if (ancestors.has(parentQ.id) || out.length >= capacity) return;
    const nextChain = new Set(ancestors);
    nextChain.add(parentQ.id);
    const seen = new Set<string>();
    for (const id of parentQ.sub) {
      if (seen.has(id) || nextChain.has(id)) continue;
      seen.add(id);
      const child = systems.find((s) => s.id === id);
      if (!child || child.id === parentQ.id) continue;
      const cOrigin = childEmitterPosition(pOrigin, child.position, parentQ.position);
      for (const burst of child.bursts) {
        const delay = Number(burst[0] ?? 0);
        const rawCount = burst[1];
        const countRange = Array.isArray(rawCount) ? rawCount : [Number(rawCount ?? 1)];
        const n = Math.max(0, Math.round(pick(countRange)));
        for (let j = 0; j < n && out.length < capacity; j++) {
          const b = pBirth + delay + pick(child.delay);
          const origin = cOrigin.slice();
          out.push({ q: child, birth: b, origin });
          if (child.sub.length && out.length < capacity) spawnChildren(child, b, origin, nextChain);
        }
      }
    }
  };
  spawnChildren(rootQ, rootBirth, rootOrigin, new Set());
  return out;
}

/** 混合因子名称映射：shader 8 = (SrcAlpha, OneMinusSrcAlpha)，13/16 Add/UV Add = (SrcAlpha, One)，21 UIAdditive 预乘 One/One。 */
export function blendFactorNames(shader: number): { srcRgb: 'SRC_ALPHA' | 'ONE'; dstRgb: 'ONE' | 'ONE_MINUS_SRC_ALPHA'; srcAlpha: 'ONE' | 'ZERO'; dstAlpha: 'ONE' | 'ONE_MINUS_SRC_ALPHA' } {
  if (shader === 8) return { srcRgb: 'SRC_ALPHA', dstRgb: 'ONE_MINUS_SRC_ALPHA', srcAlpha: 'ONE', dstAlpha: 'ONE_MINUS_SRC_ALPHA' };
  if (shader === 21) return { srcRgb: 'ONE', dstRgb: 'ONE', srcAlpha: 'ONE', dstAlpha: 'ONE' };
  return { srcRgb: 'SRC_ALPHA', dstRgb: 'ONE', srcAlpha: 'ZERO', dstAlpha: 'ONE' };
}

/** 单个 burst 的可选扩展参数（兼容旧格式 [time, countRange]）。 */
export interface BurstSpec {
  time: number;
  count: number[];
  cycleCount?: number;
  repeatInterval?: number;
  probability?: number;
}

/** 把 burst 按 cycleCount 与 repeatInterval 展开为单个时长周期内按时间排序的触发点。 */
export function buildBurstCycleEvents(bursts: ReadonlyArray<BurstSpec>, maxPerBurst = 64): Array<{ time: number; count: number[]; probability: number }> {
  const out: Array<{ time: number; count: number[]; probability: number }> = [];
  for (const b of bursts) {
    const cycles = b.cycleCount && b.cycleCount > 0 ? Math.min(b.cycleCount, maxPerBurst) : 1;
    const interval = Math.max(0, b.repeatInterval ?? 0);
    for (let c = 0; c < cycles; c++) {
      out.push({ time: b.time + c * interval, count: b.count, probability: b.probability ?? 1 });
    }
  }
  return out.sort((a, b) => a.time - b.time);
}

export interface BurstCursor {
  cycle: number;
  index: number;
  started?: boolean;
}

/**
 * 纯函数推进 burst 游标并取出 (prevT, nowT] 窗口内应触发的条目。
 * - duration > 0 时按循环周期展开；跨周期（nowT 跳跃很大）时只发当前窗口内事件并推进游标，不补发历史积压。
 * - 非循环（duration <= 0）只触发一次表内事件后游标停在末尾。
 */
export function drainBurstEvents(
  cycleEvents: ReadonlyArray<{ time: number; count: number[]; probability: number }>,
  duration: number,
  prevT: number,
  nowT: number,
  cursor: BurstCursor,
  maxEvents = 200,
): Array<{ time: number; count: number[]; probability: number }> {
  const fired: Array<{ time: number; count: number[]; probability: number }> = [];
  if (!cycleEvents.length || nowT < prevT || (nowT === prevT && cursor.started)) return fired;
  const cyclic = duration > 0;
  const includeLeft = !cursor.started;
  cursor.started = true;
  let guard = 0;
  while (fired.length < maxEvents && guard++ < 5000) {
    const baseT = cyclic ? cursor.cycle * duration : 0;
    if (cursor.index >= cycleEvents.length) {
      if (!cyclic) break;
      cursor.cycle += 1;
      cursor.index = 0;
      continue;
    }
    const ev = cycleEvents[cursor.index];
    const absTime = baseT + ev.time;
    cursor.index += 1;
    if (absTime < prevT || (!includeLeft && absTime === prevT)) continue;
    if (absTime > nowT) {
      // 尚未到时间，退回游标等待下一帧
      cursor.index -= 1;
      break;
    }
    fired.push({ time: absTime, count: ev.count, probability: ev.probability });
  }
  return fired;
}

/** UVModule.frameOverTime（寿命 0..1 归一曲线）计算图集帧索引；frameMultiplier 为序列化 curve 乘数。 */
export function sampleSheetFrame(frameCurve: number[][], frameMultiplier: number, tilesX: number, tilesY: number, u: number, startFrame = 0): number {
  const total = Math.max(1, tilesX * tilesY);
  if (!frameCurve.length) return ((startFrame % total) + total) % total;
  const v = sampleSizeCurve(frameCurve, Math.max(0, Math.min(1, u)));
  const frame = Math.floor(startFrame + v * frameMultiplier * total);
  return ((frame % total) + total) % total;
}

/** 边（SingleSidedEdge，shape type=12）发射位置：沿局部 X 轴 [-halfLen, +halfLen] 均匀采样后绕 Z 旋转（角度制）。 */
export function edgeShapeOffset(halfLength: number, shapeScaleX: number, rotationDegZ: number, u: number): [number, number] {
  const localX = (u * 2 - 1) * halfLength * shapeScaleX;
  const rad = (rotationDegZ * Math.PI) / 180;
  const c = Math.cos(rad), s = Math.sin(rad);
  return [localX * c, localX * s];
}

/** Donut（shape type=17）发射位置在环平面的 2D 投影：管截面的径向分量改变环半径，法向分量垂直于环平面投影为 0。支持 X/Y 非均匀缩放。 */
export function donutShapeOffset(
  majorR: number,
  tubeR: number,
  shapeScaleX: number,
  angleU: number,
  radialU: number,
  crossU: number,
  shapeScaleY = shapeScaleX,
): [number, number] {
  const theta = angleU * Math.PI * 2;
  const crossAngle = crossU * Math.PI * 2;
  // radiusThickness=1 对应管截面体积采样 sqrt(radialU)
  const rTube = tubeR * Math.sqrt(Math.max(0, Math.min(1, radialU)));
  const ringR = majorR + rTube * Math.cos(crossAngle);
  return [shapeScaleX * ringR * Math.cos(theta), shapeScaleY * ringR * Math.sin(theta)];
}

// ============================================================================
// 完整 4×4 齐次坐标变换矩阵（列主序，与 WebGL / GLSL / Unity Matrix4x4 一致）
// ============================================================================

/** 返回 4×4 单位矩阵（列主序）。 */
export function mat4Identity(): number[] {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
}

/** 构造 4×4 平移矩阵（列主序）。 */
export function mat4Translation(x: number, y: number, z = 0): number[] {
  return [
    1, 0, 0, 0,
    0, 1, 0, 0,
    0, 0, 1, 0,
    x, y, z, 1,
  ];
}

/** 构造 4×4 缩放矩阵（列主序）。 */
export function mat4Scale(sx: number, sy: number, sz = 1): number[] {
  return [
    sx, 0, 0, 0,
    0, sy, 0, 0,
    0, 0, sz, 0,
    0, 0, 0, 1,
  ];
}

/** 标准列主序 4×4 矩阵乘法：C = A * B，C[col*4+row] = sum_k A[k*4+row] * B[col*4+k]。 */
export function mat4Multiply(a: readonly number[], b: readonly number[]): number[] {
  const out = new Array<number>(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4], b1 = b[col * 4 + 1], b2 = b[col * 4 + 2], b3 = b[col * 4 + 3];
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] = a[row] * b0 + a[4 + row] * b1 + a[8 + row] * b2 + a[12 + row] * b3;
    }
  }
  return out;
}

/** 按 Unity 欧拉旋转顺序 Z → X → Y 构造旋转矩阵 Ry * Rx * Rz（输入为弧度）。 */
export function mat4RotationZXY(rx: number, ry: number, rz: number): number[] {
  const cx = Math.cos(rx), sx = Math.sin(rx);
  const cy = Math.cos(ry), sy = Math.sin(ry);
  const cz = Math.cos(rz), sz = Math.sin(rz);
  const rzMat = [
    cz, sz, 0, 0,
    -sz, cz, 0, 0,
    0, 0, 1, 0,
    0, 0, 0, 1,
  ];
  const rxMat = [
    1, 0, 0, 0,
    0, cx, sx, 0,
    0, -sx, cx, 0,
    0, 0, 0, 1,
  ];
  const ryMat = [
    cy, 0, -sy, 0,
    0, 1, 0, 0,
    sy, 0, cy, 0,
    0, 0, 0, 1,
  ];
  return mat4Multiply(ryMat, mat4Multiply(rxMat, rzMat));
}

/** 构造严格顺序的 TRS 矩阵：T * (Ry * Rx * Rz) * S（先缩放再旋转最后平移，避免非均匀缩放旋转剪切）。 */
export function mat4TRS(
  t: readonly [number, number, number],
  rotZXY: readonly [number, number, number],
  s: readonly [number, number, number],
): number[] {
  return mat4Multiply(
    mat4Translation(t[0], t[1], t[2]),
    mat4Multiply(mat4RotationZXY(rotZXY[0], rotZXY[1], rotZXY[2]), mat4Scale(s[0], s[1], s[2])),
  );
}

/** 完整 4×4 矩阵余子式/伴随矩阵求逆；奇异矩阵（|det| < 1e-12）返回 null。 */
export function mat4Inverse(m: readonly number[]): number[] | null {
  const inv = new Array<number>(16);
  const m00 = m[0], m01 = m[1], m02 = m[2], m03 = m[3];
  const m10 = m[4], m11 = m[5], m12 = m[6], m13 = m[7];
  const m20 = m[8], m21 = m[9], m22 = m[10], m23 = m[11];
  const m30 = m[12], m31 = m[13], m32 = m[14], m33 = m[15];

  inv[0] = m11 * m22 * m33 - m11 * m23 * m32 - m21 * m12 * m33 + m21 * m13 * m32 + m31 * m12 * m23 - m31 * m13 * m22;
  inv[4] = -m10 * m22 * m33 + m10 * m23 * m32 + m20 * m12 * m33 - m20 * m13 * m32 - m30 * m12 * m23 + m30 * m13 * m22;
  inv[8] = m10 * m21 * m33 - m10 * m23 * m31 - m20 * m11 * m33 + m20 * m13 * m31 + m30 * m11 * m23 - m30 * m13 * m21;
  inv[12] = -m10 * m21 * m32 + m10 * m22 * m31 + m20 * m11 * m32 - m20 * m12 * m31 - m30 * m11 * m22 + m30 * m12 * m21;

  inv[1] = -m01 * m22 * m33 + m01 * m23 * m32 + m21 * m02 * m33 - m21 * m03 * m32 - m31 * m02 * m23 + m31 * m03 * m22;
  inv[5] = m00 * m22 * m33 - m00 * m23 * m32 - m20 * m02 * m33 + m20 * m03 * m32 + m30 * m02 * m23 - m30 * m03 * m22;
  inv[9] = -m00 * m21 * m33 + m00 * m23 * m31 + m20 * m01 * m33 - m20 * m03 * m31 - m30 * m01 * m23 + m30 * m03 * m21;
  inv[13] = m00 * m21 * m32 - m00 * m22 * m31 - m20 * m01 * m32 + m20 * m02 * m31 + m30 * m01 * m22 - m30 * m02 * m21;

  inv[2] = m01 * m12 * m33 - m01 * m13 * m32 - m11 * m02 * m33 + m11 * m03 * m32 + m31 * m02 * m13 - m31 * m03 * m12;
  inv[6] = -m00 * m12 * m33 + m00 * m13 * m32 + m10 * m02 * m33 - m10 * m03 * m32 - m30 * m02 * m13 + m30 * m03 * m12;
  inv[10] = m00 * m11 * m33 - m00 * m13 * m31 - m10 * m01 * m33 + m10 * m03 * m31 + m30 * m01 * m13 - m30 * m03 * m11;
  inv[14] = -m00 * m11 * m32 + m00 * m12 * m31 + m10 * m01 * m32 - m10 * m02 * m31 - m30 * m01 * m12 + m30 * m02 * m11;

  inv[3] = -m01 * m12 * m23 + m01 * m13 * m22 + m11 * m02 * m23 - m11 * m03 * m22 - m21 * m02 * m13 + m21 * m03 * m12;
  inv[7] = m00 * m12 * m23 - m00 * m13 * m22 - m10 * m02 * m23 + m10 * m03 * m22 + m20 * m02 * m13 - m20 * m03 * m12;
  inv[11] = -m00 * m11 * m23 + m00 * m13 * m21 + m10 * m01 * m23 - m10 * m03 * m21 - m20 * m01 * m13 + m20 * m03 * m11;
  inv[15] = m00 * m11 * m22 - m00 * m12 * m21 - m10 * m01 * m22 + m10 * m02 * m21 + m20 * m01 * m12 - m20 * m02 * m11;

  const det = m00 * inv[0] + m01 * inv[4] + m02 * inv[8] + m03 * inv[12];
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const invDet = 1 / det;
  for (let i = 0; i < 16; i++) inv[i] *= invDet;
  return outZeroNeg(inv);
}

function outZeroNeg(arr: number[]): number[] {
  for (let i = 0; i < arr.length; i++) if (arr[i] === 0) arr[i] = 0;
  return arr;
}

/** 齐次坐标点变换：若 w ≠ 0 且 w ≠ 1 则执行透视除法。 */
export function mat4TransformPoint(m: readonly number[], p: readonly [number, number, number]): [number, number, number] {
  const x = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12];
  const y = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13];
  const z = m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14];
  const w = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15];
  if (w !== 0 && w !== 1) return [x / w, y / w, z / w];
  return [x, y, z];
}

/** 正交 NDC 投影矩阵：把居中 CSS 像素坐标 [-viewW/2, viewW/2] × [-viewH/2, viewH/2] 映射到 NDC，Z 行置 0 防止 3D 旋转裁剪。 */
export function buildOrthoNdcMatrix(viewW: number, viewH: number): number[] {
  const sx = viewW > 0 ? 2 / viewW : 0;
  const sy = viewH > 0 ? 2 / viewH : 0;
  return [
    sx, 0, 0, 0,
    0, sy, 0, 0,
    0, 0, 0, 0,
    0, 0, 0, 1,
  ];
}

/** 对应 Coffee UIParticleUpdater.GetScaledMatrix 的 Local 模拟空间分支：inv(R) * inv(S)。 */
export function buildScaledMatrixLocal(
  rotZXY: readonly [number, number, number],
  lossyScale: readonly [number, number, number],
): number[] {
  const invR = mat4Inverse(mat4RotationZXY(rotZXY[0], rotZXY[1], rotZXY[2])) ?? mat4Identity();
  const invS = mat4Inverse(mat4Scale(lossyScale[0], lossyScale[1], lossyScale[2])) ?? mat4Identity();
  return mat4Multiply(invR, invS);
}

/** 合成单个粒子从局部网格空间到 WebGL NDC 的完整 MVP 矩阵：P_ortho * M_parent(T*R*S) * M_group * M_local(T*R*S*T(-pivot))。 */
export function composeParticleMvpMatrix(params: {
  viewW: number;
  viewH: number;
  parentOffset: readonly [number, number];
  parentScale: readonly [number, number];
  parentRotation?: readonly [number, number, number];
  anchor: readonly [number, number];
  unit: number;
  particlePos: readonly [number, number];
  rotation: readonly [number, number, number];
  size: readonly [number, number, number];
  pivot?: readonly [number, number, number];
}): number[] {
  const scaleZ = Math.min(Math.abs(params.parentScale[0]), Math.abs(params.parentScale[1])) || 1;
  const parentRot = params.parentRotation ?? [0, 0, 0];
  const mParent = mat4TRS(
    [params.parentOffset[0], params.parentOffset[1], 0],
    parentRot,
    [params.parentScale[0], params.parentScale[1], scaleZ],
  );
  const mGroup = mat4Translation(params.anchor[0], params.anchor[1], 0);
  const mLocalBase = mat4TRS(
    [params.particlePos[0] * params.unit, params.particlePos[1] * params.unit, 0],
    params.rotation,
    [params.size[0] * params.unit, params.size[1] * params.unit, params.size[2] * params.unit],
  );
  const pivot = params.pivot;
  const mLocal = pivot && (pivot[0] !== 0 || pivot[1] !== 0 || pivot[2] !== 0)
    ? mat4Multiply(mLocalBase, mat4Translation(-pivot[0], -pivot[1], -pivot[2]))
    : mLocalBase;
  const mWorld = mat4Multiply(mat4Multiply(mParent, mGroup), mLocal);
  return mat4Multiply(buildOrthoNdcMatrix(params.viewW, params.viewH), mWorld);
}

/** 将局部点通过 MVP 矩阵投影回居中 CSS 像素坐标（与 GPU 顶点变换保持完全同一公式）。 */
export function projectCssPointFromMvp(
  mvp: readonly number[],
  localPoint: readonly [number, number, number],
  viewW: number,
  viewH: number,
): [number, number] {
  const ndc = mat4TransformPoint(mvp, localPoint);
  return [ndc[0] * (viewW / 2), ndc[1] * (viewH / 2)];
}
