// An anonymous duet only. Inputs and outputs use final screen axes (x right, y down).
// Positive uniform scale acts on already screen-oriented offsets from EACH actor's own pivot.
export type Rect = Readonly<{left: number; top: number; right: number; bottom: number}>;
export type Point = Readonly<{x: number; y: number}>;
export type Actor = Readonly<{
  local: Rect; wantedPivot: Point; wantedScale: number; minScale?: number;
}>;
export type Input = Readonly<{
  frame: Rect; gap: number; cameraFocus: 'left' | 'right'; left: Actor; right: Actor;
}>;
export type Floor = 'met' | 'below' | 'unassessed';
export type Pose = Readonly<{pivot: Point; scale: number; box: Rect; floor: Floor}>;
export type Result =
  | Readonly<{kind: 'safe'; left: Pose; right: Pose; quality: 'floors-met' | 'insufficient' | 'unassessed';
              lens: 'requested' | 'adjusted'}>
  | Readonly<{kind: 'unavailable'; reason: 'invalid-input' | 'no-space' | 'numeric-range'}>;

type V = [number, number];
type F = (v: V) => number;
const finite = Number.isFinite;
const positive = (x: number) => finite(x) && x > 0;
const clamp = (x: number, a: number, b: number) => Math.min(Math.max(x, a), b);
const width = (r: Rect) => r.right - r.left;
const height = (r: Rect) => r.bottom - r.top;
function validRect(r: Rect) {
  return !!r && [r.left, r.top, r.right, r.bottom].every(finite) && positive(width(r)) && positive(height(r));
}
function validActor(a: Actor) {
  return !!a && validRect(a.local) && !!a.wantedPivot && finite(a.wantedPivot.x) && finite(a.wantedPivot.y)
    && positive(a.wantedScale) && (a.minScale === undefined || positive(a.minScale));
}

// Half-plane clipping also accepts line and point polygons. A tolerance is used ONLY
// to classify nearly coincident optimization constraints, not for final safety/floors.
function clip(poly: V[], distance: F, epsilon: number): V[] {
  if (!poly.length) return [];
  const side = (v: V) => { const d = distance(v); return Math.abs(d) <= epsilon ? 0 : d; };
  const out: V[] = [];
  let p = poly[poly.length - 1], a = side(p);
  for (const q of poly) {
    const b = side(q);
    if ((a < 0 && b > 0) || (a > 0 && b < 0)) {
      const t = a / (a - b);
      out.push([p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])]);
    }
    if (b >= 0) out.push(q);
    p = q; a = b;
  }
  return out;
}
// Across a convex polygon the union of these feasible intervals is an interval:
// project to the closest attainable focus, then keep every scale pair attaining it.
function pin(poly: V[], wanted: number, lo: F, hi: F, eps: number): V[] {
  if (!poly.length) return [];
  const x = clamp(wanted, Math.min(...poly.map(lo)), Math.max(...poly.map(hi)));
  return clip(clip(poly, q => x - lo(q), eps), q => hi(q) - x, eps);
}
// Closest point to (1,1). The polygon is inside the unit square; (1,1) cannot
// be strictly inside. Edges (including zero-length edges) therefore suffice.
function nearCaps(poly: V[]): V {
  let best = poly[0], bestD = Infinity;
  let p = poly[poly.length - 1];
  for (const q of poly) {
    const dx = q[0] - p[0], dy = q[1] - p[1], len = dx * dx + dy * dy;
    const t = len ? clamp(((1 - p[0]) * dx + (1 - p[1]) * dy) / len, 0, 1) : 0;
    const v: V = [p[0] + dx * t, p[1] + dy * t];
    const d = (1 - v[0]) ** 2 + (1 - v[1]) ** 2;
    if (d < bestD) { best = v; bestD = d; }
    p = q;
  }
  return best;
}

// Next representable camera-space coordinate, only for rounding at exact boundaries.
// Keep the helper reentrant: its scratch storage is local to each call.
function next(x: number, up: boolean): number {
  if (!finite(x)) return x;
  if (x === 0) return up ? Number.MIN_VALUE : -Number.MIN_VALUE;
  const buf = new DataView(new ArrayBuffer(8));
  buf.setFloat64(0, x);
  let hi = buf.getUint32(0), lo = buf.getUint32(4);
  if ((x > 0) === up) { lo = (lo+1) >>> 0; if (lo === 0) hi++; }
  else { if (lo === 0) hi--; lo = (lo-1) >>> 0; }
  buf.setUint32(0,hi); buf.setUint32(4,lo);
  return buf.getFloat64(0);
}
// Witness uses exactly the arithmetic the adapter will apply: pivot + offset * scale.
function axis(wanted: number, minOffset: number, maxOffset: number, low: number, high: number) {
  let l = low - minOffset, r = high - maxOffset;
  if (l + minOffset < low) l = next(l, true);
  if (r + maxOffset > high) r = next(r, false);
  for (const p of [clamp(wanted, l, r), l, r]) {
    const a = p + minOffset, b = p + maxOffset;
    if (finite(p) && a >= low && b <= high && a < b) return {p, a, b};
  }
  return undefined;
}
function apart(x: number, gap: number, after: boolean) {
  const y = after ? x + gap : x - gap;
  return Math.abs(y - x) < gap ? next(y, after) : y;
}

