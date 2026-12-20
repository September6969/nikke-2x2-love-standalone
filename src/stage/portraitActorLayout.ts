// Pixi screen coordinates. The view measures this frame only when its stable
// portrait guides change size, not when the dialogue wraps.
export interface PortraitActorFrame {
  width: number;
  height: number;
  left: number;
  right: number;
  top: number;
  feet: number;
  faceBottom: number;
}

export interface PortraitActorBounds {
  height: number;
  leftOfPivot: number;
  rightOfPivot: number;
  face?: { fromTop: number; left: number; right: number };
}

export interface ActorPose {
  x: number;
  y: number;
  scale: number;
}

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));

export function neutralPortraitPose(
  frame: PortraitActorFrame,
  bounds: PortraitActorBounds,
  xRatio: number,
  sizeRatio: number,
  count: number,
): ActorPose {
  const usableWidth = frame.right - frame.left;
  // Keep the original slot order and some room for silhouette overlap.
  const widthPerActor = usableWidth * Math.min(1, 1.36 / count);
  const x = frame.left + xRatio * usableWidth;
  return {
    x: x - frame.width / 2,
    y: frame.feet - frame.height / 2,
    scale: Math.min(
      ((frame.feet - frame.top) * 0.94 * sizeRatio) / bounds.height,
      widthPerActor / (bounds.leftOfPivot + bounds.rightOfPivot),
      (x - frame.left) / bounds.leftOfPivot,
      (frame.right - x) / bounds.rightOfPivot,
    ),
  };
}

interface PortraitPairSlot {
  bounds: PortraitActorBounds;
  pose: ActorPose;
  opacity: number;
}

function anchorMargin(width: number, bounds: PortraitActorBounds): number {
  // Give an unknown face more room at either edge before fitting the width,
  // so a secondary actor need not shrink to a sliver to stay inside the guide.
  return bounds.face ? Math.min(width * 0.16, 24) : Math.min(width * 0.19, 40);
}

function projectAnchor(
  frame: PortraitActorFrame,
  bounds: PortraitActorBounds,
  pose: ActorPose,
  camera: ActorPose,
): number {
  const margin = anchorMargin(frame.right - frame.left, bounds);
  return clamp(frame.width / 2 + camera.x + pose.x * camera.scale,
    frame.left + margin, frame.right - margin);
}

export function composePortraitPose(
  frame: PortraitActorFrame,
  bounds: PortraitActorBounds,
  neutral: ActorPose,
  camera: ActorPose,
  x = projectAnchor(frame, bounds, neutral, camera),
  neighbourScaleLimit = Number.POSITIVE_INFINITY,
  faceOffset?: number,
): ActorPose {
  const originX = frame.width / 2 + camera.x;
  const originY = frame.height / 2 + camera.y;
  const width = frame.right - frame.left;

  // Only allow close-up prop bleed when we have a usable face reference.
  // If the model is unrecognised, keep its full width in the safe frame.
  const bleed = bounds.face ? width * clamp((camera.scale - 1) * 0.20, 0, 0.08) : 0;
  // Use the upper 45% of the reference pose, like the existing face-anchor
  // heuristic. Not every model contains a recognisable head attachment.
  const headBand = bounds.height * 0.45;
  const lensScale = neutral.scale * camera.scale;
  const scale = Math.min(
    lensScale,
    neighbourScaleLimit,
    (x - frame.left + bleed) / bounds.leftOfPivot,
    (frame.right - x + bleed) / bounds.rightOfPivot,
    (frame.faceBottom - frame.top) / headBand,
  );
  // If a side would crop, shrink around the intended head band rather
  // than dropping a width-limited actor's face toward the dialogue.
  const reference = faceOffset ?? headBand / 2;
  const headCenter = originY + neutral.y * camera.scale - (bounds.height - reference) * lensScale;
  const head = clamp(headCenter - reference * scale,
    frame.top, frame.faceBottom - headBand * scale);

  // The camera is shared by backgrounds, actors and CGs. Invert only the
  // composed actor pose back to its camera-local coordinates.
  return {
    x: (x - originX) / camera.scale,
    y: (head + bounds.height * scale - originY) / camera.scale,
    scale: scale / camera.scale,
  };
}

/**
 * 有可靠脚底和脸部参考的双人镜头：用两张立绘共同决定景别，而不是先分开
 * 缩小再对齐眼睛。后者会把配角的脚提到半空，尤其是在镜头偏向另一侧时。
 */
