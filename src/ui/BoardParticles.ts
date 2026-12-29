import data from '../../assets/arena-ui/particleData.json';
import uvData from '../../assets/arena-ui/uvData.json';
import prismData from '../../assets/arena-ui/prismData.json';
import { blendFactorNames, composeParticleMvpMatrix, donutShapeOffset, buildBurstCycleEvents, drainBurstEvents, edgeShapeOffset, planBirthSubParticles, projectCssPointFromMvp, sampleLinearChannels, sampleSheetFrame, sampleSizeCurve, sphereShapeOffset, type BurstCursor, type BurstSpec } from './particleMath';
import { UV_FRAGMENT_GLSL, UV_VERTEX_GLSL } from './uvShaderSource';

interface MaterialDef {
  tex: string; scale: number[]; offset: number[]; color: number[]; shader: number;
  shaderKind?: string;
  maskTex?: string; maskScale?: number[]; maskOffset?: number[];
  dissolveTex?: string; dissolveScale?: number[]; dissolveOffset?: number[];
  noiseTex?: string; noiseScale?: number[]; noiseOffset?: number[];
  params?: Record<string, number | number[]>;
  texSettings?: Record<string, { m_WrapU?: number; m_WrapV?: number; m_FilterMode?: number } | null>;
}

interface BurstJsonObj { time?: number; countRange?: number[]; cycleCount?: number; repeatInterval?: number; probability?: number }

interface SystemRaw {
  id: string; n: string; material: string; mesh: string; position: number[]; duration: number;
  delay: number[]; prewarm?: boolean; looping?: boolean; rate: number[]; bursts?: Array<Array<number | number[]> | BurstJsonObj>;
  life: number[]; size: number[]; size3D?: boolean; sizeY?: number[] | null; maxNumParticles?: number;
  shape: number; box: number[]; radius: number; thickness: number; donutRadius?: number;
  shapeScale?: number[]; shapePosition?: number[]; shapeRotation?: number[];
  velocity: number[][]; rotation: unknown; spin: unknown; colors: number[][];
  gradient?: Array<[number[][], number[][]]>; sizeKeys: number[][]; frame: number[]; tiles: number; tilesY?: number;
  sub: string[]; sortOrder?: number; emitEnabled?: boolean;
  uv?: { enabled?: boolean; tilesX?: number; tilesY?: number; startFrame?: number[]; frameOverTime?: number[][]; scalar?: number; cycles?: number };
  customData?: { enabled: boolean; v0x?: number[]; v0y?: number[]; v0z?: number[]; v0wCurve?: number[][]; v0wScalar?: number };
}

interface GroupRaw { n: string; ending: boolean; anchor: number[]; unit: number; systems: SystemRaw[] }

interface NormSystem {
  raw: SystemRaw; id: string; material: string; mesh: string; position: number[]; duration: number;
  delay: number[]; prewarm: boolean; looping: boolean; rate: number[]; burstSpecs: BurstSpec[]; burstEvents: Array<{ time: number; count: number[]; probability: number }>;
  life: number[]; size: number[]; size3D: boolean; sizeY: number[]; maxNumParticles: number;
  shape: number; box: number[]; radius: number; thickness: number; donutRadius: number;
  shapeScale: number[]; shapePosition: number[]; shapeRotation: number[];
  velocity: number[][]; rotationRanges: number[][]; spinRanges: number[][]; colors: number[][];
  gradient: Array<[number[][], number[][]]>; sizeKeys: number[][]; frameRange: number[]; tilesX: number; tilesY: number;
  frameOverTime: number[][]; frameMultiplier: number; uvCycles: number; sub: string[]; sortOrder: number; emitEnabled: boolean;
  cd: { enabled: boolean; v0x: number[]; v0y: number[]; v0z: number[]; v0wCurve: number[][]; v0wScalar: number };
}

interface NormGroup { n: string; ending: boolean; anchor: number[]; unit: number; systems: NormSystem[]; rawSystems: SystemRaw[] }

// 速度单位为每秒纹理周期，角速度为弧度每秒，分色偏移以局部 UV 为单位。
export interface MaterialMotion {
  scroll?: [number, number];
  angularSpeed?: number;
  repeat?: boolean;
  dispersion?: [number, number];
}
type Motions = Readonly<Record<string, MaterialMotion>>;

const pick = (a: number[]) => (a && a.length > 1 ? a[0] + Math.random() * (a[1] - a[0]) : a && a.length ? a[0] : 0);
const mix = (a: number[], b: number[], f: number) => a.map((v, i) => v + (b[i] - v) * f);
const rangeArr = (r: unknown): number[] => Array.isArray(r) ? (r as number[]).map(Number) : [Number(r) || 0];

function to3Ranges(rot: unknown): number[][] {
  if (Array.isArray(rot)) {
    if (rot.length >= 3 && Array.isArray(rot[0])) return [rangeArr(rot[0]), rangeArr(rot[1]), rangeArr(rot[2])];
    if (rot.length >= 3 && typeof rot[0] === 'number') return [[Number(rot[0])], [Number(rot[1])], [Number(rot[2])]];
    if (rot.length >= 1) { const r = rangeArr(rot[0]); return [[0], [0], r]; }
  }
  if (typeof rot === 'number') return [[0], [0], [rot]];
  return [[0], [0], [0]];
}

