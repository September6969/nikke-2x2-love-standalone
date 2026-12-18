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

export function composePortraitPair(
  frame: PortraitActorFrame,
  a: PortraitPairSlot,
  b: PortraitPairSlot,
  camera: ActorPose,
): [ActorPose, ActorPose] {
  const width = frame.right - frame.left;
  const ordered = a.pose.x <= b.pose.x;
  const [left, right] = ordered ? [a, b] : [b, a];
  const lx = projectAnchor(frame, left.bounds, left.pose, camera);
  const rx = projectAnchor(frame, right.bounds, right.pose, camera);
  const gap = rx - lx;
  // Fade the duet constraint in with a new actor. During an intentional
  // crossing, do not give the two sides a discontinuous forced gap.
  const mix = Math.min(a.opacity, b.opacity) * clamp(gap / (width * 0.20), 0, 1);
  const hasEyeLine = !!(left.bounds.face && right.bounds.face);
  const spacingZoom = hasEyeLine ? Math.min(1.10, camera.scale) : camera.scale;
  const minimumGap = width * 0.38 * Math.max(1, spacingZoom);
  const expand = Math.max(0, minimumGap - gap) * mix;
  // Keep the intended focal slot close to where the camera put it.
  const focus = clamp(camera.x / (frame.width * 0.12), -1, 1);
  const leftX = Math.max(frame.left + anchorMargin(width, left.bounds), lx - expand * (1 - focus) / 2);
  const rightX = Math.min(frame.right - anchorMargin(width, right.bounds), rx + expand * (1 + focus) / 2);
  const separated = rightX - leftX;
  const eyeLine = frame.top + (frame.faceBottom - frame.top) * 0.30 - frame.height / 2;
  const align = (slot: PortraitPairSlot): ActorPose => {
    if (!hasEyeLine || !slot.bounds.face) return slot.pose;
    // With two recognisable faces, avoid placing the shorter face behind
    // the other actor's shoulders. Use the viewport, never the current text.
    const y = eyeLine + (slot.bounds.height - slot.bounds.face.fromTop) * slot.pose.scale;
    return { ...slot.pose, y: slot.pose.y + (y - slot.pose.y) * mix };
  };
  const scaleLimit = (self: PortraitPairSlot, other: PortraitPairSlot, towards: 'left' | 'right'): number => {
    const selfWidth = self.bounds.leftOfPivot + self.bounds.rightOfPivot;
    const otherWidth = (other.bounds.leftOfPivot + other.bounds.rightOfPivot) * other.pose.scale;
    const inside = towards === 'left' ? self.bounds.leftOfPivot : self.bounds.rightOfPivot;
    // When eye alignment is usable, protect the upper silhouette rather
    // than shrink an entire wide costume or a seated pose into a tiny slot.
    // Without two reliable hints, conservatively use the full extent.
    const headInside = hasEyeLine && self.bounds.face
      ? Math.min(inside, Math.max(selfWidth * 0.36, self.bounds.face[towards] + selfWidth * 0.12)) : inside;
    const guardedExtent = inside + (headInside - inside) * mix;
    const faceMargin = Math.min(separated * 0.29, Math.max(16, otherWidth * 0.18));
    const fit = (separated - faceMargin - Math.min(8, separated * 0.14)) / guardedExtent;
    const lens = self.pose.scale * camera.scale;
    return lens + Math.min(0, fit - lens) * mix;
  };
  const leftPose = composePortraitPose(frame, left.bounds, align(left), camera,
    leftX, scaleLimit(left, right, 'right'), hasEyeLine ? left.bounds.face?.fromTop : undefined);
  const rightPose = composePortraitPose(frame, right.bounds, align(right), camera,
    rightX, scaleLimit(right, left, 'left'), hasEyeLine ? right.bounds.face?.fromTop : undefined);
  return ordered ? [leftPose, rightPose] : [rightPose, leftPose];
}
