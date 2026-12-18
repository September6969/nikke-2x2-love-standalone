import { solveAnonymousDuet, type Actor, type Pose, type Rect } from './anonymousDuet';
import type { ActorPose, PortraitActorFrame } from './portraitActorLayout';

export interface PortraitDuetActor {
  local: Rect;
  neutral: ActorPose;
  mediumScale: number;
}

const gap = 4; // Logical pixels separating the two complete reference envelopes.
const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

export function composeAnonymousPortraitDuet(
  frame: PortraitActorFrame,
  left: PortraitDuetActor,
  right: PortraitDuetActor,
  camera: ActorPose,
): [ActorPose, ActorPose] | null {
  const safe: Rect = { left: frame.left, right: frame.right, top: frame.top, bottom: frame.faceBottom };
  const width = safe.right - safe.left - gap;
  const height = safe.bottom - safe.top;
  const spread = right.neutral.x - left.neutral.x;
  if (!(width > 0 && height > 0 && spread > 0 && camera.scale > 0)) return null;

  const cast = [left, right] as const;
  const widths = cast.map(a => a.local.right - a.local.left);
  const medium = cast.map(a => Math.min(a.mediumScale, height / (a.local.bottom - a.local.top)));
  const demand = widths[0] * medium[0] + widths[1] * medium[1];
  if (!(demand > 0 && Number.isFinite(demand))) return null;
  // Keep the sizes from a jointly fitted medium shot as floors. This is an
  // asset-relative geometry floor, not an estimate of any unknown face.
  const share = Math.min(1, width / demand) * (1 - 64 * Number.EPSILON);
  const originX = frame.width / 2 + camera.x;
  const originY = frame.height / 2 + camera.y;
  const requested = (a: PortraitDuetActor, i: number): Actor => ({
    local: a.local,
    wantedPivot: { x: originX + a.neutral.x * camera.scale, y: originY + a.neutral.y * camera.scale },
    wantedScale: a.neutral.scale * camera.scale,
    minScale: medium[i] * share,
  });
  const a = requested(left, 0), b = requested(right, 1);
  const solve = (cameraFocus: 'left' | 'right', a: Actor, b: Actor): [Pose, Pose] | null => {
    const result = solveAnonymousDuet({ frame: safe, gap, cameraFocus, left: a, right: b });
    return result.kind === 'safe' && result.quality === 'floors-met' ? [result.left, result.right] : null;
  };

  // Positive pan favours the left slot, negative pan the right. In-between
  // solves are convex combinations of feasible poses; no snap at zero pan.
  const rightWeight = clamp(0.5 - camera.x / spread, 0, 1);
  const combine = (a: Pose, b: Pose): ActorPose => {
    const l = 1 - rightWeight;
    return { x: l * a.pivot.x + rightWeight * b.pivot.x, y: l * a.pivot.y + rightWeight * b.pivot.y,
      scale: l * a.scale + rightWeight * b.scale };
  };
  const project = (p: Pose): ActorPose => ({ x: p.pivot.x, y: p.pivot.y, scale: p.scale });
  const design = (a: Actor, b: Actor): [ActorPose, ActorPose] | null => {
    const fromLeft = rightWeight < 1 ? solve('left', a, b) : null;
    const fromRight = rightWeight > 0 ? solve('right', a, b) : null;
    if (fromLeft && fromRight) return [combine(fromLeft[0], fromRight[0]), combine(fromLeft[1], fromRight[1])];
    const only = rightWeight === 0 ? fromLeft : rightWeight === 1 ? fromRight : null;
    return only ? [project(only[0]), project(only[1])] : null;
  };
  // A feasible medium framing is preferable to silently presenting a pose
  // which fitted the guide only by going below its geometry floors.
  const toMedium = (actor: Actor, slot: PortraitDuetActor): Actor => ({
    ...actor, wantedScale: actor.minScale!,
    wantedPivot: { x: frame.width / 2 + slot.neutral.x, y: safe.bottom },
  });
  const solved = design(a, b) ?? design(toMedium(a, left), toMedium(b, right));
  if (!solved) return null;

  const inverse = (p: ActorPose): ActorPose => ({
    x: (p.x - originX) / camera.scale,
    y: (p.y - originY) / camera.scale,
    scale: p.scale / camera.scale,
  });
  const result = [inverse(solved[0]), inverse(solved[1])] as [ActorPose, ActorPose];
  const eps = 32 * Number.EPSILON * Math.max(frame.width, frame.height);
  const boxes = result.map((pose, i) => {
    const p = cast[i].local, x = originX + pose.x * camera.scale, y = originY + pose.y * camera.scale;
    const s = pose.scale * camera.scale;
    if (s + eps < medium[i] * share) return null;
    return { left: x + p.left * s, right: x + p.right * s, top: y + p.top * s, bottom: y + p.bottom * s };
  });
  const [l, r] = boxes;
  if (!l || !r || r.left - l.right < gap - eps) return null;
  if (boxes.some(b => !b || !Object.values(b).every(Number.isFinite) || b.left < safe.left - eps ||
    b.right > safe.right + eps || b.top < safe.top - eps || b.bottom > safe.bottom + eps)) return null;
  return result;
}