function normalizeSystem(s: SystemRaw): NormSystem {
  const uv = s.uv;
  const tilesX = uv?.enabled ? (uv.tilesX ?? s.tiles ?? 1) : (s.tiles || 1);
  const tilesY = uv?.enabled ? (uv.tilesY ?? s.tilesY ?? tilesX) : (s.tilesY || tilesX);
  const bursts: BurstSpec[] = [];
  for (const b of s.bursts ?? []) {
    if (Array.isArray(b)) {
      bursts.push({ time: Number(b[0] ?? 0), count: Array.isArray(b[1]) ? (b[1] as number[]) : [Number(b[1] ?? 1)], cycleCount: Number(b[2] ?? 1), repeatInterval: Number(b[3] ?? 0.01), probability: Number(b[4] ?? 1) });
    } else if (b && typeof b === 'object') {
      bursts.push({ time: Number(b.time ?? 0), count: b.countRange ?? [1], cycleCount: b.cycleCount ?? 1, repeatInterval: b.repeatInterval ?? 0.01, probability: b.probability ?? 1 });
    }
  }
  // 仅保留数量上限大于 0 的有效 burst（避免 0 数量残留 burst 干扰）
  const validBursts = bursts.filter((b) => (b.count.length > 1 ? Math.max(b.count[0], b.count[1]) : (b.count[0] ?? 0)) > 0);
  const cd = s.customData;
  return {
    raw: s, id: String(s.id), material: s.material, mesh: s.mesh || 'defaultQuad', position: s.position ?? [0, 0, 0],
    duration: s.duration || 0, delay: rangeArr(s.delay), prewarm: !!s.prewarm, looping: s.looping !== false,
    rate: rangeArr(s.rate), burstSpecs: validBursts, burstEvents: buildBurstCycleEvents(validBursts),
    life: rangeArr(s.life).map((v) => Math.max(0.001, v)), size: rangeArr(s.size),
    size3D: !!s.size3D && !!s.sizeY?.length, sizeY: s.sizeY ? rangeArr(s.sizeY) : rangeArr(s.size),
    maxNumParticles: s.maxNumParticles && s.maxNumParticles > 0 ? s.maxNumParticles : 100000,
    shape: s.shape, box: s.box ?? [1, 1, 1], radius: s.radius ?? 1, thickness: s.thickness ?? 1,
    donutRadius: s.donutRadius ?? 0.2, shapeScale: s.shapeScale ?? [1, 1, 1],
    shapePosition: s.shapePosition ?? [0, 0], shapeRotation: s.shapeRotation ?? [0, 0, 0],
    velocity: s.velocity ?? [], rotationRanges: to3Ranges(s.rotation), spinRanges: to3Ranges(s.spin ?? []),
    colors: (s.colors?.length ? s.colors : [[1, 1, 1, 1]]), gradient: s.gradient ?? [], sizeKeys: s.sizeKeys ?? [],
    frameRange: uv?.enabled ? rangeArr(uv.startFrame ?? s.frame) : rangeArr(s.frame ?? [0]),
    tilesX, tilesY,
    frameOverTime: uv?.enabled && uv.frameOverTime?.length ? uv.frameOverTime : [],
    frameMultiplier: uv?.scalar ?? 1,
    uvCycles: uv?.cycles ?? 1,
    sub: s.sub ?? [], sortOrder: s.sortOrder ?? 0, emitEnabled: s.emitEnabled !== false,
    cd: {
      enabled: !!cd?.enabled,
      v0x: rangeArr(cd?.v0x ?? [0]), v0y: rangeArr(cd?.v0y ?? [0]), v0z: rangeArr(cd?.v0z ?? [0]),
      v0wCurve: cd?.v0wCurve ?? [], v0wScalar: cd?.v0wScalar ?? 1,
    },
  };
}

function normalizeGroup(g: GroupRaw): NormGroup {
  const systems = (g.systems ?? []).map(normalizeSystem);
  return { n: g.n, ending: g.ending, anchor: g.anchor, unit: g.unit, systems, rawSystems: systems.map((s) => s.raw) };
}

const defaultQuad = {
  vertices: [[-0.5, -0.5, 0, 0, 0], [0.5, -0.5, 0, 1, 0], [0.5, 0.5, 0, 1, 1], [-0.5, 0.5, 0, 0, 1]],
  indices: [0, 1, 2, 0, 2, 3],
};

function shapeOffset(q: NormSystem): [number, number] {
  const sx = q.shapeScale[0] ?? 1, sy = q.shapeScale[1] ?? 1;
  let ox = 0, oy = 0;
  if (q.shape === 5) {
    ox = (Math.random() - 0.5) * (q.box[0] ?? 1) * sx;
    oy = (Math.random() - 0.5) * (q.box[1] ?? 1) * sy;
  } else if (q.shape === 0) {
    const [px, py] = sphereShapeOffset(q.radius, q.thickness, Math.random(), Math.random(), Math.random());
    ox = px; oy = py;
  } else if (q.shape === 12) {
    const [px, py] = edgeShapeOffset(q.radius, 1, q.shapeRotation[2] ?? 0, Math.random());
    ox = px * sx; oy = py * sy;
  } else if (q.shape === 17) {
    const [px, py] = donutShapeOffset(q.radius, q.donutRadius, q.shapeScale[0] ?? 1, Math.random(), Math.random(), Math.random(), q.shapeScale[1] ?? q.shapeScale[0] ?? 1);
    ox = px; oy = py;
  }
  // 对 box/sphere 若设置了形状旋转也一并应用（现有花瓣/烟花 shapeRotation 为 0 或缺省，不受影响）
  const rzDeg = q.shape !== 12 ? (q.shapeRotation[2] ?? 0) : 0;
  if (rzDeg) {
    const rad = (rzDeg * Math.PI) / 180;
    const c = Math.cos(rad), s = Math.sin(rad);
    const rx = ox * c - oy * s, ry = ox * s + oy * c;
    ox = rx; oy = ry;
  }
  return [ox + (q.shapePosition[0] ?? 0), oy + (q.shapePosition[1] ?? 0)];
}