export function solveAnonymousDuet(input: Input): Result {
  const un = (reason: 'invalid-input' | 'no-space' | 'numeric-range'): Result => ({kind:'unavailable', reason});
  if (!input || !validRect(input.frame) || !validActor(input.left) || !validActor(input.right)
      || !finite(input.gap) || input.gap < 0 || (input.cameraFocus !== 'left' && input.cameraFocus !== 'right')) {
    return un('invalid-input');
  }
  const {frame:f, left:A, right:B, gap:g} = input;
  const U = width(f) - g, H = height(f);
  if (!(U > 0)) return un('no-space');
  const actors = [A,B] as const, w = actors.map(a => width(a.local)), h = actors.map(a => height(a.local));
  const want = actors.map(a => a.wantedScale), floors = actors.map(a => a.minScale);
  const cap = actors.map((a,i) => Math.min(Math.max(a.wantedScale, a.minScale ?? 0), U/w[i], H/h[i]));
  if (!cap.every(positive)) return un('numeric-range');
  // If the supplied floors are feasible they are mandatory. Unassessed actors
  // get a proportional fit reference, not a made-up readability threshold.
  const floorW = floors.map((s,i) => w[i]*(s ?? 0));
  const slackW = U - floorW[0] - floorW[1];
  const canMeet = actors.every((_,i) => (floors[i] ?? 0)*h[i] <= H) &&
    (floors.every(s => s !== undefined) ? floorW[0]+floorW[1] <= U : slackW > 0);
  const ref = actors.map((_,i) => Math.min(cap[i], floors[i] ?? cap[i]));
  const demand = (w[0]*ref[0])/U + (w[1]*ref[1])/U;
  const share = Math.min(1, 1/demand);
  const low = actors.map((_,i) => {
    if (canMeet && floors[i] !== undefined) return floors[i]!;
    const balanced = ref[i]*share;
    return canMeet && floors[1-i] !== undefined ? Math.min(balanced, slackW/w[i]) : balanced;
  });
  // max guards a rounding tie where H/h rounded down but h*floor fits exactly.
  const high = cap.map((c,i) => Math.max(c, low[i]));
  if (!low.every(positive) || !high.every(positive)) return un('numeric-range');
  const s = (i:number, q:V) => q[i] <= 0 ? low[i] : q[i] >= 1 ? high[i] :
    clamp(low[i] + (high[i]-low[i])*q[i], low[i], high[i]);
  const fi = input.cameraFocus === 'left' ? 0 : 1, hero = actors[fi];
  const magnitude = Math.max(Math.abs(f.left), Math.abs(f.top), Math.abs(f.right), Math.abs(f.bottom), U, H,
    ...actors.flatMap((a,i) => [a.local.left,a.local.right,a.local.top,a.local.bottom].map(v => Math.abs(v*high[i]))));
  if (!finite(magnitude)) return un('numeric-range');
  const eps = (32*Number.EPSILON)*magnitude;
  let poly = clip([[0,0],[1,0],[1,1],[0,1]], q => U-w[0]*s(0,q)-w[1]*s(1,q), eps);
  const xmin: F = fi === 0 ? q => f.left-A.local.left*s(0,q) : q => f.left+w[0]*s(0,q)+g-B.local.left*s(1,q);
  const xmax: F = fi === 0 ? q => f.right-A.local.right*s(0,q)-g-w[1]*s(1,q) : q => f.right-B.local.right*s(1,q);
  poly = pin(poly, hero.wantedPivot.x, xmin, xmax, eps);
  poly = pin(poly, hero.wantedPivot.y, q => f.top-hero.local.top*s(fi,q), q => f.bottom-hero.local.bottom*s(fi,q), eps);
  const q:V = poly.length ? nearCaps(poly) : [0,0];
  const opt = [s(0,q),s(1,q)];
  function place(sc: number[]): Result | undefined {
    if (!sc.every(positive)) return undefined;
    const xaxis = (i:number, wantedX:number, l:number, r:number) =>
      axis(wantedX, actors[i].local.left*sc[i], actors[i].local.right*sc[i], l, r);
    const y = actors.map((a,i) => axis(a.wantedPivot.y, a.local.top*sc[i], a.local.bottom*sc[i], f.top, f.bottom));
    const other = 1-fi;
    const outer = xaxis(other, fi === 0 ? Infinity : -Infinity, f.left, f.right);
    if (!outer || !y[0] || !y[1]) return undefined;
    const primary = fi === 0 ? xaxis(0,A.wantedPivot.x,f.left,apart(outer.a,g,false))
                             : xaxis(1,B.wantedPivot.x,apart(outer.b,g,true),f.right);
    if (!primary) return undefined;
    const secondary = fi === 0 ? xaxis(1,B.wantedPivot.x,apart(primary.b,g,true),f.right)
                               : xaxis(0,A.wantedPivot.x,f.left,apart(primary.a,g,false));
    if (!secondary) return undefined;
    const x = fi === 0 ? [primary,secondary] : [secondary,primary];
    if (x[1].a-x[0].b < g) return undefined;
    const pose = (i:number): Pose => ({
      pivot: {x:x[i].p, y:y[i]!.p}, scale:sc[i],
      box: {left:x[i].a, right:x[i].b, top:y[i]!.a, bottom:y[i]!.b},
      floor: floors[i] === undefined ? 'unassessed' : sc[i] >= floors[i]! ? 'met' : 'below'
    });
    const left = pose(0), right = pose(1);
    const quality = left.floor === 'below' || right.floor === 'below' ? 'insufficient' :
      left.floor === 'met' && right.floor === 'met' ? 'floors-met' : 'unassessed';
    return {kind:'safe', left, right, quality, lens: sc.every((v,i) => v === want[i]) ? 'requested' : 'adjusted'};
  }
  // Never accept even a 1-ULP spill. Retry infinitesimally inward, then at the
  // conservative joint reference. Only known feasible floors bind these retries.
  const inner = (v:number,i:number) => Math.max(canMeet ? floors[i] ?? 0 : 0, v*(1-32*Number.EPSILON));
  return place(opt) ?? place(opt.map(inner)) ?? place(low) ?? place(low.map(inner)) ?? un('numeric-range');
}