function groundedFacePair(
  frame: PortraitActorFrame, left: PortraitPairSlot, right: PortraitPairSlot, camera: ActorPose,
): [ActorPose, ActorPose] {
  const slots = [left, right];
  const width = frame.right - frame.left;
  const gap = Math.min(8, width * 0.025);
  const space = width - gap;
  // 保留原镜头的轻度主次关系；手机上不把配角缩成墙上的小人。
  const focus = clamp(camera.x / (frame.width * 0.12), -1, 1) * 0.08;
  const weight = [1 + focus, 1 - focus];
  const widths = slots.map(({ bounds: b }, i) => weight[i] * (b.leftOfPivot + b.rightOfPivot) / b.height);
  const demand = widths[0] + widths[1];
  const ceiling = (frame.feet - frame.top) * 0.94 / Math.max(...weight);
  // 特别宽的衣摆可以略有重叠，优先保证两张脸在对白上方并各占一侧。
  const headFloor = Math.max(...slots.map(({ bounds: b }, i) =>
    (frame.feet - frame.faceBottom) / (weight[i] * Math.max(0.1, 0.92 - b.face!.fromTop / b.height))));
  const height = Math.min(ceiling, Math.max(space / demand, headFloor));
  const fromX = frame.width / 2 + camera.x, fromY = frame.height / 2 + camera.y;
  const blend = Math.min(left.opacity, right.opacity) * clamp((right.pose.x - left.pose.x) / (width * 0.20), 0, 1);
  let edge = frame.left;
  const result = slots.map(({ bounds: b, pose }, i) => {
    const column = space * widths[i] / demand;
    const face = b.face!;
    const scale = Math.min(height * weight[i] / b.height,
      column / Math.max(1, face.left + face.right));
    const anchor = edge + column * b.leftOfPivot / (b.leftOfPivot + b.rightOfPivot);
    const x = clamp(anchor, edge + face.left * scale, edge + column - face.right * scale);
    edge += column + gap;
    const grounded = {
      x: (x - fromX) / camera.scale,
      y: (frame.feet - fromY) / camera.scale,
      scale: scale / camera.scale,
    };
    if (blend >= 1) return grounded;
    // 入场淡入和真正换位时让单人构图连续过渡，不随对白长度重排。
    const single = composePortraitPose(frame, b, pose, camera);
    return {
      x: single.x + (grounded.x - single.x) * blend,
      y: single.y + (grounded.y - single.y) * blend,
      scale: single.scale + (grounded.scale - single.scale) * blend,
    };
  });
  return [result[0], result[1]];
}

export function composePortraitPair(
  frame: PortraitActorFrame,
  a: PortraitPairSlot,
  b: PortraitPairSlot,
  camera: ActorPose,
): [ActorPose, ActorPose] {
  const width = frame.right - frame.left;
  const ordered = a.pose.x <= b.pose.x;
  const [left, right] = ordered ? [a, b] : [b, a];
  if (left.bounds.face && right.bounds.face) {
    const pair = groundedFacePair(frame, left, right, camera);
    return ordered ? pair : [pair[1], pair[0]];
  }
  const lx = projectAnchor(frame, left.bounds, left.pose, camera);
  const rx = projectAnchor(frame, right.bounds, right.pose, camera);
  const gap = rx - lx;
  // Fade the duet constraint in with a new actor. During an intentional
  // crossing, do not give the two sides a discontinuous forced gap.
  const mix = Math.min(a.opacity, b.opacity) * clamp(gap / (width * 0.20), 0, 1);
  const minimumGap = width * 0.38 * Math.max(1, camera.scale);
  const expand = Math.max(0, minimumGap - gap) * mix;
  // Keep the intended focal slot close to where the camera put it.
  const focus = clamp(camera.x / (frame.width * 0.12), -1, 1);
  const leftX = Math.max(frame.left + anchorMargin(width, left.bounds), lx - expand * (1 - focus) / 2);
  const rightX = Math.min(frame.right - anchorMargin(width, right.bounds), rx + expand * (1 + focus) / 2);
  const separated = rightX - leftX;
  const scaleLimit = (self: PortraitPairSlot, other: PortraitPairSlot, towards: 'left' | 'right'): number => {
    const otherWidth = (other.bounds.leftOfPivot + other.bounds.rightOfPivot) * other.pose.scale;
    const inside = towards === 'left' ? self.bounds.leftOfPivot : self.bounds.rightOfPivot;
    const faceMargin = Math.min(separated * 0.29, Math.max(16, otherWidth * 0.18));
    const fit = (separated - faceMargin - Math.min(8, separated * 0.14)) / inside;
    const lens = self.pose.scale * camera.scale;
    return lens + Math.min(0, fit - lens) * mix;
  };
  const leftPose = composePortraitPose(frame, left.bounds, left.pose, camera,
    leftX, scaleLimit(left, right, 'right'));
  const rightPose = composePortraitPose(frame, right.bounds, right.pose, camera,
    rightX, scaleLimit(right, left, 'left'));
  return ordered ? [leftPose, rightPose] : [rightPose, leftPose];
}