let nextParticleUid = 1;

function makeParticle(g: NormGroup, q: NormSystem, birth: number, origin: number[]) {
  const [sx, sy] = shapeOffset(q);
  const position = [origin[0] + sx, origin[1] + sy];
  const velocity = q.velocity.map(pick);
  const color = mix(q.colors[0], q.colors.at(-1)!, Math.random());
  const rotation = q.rotationRanges.map(pick), spin = q.spinRanges.map(pick);
  const startF = pick(q.frameRange);
  const frame = Math.floor(startF * q.tilesX * q.tilesY);
  const size = pick(q.size), sizeY = q.size3D ? pick(q.sizeY) : size;
  const cd = q.cd.enabled ? [pick(q.cd.v0x), pick(q.cd.v0y), pick(q.cd.v0z)] : [0, 0, 0];
  return { q, g, uid: nextParticleUid++, birth, origin, position, velocity, color, rotation, spin, random: Math.random(), frame, size, sizeY, life: pick(q.life), cd };
}
type Particle = ReturnType<typeof makeParticle>;

export interface LocalParticleConfig {
  groups: GroupRaw[];
  materials: Record<string, MaterialDef>;
  meshes?: Record<string, { vertices: number[][]; indices: number[] }>;
  /** 画布 CSS 宽度对应的参考设计像素宽度（用于把棱镜参考像素偏移映射到实际 DOM 尺寸）。 */
  designWidthPx: number;
  /** 画布 CSS 高度对应的参考设计像素高度（缺省时回退到 designWidthPx，兼容正方形宿主）。 */
  designHeightPx?: number;
  motions?: Motions;
}

/** 从已核验的 prismData.json 构造头像棱镜配置（仅含 4 个真实发射子系统，排除 shellSystem 壳 PS）。 */
export function getPrismParticleConfig(): LocalParticleConfig {
  const [designWidthPx, designHeightPx] = prismData.group.hostRectInPrefabUnits.size;
  return {
    groups: [
      {
        n: prismData.group.n,
        ending: false,
        anchor: prismData.group.anchor,
        unit: prismData.group.unit,
        systems: prismData.systems as unknown as SystemRaw[],
      },
    ],
    materials: prismData.materials as unknown as Record<string, MaterialDef>,
    meshes: prismData.meshes as unknown as Record<string, { vertices: number[][]; indices: number[] }>,
    designWidthPx,
    designHeightPx,
  };
}

/** 在顶栏头像棱镜容器内挂载棱镜粒子渲染器，由调用方按真实用户状态与页面生命周期控制启停。 */
export function startPortraitPrism(host: HTMLElement): () => void {
  return startLocalParticleEffect(host, getPrismParticleConfig());
}

/** 地图背景板粒子（保留花瓣、星空、烟花，并合入当前 normal/ending 板对应的 UV sawall 特效）。 */
export function startBoardParticles(host: HTMLElement, ending: boolean, motions: Motions = {}): () => void {
  const groups: GroupRaw[] = [
    ...(data.groups as unknown as GroupRaw[]).filter((g) => g.ending === ending),
    ...(uvData.groups as unknown as GroupRaw[]).filter((g) => g.ending === ending),
  ];
  const materials = {
    ...(data.materials as unknown as Record<string, MaterialDef>),
    ...(uvData.materials as unknown as Record<string, MaterialDef>),
  };
  const meshes = { ...(data.meshes as Record<string, { vertices: number[][]; indices: number[] }>), ...(uvData.meshes as Record<string, { vertices: number[][]; indices: number[] }>) };
  return startManagedRenderer(host, { groups, materials, meshes, designWidthPx: 0, motions }, 'board');
}

/** 在局部宿主 DOM 元素内挂载独立粒子特效（如顶栏头像棱镜），随宿主移动/缩放，不污染背景板粒子。 */
export function startLocalParticleEffect(host: HTMLElement, config: LocalParticleConfig): () => void {
  return startManagedRenderer(host, config, 'local');
}

function startManagedRenderer(host: HTMLElement, config: LocalParticleConfig, mode: 'board' | 'local'): () => void {
  let stopped = false;
  let release = () => {};
  const mount = () => {
    release = createRenderer(host, config, mode, () => {
      if (stopped) return;
      release();
      if (host.isConnected) mount();
    });
  };
  mount();
  return () => { stopped = true; release(); };
}

