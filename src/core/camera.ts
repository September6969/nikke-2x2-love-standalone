import type { SceneActor } from '../types';

export interface CameraPose {
  scale: number;
  offsetX: number;
  offsetY: number;
  isBlack: boolean;
}

/**
 * 根据同台演员总数与出场顺序，计算对称且不重叠的舞台槽位坐标
 * - 单人：默认正中 (0.50)
 * - 双人：对称分布 (0.37, 0.63)，再由镜头指令将说话人拉向视觉中心
 * - 三人及以上：均匀铺开至安全区域，避免右侧多编号角色互相重叠
 */
export function resolveActorSlotTransform(
  position: string,
  totalActors: number,
  slotIndex = 0,
): {
  xRatio: number;
  yRatio: number;
  scale: number;
} {
  if (totalActors <= 1) {
    return { xRatio: 0.5, yRatio: 1.03, scale: 1.0 };
  }
  if (totalActors === 2) {
    const x = slotIndex === 0 ? 0.37 : 0.63;
    return { xRatio: x, yRatio: 1.03, scale: 0.98 };
  }
  if (totalActors === 3) {
    const xs = [0.25, 0.5, 0.75];
    return { xRatio: xs[slotIndex] ?? 0.5, yRatio: 1.03, scale: 0.94 };
  }
  if (totalActors === 4) {
    const xs = [0.19, 0.39, 0.61, 0.81];
    return { xRatio: xs[slotIndex] ?? 0.5, yRatio: 1.03, scale: 0.9 };
  }
  const span = 0.72;
  const x = totalActors > 1 ? 0.14 + (slotIndex / (totalActors - 1)) * span : 0.5;
  const pos = parseInt(position, 10) || 1;
  const yRatio = pos >= 12 && pos <= 18 ? 1.04 : 1.03;
  return { xRatio: x, yRatio, scale: 0.86 };
}

/**
 * 解析 2×2 LOVE 镜头指令（如 "1", "13", "31", "113", "S_10", "S_100", "1300", "black"）
 * 若传入本句在场 actors，则自动把聚焦位角色拉近至视觉中心，双人合框则保持对称居中
 */
export function parseCameraToken(
  raw: string | null | undefined,
  actors: SceneActor[] = [],
): CameraPose {
  if (!raw) {
    return { scale: 1.0, offsetX: 0, offsetY: 0, isBlack: false };
  }
  const token = raw.trim();
  if (token === 'black') {
    return { scale: 1.0, offsetX: 0, offsetY: 0, isBlack: true };
  }

  if (token.startsWith('twoxtwolove') || token.startsWith('event_')) {
    return { scale: 1.06, offsetX: 0, offsetY: -0.02, isBlack: false };
  }

  let prefix = '';
  let numStr = token;
  if (token.includes('_')) {
    const parts = token.split('_');
    prefix = parts[0].toUpperCase();
    numStr = parts[1] || '1';
  }

  let scale = 1.0;
  if (prefix === 'XXS') scale = 1.38;
  else if (prefix === 'XS') scale = 1.24;
  else if (prefix === 'S') scale = 1.12;
  else if (prefix === 'L') scale = 0.96;
  else if (prefix === 'XL') scale = 0.92;

  const rawCode = parseInt(numStr, 10);
  let slotCode = Number.isNaN(rawCode) ? 1 : rawCode;
  if (slotCode >= 100 && slotCode % 100 === 0) {
    slotCode = slotCode / 100;
  } else if (slotCode >= 10 && slotCode % 10 === 0) {
    slotCode = slotCode / 10;
  }

  let offsetX = 0;
  if (actors.length > 0) {
    const idx = actors.findIndex((a) => parseInt(a.position, 10) === slotCode);
    if (idx >= 0) {
      const tr = resolveActorSlotTransform(actors[idx].position, actors.length, idx);
      // 单人或同台聚焦到该说话人时，把目标拉向画面正中（约 0.48~0.52），兼顾另一侧角色保留入画
      offsetX = (0.5 - tr.xRatio) * 0.92;
    } else if (slotCode === 113 || slotCode === 31 || slotCode === 12 || slotCode === 21 || slotCode === 53) {
      // 双人合框镜头：对称分布下整体已经居中
      offsetX = 0;
    }
  } else {
    const fallbackMap: Record<number, number> = {
      1: 0,
      2: 0.1,
      12: 0.1,
      3: -0.1,
      13: -0.1,
    };
    offsetX = fallbackMap[slotCode] ?? 0;
  }

  offsetX = Math.max(-0.16, Math.min(0.16, offsetX));
  const offsetY = prefix === 'XS' || prefix === 'XXS' ? 0.04 : 0;

  return { scale, offsetX, offsetY, isBlack: false };
}