function createRenderer(host: HTMLElement, config: LocalParticleConfig, mode: 'board' | 'local', recover: () => void): () => void {
  const noop = () => {};
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return noop;
  const canvas = document.createElement('canvas');
  canvas.className = mode === 'board' ? 'board-particles' : 'local-particles';
  canvas.setAttribute('aria-hidden', 'true');
  // 默认与正式运行保持一致；隔离验证脚本可预置 window.__particleDebug=true 以支持帧外 readPixels 像素核验。
  const debugReadback = !!(window as unknown as { __particleDebug?: boolean }).__particleDebug;
  const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true, antialias: true, preserveDrawingBuffer: debugReadback });
  if (!gl) return noop;
  const initialProgram = gl.createProgram();
  if (!initialProgram) return noop;

  const cleanupGl = () => {
    const ext = gl.getExtension('WEBGL_lose_context');
    ext?.loseContext();
    canvas.remove();
  };

  try {
    const materials = config.materials;
    const hasBlendAll = config.groups.some((g) => g.systems.some((s) => materials[s.material]?.shaderKind === 'blendAll'));

    const compileShader = (target: WebGLProgram, kind: number, src: string) => {
      const sh = gl!.createShader(kind)!;
      gl!.shaderSource(sh, src);
      gl!.compileShader(sh);
      if (!gl!.getShaderParameter(sh, gl!.COMPILE_STATUS)) {
        const reason = gl!.getShaderInfoLog(sh);
        gl!.deleteShader(sh);
        throw Error(reason || '粒子着色器编译失败');
      }
      gl!.attachShader(target, sh);
      gl!.deleteShader(sh);
    };

    const mainVsSrc = `
      attribute vec3 point;
      attribute vec2 uv;
      uniform mat4 uMvp;
      varying vec2 tex;
      void main(){
        gl_Position = uMvp * vec4(point, 1.0);
        tex = uv;
      }`;
    let usedInitial = false;
    const makeProgram = (vsSrc: string, fsSrc: string): WebGLProgram => {
      const p = !usedInitial ? (usedInitial = true, initialProgram) : gl!.createProgram()!;
      compileShader(p, gl!.VERTEX_SHADER, vsSrc);
      compileShader(p, gl!.FRAGMENT_SHADER, fsSrc);
      // 固定 attribute 位置，两个 program 切换时无需重设 pointer 位置
      gl!.bindAttribLocation(p, 0, 'point');
      gl!.bindAttribLocation(p, 1, 'uv');
      gl!.linkProgram(p);
      if (!gl!.getProgramParameter(p, gl!.LINK_STATUS)) throw Error(gl!.getProgramInfoLog(p) || '粒子程序链接失败');
      return p;
    };

    // 标准片元：支持原 UV tile、MaterialMotion（UV 滚动/旋转/色散）及 UIAdditive 预乘输出开关。
    const mainProgram = makeProgram(mainVsSrc, `
      #ifdef GL_FRAGMENT_PRECISION_HIGH
      precision highp float;
      #else
      precision mediump float;
      #endif
      uniform sampler2D img;
      uniform vec4 color;
      varying vec2 tex;
      uniform vec4 tile, motion;
      uniform vec3 splitUV;
      uniform float premult;
      vec4 sampleAt(vec2 p){
        if(splitUV.z>0.5)p=fract(p);
        return texture2D(img,p*tile.xy+tile.zw);
      }
      void main(){
        vec2 p=mat2(motion.z,motion.w,-motion.w,motion.z)*(tex-0.5)+0.5+motion.xy;
        vec4 base=sampleAt(p);
        if(dot(splitUV.xy,splitUV.xy)>0.){
          base.r=sampleAt(p+splitUV.xy).r;
          base.b=sampleAt(p-splitUV.xy).b;
        }
        vec4 outc=base*color;
        gl_FragColor = premult>0.5 ? vec4(outc.rgb*outc.a, outc.a) : outc;
      }`);
    const uvProgram: WebGLProgram | null = hasBlendAll ? makeProgram(UV_VERTEX_GLSL, UV_FRAGMENT_GLSL) : null;

    const locFor = (prog: WebGLProgram, n: string) => gl.getUniformLocation(prog, n);
    const uMain = {
      uMvp: locFor(mainProgram, 'uMvp'), tile: locFor(mainProgram, 'tile'),
      color: locFor(mainProgram, 'color'), motion: locFor(mainProgram, 'motion'),
      splitUV: locFor(mainProgram, 'splitUV'), premult: locFor(mainProgram, 'premult'), img: locFor(mainProgram, 'img'),
    };
    const uUv = uvProgram ? {
      uMvp: locFor(uvProgram, 'uMvp'),
      uParticleColor: locFor(uvProgram, 'uParticleColor'), uCustom0: locFor(uvProgram, 'uCustom0'), uCustom1X: locFor(uvProgram, 'uCustom1X'),
      uMainTex: locFor(uvProgram, 'uMainTex'), uMaskTex: locFor(uvProgram, 'uMaskTex'), uDissolveTex: locFor(uvProgram, 'uDissolveTex'), uNoiseTex: locFor(uvProgram, 'uNoiseTex'),
      uTime: locFor(uvProgram, 'uTime'), uFogFactor: locFor(uvProgram, 'uFogFactor'), uFogColor: locFor(uvProgram, 'uFogColor'),
    } : null;

    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.enableVertexAttribArray(0);
    gl.enableVertexAttribArray(1);

    const textures = new Map<string, WebGLTexture>();
    const materialTextures = new Map<string, WebGLTexture>();
    const blendTextures = new Map<string, { main: WebGLTexture; mask: WebGLTexture; dissolve: WebGLTexture; noise: WebGLTexture }>();
    const buffers = new Map<string, { vertex: WebGLBuffer; index: WebGLBuffer; count: number }>();
    const meshesMap: Record<string, { vertices: number[][]; indices: number[] }> = { ...(config.meshes ?? {}), defaultQuad };

    const wrapOf = (texName: string) => {
      const ts = Object.values(materials).map((m) => m.texSettings?.[texName]).find(Boolean) as { m_WrapU?: number; m_WrapV?: number } | undefined;
      return { u: ts?.m_WrapU === 0 ? gl.REPEAT : gl.CLAMP_TO_EDGE, v: ts?.m_WrapV === 0 ? gl.REPEAT : gl.CLAMP_TO_EDGE };
    };
    const loadSingleTex = (texName: string, allowRepeat: boolean): WebGLTexture => {
      const wr = allowRepeat ? wrapOf(texName) : { u: gl.CLAMP_TO_EDGE, v: gl.CLAMP_TO_EDGE };
      const cacheKey = `${texName}:${wr.u}:${wr.v}`;
      const cached = textures.get(cacheKey);
      if (cached) return cached;
      const handle = gl.createTexture()!;
      textures.set(cacheKey, handle);
      gl.bindTexture(gl.TEXTURE_2D, handle);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      for (const [dir, val] of [[gl.TEXTURE_WRAP_S, wr.u], [gl.TEXTURE_WRAP_T, wr.v]] as Array<[number, number]>) gl.texParameteri(gl.TEXTURE_2D, dir, val);
      // 贴图下载完成前先放 1×1 透明像素，避免未初始化黑块。
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
      const image = new Image();
      image.onload = () => {
        if (disposed || invalidated) return;
        gl.bindTexture(gl.TEXTURE_2D, handle);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      };
      image.onerror = () => { if (!disposed) console.error('粒子纹理无法加载', texName); };
      image.src = new URL(`../../assets/arena-ui/${texName}.png`, import.meta.url).href;
      return handle;
    };

    const groups: NormGroup[] = config.groups.map(normalizeGroup);
    const active: Particle[] = [];
    const MAX_ACTIVE = 2000;
    let disposed = false, invalidated = false, raf = 0;
    let simTime = 0, lastNow: number | null = null;

    // Birth 子发射器按父粒子实际生成位置递归展开（保留原有规则）。
    function emitBirthSubs(g: NormGroup, parentQ: NormSystem, parentBirth: number, parentOrigin: number[]) {
      if (active.length >= MAX_ACTIVE) return;
      // 现有 particleData 中的 Birth 父系统 bursts 均为 [time, countRange] 数组元组（prism/uv 组无子发射器）
      const birthSystems = g.rawSystems as unknown as Array<{ id: string; sub: string[]; bursts: Array<Array<number | number[]>>; delay: number[]; position: number[] }>;
      const parentBirthQ = parentQ.raw as unknown as { id: string; sub: string[]; bursts: Array<Array<number | number[]>>; delay: number[]; position: number[] };
      const plan = planBirthSubParticles(birthSystems, parentBirthQ, parentBirth, parentOrigin, pick, MAX_ACTIVE - active.length);
      for (const item of plan) {
        if (active.length >= MAX_ACTIVE) break;
        const nq = g.systems.find((q) => q.id === item.q.id);
        if (!nq) continue;
        active.push(makeParticle(g, nq, item.birth, item.origin));
      }
    }

    const subIds = new Set<string>();
    for (const g of groups) for (const q of g.systems) for (const id of q.sub) subIds.add(id);

    const emitters = groups.flatMap((g) => g.systems.filter((q) => !subIds.has(q.id) && q.emitEnabled && (q.rate[0] > 0 || q.burstEvents.length > 0)).map((q) => ({
      g,
      q,
      next: pick(q.delay) - (q.prewarm ? q.duration : 0),
      burstOrigin: pick(q.delay),
      burstCursor: { cycle: 0, index: 0 } as BurstCursor,
      prevT: 0,
    })));

    const dispose = () => {
      if (disposed) return;
      disposed = true;
      canvas.removeEventListener('webglcontextlost', lost);
      canvas.removeEventListener('webglcontextrestored', recover);
      document.removeEventListener('visibilitychange', visibility);
      cancelAnimationFrame(raf);
      active.length = 0;
      blendTextures.clear();
      materialTextures.clear();
      if (invalidated) { canvas.remove(); return; }
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.useProgram(null);
      for (const tex of textures.values()) gl.deleteTexture(tex);
      textures.clear();
      for (const b of buffers.values()) { gl.deleteBuffer(b.vertex); gl.deleteBuffer(b.index); }
      buffers.clear();
      gl.deleteProgram(mainProgram);
      if (uvProgram) gl.deleteProgram(uvProgram);
      cleanupGl();
    };

    const lost = (event: Event) => {
      event.preventDefault();
      invalidated = true;
      canvas.dataset.contextLost = '1';
      cancelAnimationFrame(raf);
    };
    const visibility = () => {
      cancelAnimationFrame(raf);
      lastNow = null;
      if (!disposed && !document.hidden && !gl.isContextLost()) raf = requestAnimationFrame(render);
    };

    // 初始化材质纹理与网格缓冲（直接保存 loadSingleTex 返回句柄，避免 wrap 键不一致导致绑定 undefined）
    for (const g of groups) for (const q of g.systems) {
      const mat = materials[q.material];
      if (!mat) continue;
      if (mat.shaderKind === 'blendAll') {
        if (!blendTextures.has(q.material)) {
          blendTextures.set(q.material, {
            main: loadSingleTex(mat.tex, true),
            mask: loadSingleTex(mat.maskTex ?? mat.tex, true),
            dissolve: loadSingleTex(mat.dissolveTex ?? mat.tex, true),
            noise: loadSingleTex(mat.noiseTex ?? mat.tex, true),
          });
        }
      } else if (mat.tex && !materialTextures.has(q.material)) {
        materialTextures.set(q.material, loadSingleTex(mat.tex, false));
      }
      if (!buffers.has(q.mesh)) {
        const mesh = meshesMap[q.mesh] ?? defaultQuad;
        const vertex = gl.createBuffer()!, index = gl.createBuffer()!;
        gl.bindBuffer(gl.ARRAY_BUFFER, vertex);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(mesh.vertices.flat()), gl.STATIC_DRAW);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(mesh.indices), gl.STATIC_DRAW);
        buffers.set(q.mesh, { vertex, index, count: mesh.indices.length });
      }
    }

    canvas.addEventListener('webglcontextlost', lost);
    canvas.addEventListener('webglcontextrestored', recover);
    document.addEventListener('visibilitychange', visibility);
    if (mode === 'local') {
      canvas.style.position = 'absolute';
      canvas.style.left = '0';
      canvas.style.top = '0';
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.pointerEvents = 'none';
      canvas.style.transformOrigin = '0 0';
    }
    host.append(canvas);

    function render(now: number) {
      if (disposed || !gl || gl.isContextLost()) return;
      if (document.hidden) return;
      raf = requestAnimationFrame(render);
      if (!host.isConnected) { dispose(); return; }

      const rawDt = lastNow === null ? 0 : (now - lastNow) / 1000;
      lastNow = now;
      const dt = Math.max(0, Math.min(rawDt, 0.1));
      const prevSimTime = simTime;
      simTime += dt;
      const t = simTime;

      // 画布尺寸与变换：board 模式独立处理 X/Y 缩放与窗口宽高变化；local 模式跳过隐藏宿主并独立计算 X/Y 比例。
      let cw = 1, ch = 1, scaleX = 1, scaleY = 1;
      const rect = host.getBoundingClientRect();
      const w = window.innerWidth, h = window.innerHeight;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (mode === 'board') {
        const zoomX = host.offsetWidth > 0 ? rect.width / host.offsetWidth : 0;
        const zoomY = host.offsetHeight > 0 ? rect.height / host.offsetHeight : 0;
        if (zoomX <= 0 || zoomY <= 0 || !Number.isFinite(zoomX) || !Number.isFinite(zoomY)) return;
        scaleX = zoomX; scaleY = zoomY;
        cw = w; ch = h;
        const bw = Math.max(1, Math.round(w * dpr)), bh = Math.max(1, Math.round(h * dpr));
        if (canvas.width !== bw || canvas.height !== bh || canvas.style.width !== w + 'px' || canvas.style.height !== h + 'px') {
          canvas.width = bw; canvas.height = bh;
          canvas.style.width = w + 'px'; canvas.style.height = h + 'px';
        }
        canvas.style.transform = `translate(${-rect.left / zoomX}px,${-rect.top / zoomY}px) scale(${1 / zoomX},${1 / zoomY})`;
      } else {
        if (rect.width <= 0 || rect.height <= 0) return;
        cw = Math.max(1, rect.width);
        ch = Math.max(1, rect.height);
        const bw = Math.max(1, Math.round(cw * dpr)), bh = Math.max(1, Math.round(ch * dpr));
        if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
        scaleX = cw / (config.designWidthPx || cw);
        scaleY = ch / (config.designHeightPx || config.designWidthPx || ch);
      }
      const viewW = mode === 'board' ? w : cw;
      const viewH = mode === 'board' ? h : ch;
      const parentOffset: [number, number] = mode === 'board'
        ? [rect.left + rect.width / 2 - w / 2, h / 2 - rect.top - rect.height / 2]
        : [0, 0];
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);

      // 发射（rate 保留原有步进方式；新增 burst 周期调度与 maxNumParticles 上限）
      const aliveBySys = new Map<string, number>();
      for (const p of active) aliveBySys.set(p.q.id, (aliveBySys.get(p.q.id) ?? 0) + 1);
      const canSpawn = (q: NormSystem) => (aliveBySys.get(q.id) ?? 0) < q.maxNumParticles && active.length < MAX_ACTIVE;

      for (const e of emitters) {
        // rate 发射：保持原有行为（仅在 rate>0 时运行）
        if (e.q.rate[0] > 0) {
          const initRate = pick(e.q.rate);
          if (initRate > 0) {
            if (e.q.duration > 0 && e.next < t - e.q.duration) e.next += Math.floor((t - e.q.duration - e.next) / (1 / initRate)) * (1 / initRate);
            let guard = 0;
            while (e.next <= t && guard++ < 100) {
              const birth = e.next;
              if (canSpawn(e.q)) {
                const p = makeParticle(e.g, e.q, birth, e.q.position);
                active.push(p);
                aliveBySys.set(e.q.id, (aliveBySys.get(e.q.id) ?? 0) + 1);
                emitBirthSubs(e.g, e.q, birth, p.position);
              }
              const rate = pick(e.q.rate);
              if (rate <= 0) { e.next = t + Math.max(1, e.q.duration); break; }
              e.next += 1 / rate;
            }
          }
        }
        // burst 发射（含 rate=0 纯 burst 系统）：按寿命周期表触发
        if (e.q.burstEvents.length) {
          const events = drainBurstEvents(e.q.burstEvents, e.q.looping ? e.q.duration : 0, prevSimTime - e.burstOrigin, t - e.burstOrigin, e.burstCursor);
          for (const ev of events) {
            if (ev.probability < 1 && Math.random() > ev.probability) continue;
            const cnt = Math.max(0, Math.round(pick(ev.count)));
            for (let j = 0; j < cnt && canSpawn(e.q); j++) {
              const birth = e.burstOrigin + ev.time;
              const p = makeParticle(e.g, e.q, birth, e.q.position);
              active.push(p);
              aliveBySys.set(e.q.id, (aliveBySys.get(e.q.id) ?? 0) + 1);
              emitBirthSubs(e.g, e.q, birth, p.position);
            }
          }
        }
      }

      // 原地剔除死亡粒子（正序保持出生顺序）
      let write = 0;
      for (let i = 0; i < active.length; i++) {
        const p = active[i];
        if (t - p.birth < p.life) active[write++] = p;
      }
      active.length = write;

      // 收集可见粒子并按排序顺序（相同 sortOrder 稳定保持出生顺序）绘制
      const visibleList = active.filter((p) => {
        const age = t - p.birth;
        if (age < 0) return false;
        const u = Math.max(0, Math.min(1, age / p.life));
        const sz = p.size * p.g.unit * (p.q.sizeKeys.length ? sampleSizeCurve(p.q.sizeKeys, u) : 1);
        return sz > 0;
      });
      if (visibleList.some((p) => p.q.sortOrder !== 0)) visibleList.sort((a, b) => a.q.sortOrder - b.q.sortOrder);

      let visible = 0, uvVisible = 0;
      const uvDebugList: Array<{ uid: number; birth: number; sx: number; sy: number; size: number; alpha: number }> = [];
      for (const p of visibleList) {
        const age = t - p.birth;
        const { q, g } = p, u = Math.max(0, Math.min(1, age / p.life));
        const mat = materials[q.material];
        if (!mat) continue;
        const szCurve = q.sizeKeys.length ? sampleSizeCurve(q.sizeKeys, u) : 1;
        const localSizeX = p.size * szCurve;
        const localSizeY = p.sizeY * szCurve;
        const localSizeZ = p.size * szCurve;
        if (localSizeX <= 0) continue;
        const px = p.position[0] + age * (p.velocity[0] ?? 0);
        const py = p.position[1] + age * (p.velocity[1] ?? 0);
        const rot: [number, number, number] = [
          p.rotation[0] + age * (p.spin[0] ?? 0),
          p.rotation[1] + age * (p.spin[1] ?? 0),
          p.rotation[2] + age * (p.spin[2] ?? 0),
        ];
        const mvp = composeParticleMvpMatrix({
          viewW,
          viewH,
          parentOffset,
          parentScale: [scaleX, scaleY],
          anchor: [g.anchor[0], g.anchor[1]],
          unit: g.unit,
          particlePos: [px, py],
          rotation: rot,
          size: [localSizeX, localSizeY, localSizeZ],
        });

        const isBlendAll = mat.shaderKind === 'blendAll' && uvProgram && uUv;
        const prog = isBlendAll ? uvProgram : mainProgram;

        if (isBlendAll && uUv) {
          // 粒子颜色 vColor = tint * startColor（材质 _Color 由片元 K_COLOR 乘入，不重复乘）；Custom1 = (v0x,v0y,v0z,curveW)，Custom2X=0（mode1 关闭）。
          const shade = (a: [number[][], number[][]]) => [...sampleLinearChannels(a[0], u), ...sampleLinearChannels(a[1], u)];
          const tint = q.gradient.length ? mix(shade(q.gradient[0]), shade(q.gradient.at(-1)!), p.random) : [1, 1, 1, 1];
          const pcol = tint.map((v, j) => v * p.color[j]);
          if (pcol[3] <= 0.0005) continue;
          const mesh = buffers.get(q.mesh);
          const bt = blendTextures.get(q.material);
          if (!mesh || !bt) continue;
          gl.useProgram(prog);
          const cdW = q.cd.v0wCurve.length ? sampleSizeCurve(q.cd.v0wCurve, u) * q.cd.v0wScalar : q.cd.v0wScalar;
          gl.uniform4f(uUv.uParticleColor, pcol[0], pcol[1], pcol[2], pcol[3]);
          gl.uniform4f(uUv.uCustom0, q.cd.enabled ? p.cd[0] : 0, q.cd.enabled ? p.cd[1] : 0, q.cd.enabled ? p.cd[2] : 0, q.cd.enabled ? cdW : 0);
          gl.uniform1f(uUv.uCustom1X, 0);
          gl.uniformMatrix4fv(uUv.uMvp, false, mvp);
          gl.uniform1f(uUv.uTime, t);
          gl.uniform1f(uUv.uFogFactor, 0.0);
          gl.uniform3f(uUv.uFogColor, 0, 0, 0);

          // 每次绘制绑定 4 个纹理单元（标准 program 也会占用 unit 0，故不做跨 program 缓存假设）
          gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, bt.main); gl.uniform1i(uUv.uMainTex, 0);
          gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, bt.mask); gl.uniform1i(uUv.uMaskTex, 1);
          gl.activeTexture(gl.TEXTURE2); gl.bindTexture(gl.TEXTURE_2D, bt.dissolve); gl.uniform1i(uUv.uDissolveTex, 2);
          gl.activeTexture(gl.TEXTURE3); gl.bindTexture(gl.TEXTURE_2D, bt.noise); gl.uniform1i(uUv.uNoiseTex, 3);
          gl.activeTexture(gl.TEXTURE0);
          gl.enable(gl.BLEND);
          // blend_all rtBlend0 = SrcAlpha(5)/OneMinusSrcAlpha(10)、rtSeparateBlend=False，非预乘输出
          gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
          gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vertex);
          gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
          gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.index);
          gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0);
          visible++;
          uvVisible++;
          if (debugReadback) {
            const [x, y] = projectCssPointFromMvp(mvp, [0, 0, 0], viewW, viewH);
            const sxCss = mode === 'board' ? x + w / 2 : rect.left + rect.width / 2 + x;
            const syCss = mode === 'board' ? h / 2 - y : rect.top + rect.height / 2 - y;
            uvDebugList.push({ uid: p.uid, birth: Math.round(p.birth * 1000) / 1000, sx: sxCss, sy: syCss, size: localSizeX * g.unit * scaleX, alpha: pcol[3] });
          }
          continue;
        }

        const mesh = buffers.get(q.mesh);
        const tex = materialTextures.get(q.material);
        if (!mesh || !tex) continue;
        const shade = (a: [number[][], number[][]]) => [...sampleLinearChannels(a[0], u), ...sampleLinearChannels(a[1], u)];
        const tint = q.gradient.length ? mix(shade(q.gradient[0]), shade(q.gradient.at(-1)!), p.random) : [1, 1, 1, 1];
        const rgba = tint.map((v, j) => v * p.color[j] * mat.color[j]);
        if (rgba[3] <= 0.0005) continue;

        gl.useProgram(mainProgram);
        gl.uniform4fv(uMain.color, rgba);
        gl.uniformMatrix4fv(uMain.uMvp, false, mvp);
        const m = config.motions?.[q.material];
        const theta = (m?.angularSpeed ?? 0) * t;
        const dx = (m?.scroll?.[0] ?? 0) * t, dy = (m?.scroll?.[1] ?? 0) * t;
        gl.uniform4f(uMain.motion, m?.repeat ? dx % 1 : dx, m?.repeat ? dy % 1 : dy, Math.cos(theta), Math.sin(theta));
        gl.uniform3f(uMain.splitUV, m?.dispersion?.[0] ?? 0, m?.dispersion?.[1] ?? 0, m?.repeat ? 1 : 0);
        gl.uniform1f(uMain.premult, mat.shader === 21 ? 1 : 0);

        // UV 序列帧：若有 frameOverTime 曲线按寿命推进，否则保持出生帧（与原行为一致）
        const curFrame = q.frameOverTime.length
          ? sampleSheetFrame(q.frameOverTime, q.frameMultiplier * q.uvCycles, q.tilesX, q.tilesY, u, 0)
          : p.frame;
        const fx = ((curFrame % q.tilesX) + q.tilesX) % q.tilesX;
        const fy = Math.floor(curFrame / q.tilesX);
        gl.uniform4f(uMain.tile, mat.scale[0] / q.tilesX, mat.scale[1] / q.tilesY, fx / q.tilesX + mat.offset[0], 1 - (fy + 1) / q.tilesY + mat.offset[1]);

        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(uMain.img, 0);
        gl.enable(gl.BLEND);
        if (mat.shader === 21) {
          // UI Extensions/UIAdditive 预乘 One/One（与 rtBlend0 和片元 out.rgb=c.a*c.rgb 一致）
          gl.blendFuncSeparate(gl.ONE, gl.ONE, gl.ONE, gl.ONE);
        } else {
          const bf = blendFactorNames(mat.shader);
          gl.blendFuncSeparate(gl[bf.srcRgb], gl[bf.dstRgb], gl[bf.srcAlpha], gl[bf.dstAlpha]);
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, mesh.vertex);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 20, 0);
        gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 20, 12);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, mesh.index);
        gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0);
        visible++;
      }
      canvas.dataset.draws = String(visible);
      canvas.dataset.uvDraws = String(uvVisible);
      if (debugReadback) (canvas as unknown as { __uvDrawList?: unknown }).__uvDrawList = uvDebugList;
      canvas.dataset.particles = String(active.length);
    }
    raf = requestAnimationFrame(render);
    return dispose;
  } catch (err) {
    console.warn('粒子渲染初始化失败', err);
    cleanupGl();
    return noop;
  }
}
