import {
  Application,
  BlurFilter,
  ColorMatrixFilter,
  Container,
  Graphics,
  Sprite,
  Texture,
} from 'pixi.js';
import {
  AlphaTimeline, EventTimeline, MeshAttachment, RegionAttachment,
  RGB2Timeline, RGBA2Timeline, RGBATimeline, RGBTimeline, type Spine,
} from '@pixi-spine/all-4.1';
import { AudioController } from '../core/audio';
import { parseCameraToken, resolveActorSlotTransform } from '../core/camera';
import type { GameManifest, SceneActor, SceneLine } from '../types';
import { createSpineInstance, loadBackgroundTexture, loadSpineData } from './SpineLoader';
import {
  blendPortraitShot,
  composePortraitPair,
  composePortraitShot,
  resolvePortraitShot,
  composePortraitPose,
  neutralPortraitPose,
  type ActorPose,
  type PortraitActorBounds,
  type PortraitActorFrame,
  type PortraitShot,
} from './portraitActorLayout';
import type { Rect } from './anonymousDuet';
import { composeAnonymousPortraitDuet } from './portraitDuet';

interface PortraitGuides {
  guide: HTMLElement;
  toolbar: HTMLElement;
}

interface ActiveActorSlot {
  asset: string;
  actorKey: string;
  position: string;
  slotIndex: number;
  spine: Spine;
  baseScale: number;
  baseHeight: number;
  boundsTopOffset: number;
  portraitBounds: PortraitActorBounds;
  staticPortraitEnvelope: Rect | null;
  portraitPose: ActorPose | null;
  currentAnim: string;
  targetX: number;
  targetY: number;
  targetScale: number;
  isSpeaking: boolean;
  hasTalkAnims: boolean;
  currentMouthAnim: string | null;
}

/**
 * 视觉小说主舞台渲染器（PixiJS v7 + Spine 4.1）
 * 负责背景自适应、镜头平滑插值、滤镜（模糊/灰度/暗角）、黑/白淡入淡出、
 * 多角色 Spine 站位与状态切换、Track 1 实时语音口型驱动，以及动态 CG 播放。
 */
export class StageRenderer {
  private app: Application;
  private manifest: GameManifest;
  private audio: AudioController;

  private rootLayer = new Container();
  private cameraLayer = new Container();
  private bgSprite = new Sprite(Texture.EMPTY);
  private actorsLayer = new Container();
  private cgLayer = new Container();
  private blackoutOverlay = new Graphics();
  private vignetteOverlay = new Graphics();
  private fadeOverlay = new Graphics();

  private blurFilter = new BlurFilter(0);
  private greyFilter = new ColorMatrixFilter();

  private currentBgPath: string | null = null;
  private activeActors = new Map<string, ActiveActorSlot>();
  private activeCgId: string | null = null;
  private activeCgSpine: Spine | null = null;

  // 镜头插值状态
  private camStart = { scale: 1, x: 0, y: 0 };
  private camTarget = { scale: 1, x: 0, y: 0 };
  private camCurrent = { scale: 1, x: 0, y: 0 };
  private camDuration = 0;
  private camElapsed = 0;
  private blackoutTarget = 0;
  private blackoutAlpha = 0;
  private fadeAlpha = 0;
  private fadeColor = 0x000000;
  private vignetteAlpha = 0;

  private mouthTimer = 0;
  private mouthCycleIndex = 0;
  private renderToken = 0;
  private portraitFrame: PortraitActorFrame | null = null;
  private portraitObserver: ResizeObserver | null = null;
  private portraitShot: { cast: [ActiveActorSlot, ActiveActorSlot]; from: PortraitShot | null; to: PortraitShot | null } | null = null;
  private portraitDuet: { left: ActiveActorSlot; right: ActiveActorSlot; stable: boolean } | null = null;

  constructor(
    private readonly hostEl: HTMLElement,
    manifest: GameManifest,
    audio: AudioController,
    private readonly portraitGuides?: PortraitGuides,
  ) {
    this.manifest = manifest;
    this.audio = audio;

    this.app = new Application({
      resizeTo: hostEl,
      backgroundColor: 0x090b12,
      antialias: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
    });
    hostEl.appendChild(this.app.view as HTMLCanvasElement);

    this.actorsLayer.sortableChildren = true;
    this.greyFilter.desaturate();

    this.bgSprite.anchor.set(0.5);
    this.cameraLayer.addChild(this.bgSprite, this.actorsLayer, this.cgLayer);
    this.rootLayer.addChild(
      this.cameraLayer,
      this.blackoutOverlay,
      this.vignetteOverlay,
      this.fadeOverlay,
    );
    this.app.stage.addChild(this.rootLayer);

    this.drawVignette();
    this.app.renderer.on('resize', () => this.handleResize());
    this.app.ticker.add((delta) => this.tick(delta));
    this.handleResize();
    if (portraitGuides && typeof ResizeObserver !== 'undefined') {
      this.portraitObserver = new ResizeObserver(() => {
        // Observe the safe guides, not the dialogue. No DOM writes here.
        const wasPortrait = this.portraitFrame !== null;
        this.measurePortraitFrame();
        if (this.portraitFrame || wasPortrait) this.layoutActors(true);
      });
      this.portraitObserver.observe(portraitGuides.guide);
      this.portraitObserver.observe(portraitGuides.toolbar);
    }
  }

  public destroy(): void {
    this.renderToken++;
    this.portraitObserver?.disconnect();
    this.app.destroy(true, { children: true });
  }

  private measurePortraitFrame(): void {
    this.portraitFrame = null;
    if (!this.portraitGuides) return;
    const { guide, toolbar } = this.portraitGuides;
    if (!guide.offsetWidth) return; // Displayed only by the compact portrait media query.
    const host = this.hostEl.getBoundingClientRect();
    if (!host.width || !host.height) return;
    const rect = guide.getBoundingClientRect();
    const { width, height } = this.app.screen;
    const sx = width / host.width;
    const sy = height / host.height;
    const top = (toolbar.getBoundingClientRect().bottom - host.top + 8) * sy;
    const feet = (rect.bottom - host.top) * sy;
    const faceBottom = feet - parseFloat(getComputedStyle(guide).paddingBottom) * sy;
    if (!(faceBottom > top && feet > faceBottom)) return;
    this.portraitFrame = {
      width, height, top, feet, faceBottom,
      left: (rect.left - host.left) * sx,
      right: (rect.right - host.left) * sx,
    };
  }

  private handleResize(): void {
    this.measurePortraitFrame();
    const w = this.app.screen.width;
    const h = this.app.screen.height;
    this.cameraLayer.position.set(w / 2, h / 2);

    this.blackoutOverlay.clear();
    this.blackoutOverlay.beginFill(0x000000, 1);
    this.blackoutOverlay.drawRect(0, 0, w, h);
    this.blackoutOverlay.endFill();

    this.fadeOverlay.clear();
    this.fadeOverlay.beginFill(this.fadeColor, 1);
    this.fadeOverlay.drawRect(0, 0, w, h);
    this.fadeOverlay.endFill();

    this.drawVignette();
    this.fitBackgroundSprite();
    this.layoutActors(true);
    this.layoutCg();
  }

  private drawVignette(): void {
    const w = this.app.screen.width;
    const h = this.app.screen.height;
    this.vignetteOverlay.clear();
    const border = Math.round(Math.min(w, h) * 0.08);
    this.vignetteOverlay.lineStyle(border, 0x000000, 0.55);
    this.vignetteOverlay.drawRect(0, 0, w, h);
  }

  private fitBackgroundSprite(): void {
    const tex = this.bgSprite.texture;
    if (!tex || tex === Texture.EMPTY || tex.width <= 1) return;
    const w = this.app.screen.width;
    const h = this.app.screen.height;
    // 取 Cover 比例再留 34% 镜头推拉与左右跟拍余量，确保切换说话人机位时不露黑边
    const scale = Math.max(w / tex.width, h / tex.height) * 1.34;
    this.bgSprite.scale.set(scale);
    this.bgSprite.position.set(0, 0);
  }

  private layoutCg(): void {
    if (!this.activeCgSpine) return;
    const w = this.app.screen.width;
    const h = this.app.screen.height;
    const data = this.activeCgSpine.skeleton.data;
    const refW = data.width > 100 ? data.width : 1920;
    const refH = data.height > 100 ? data.height : 1080;
    const s = Math.max(w / refW, h / refH) * 1.02;
    this.activeCgSpine.scale.set(s);
    this.activeCgSpine.position.set(0, h * 0.5);
  }

  private layoutActors(immediate = false): void {
    const w = this.app.screen.width;
    const h = this.app.screen.height;
    const count = this.activeActors.size;

    for (const slot of this.activeActors.values()) {
      const tr = resolveActorSlotTransform(slot.position || '1', count, slot.slotIndex);
      if (this.portraitFrame) {
        const neutral = neutralPortraitPose(this.portraitFrame, slot.portraitBounds, tr.xRatio, tr.scale, count);
        slot.targetX = neutral.x;
        slot.targetY = neutral.y;
        slot.targetScale = neutral.scale;
        if (immediate || !slot.portraitPose) slot.portraitPose = neutral;
        continue;
      }
      slot.portraitPose = null;
      const targetX = (tr.xRatio - 0.5) * w;
      let targetY = (tr.yRatio - 0.5) * h;
      // 基准高度取屏幕高度 94%，让头部上方留出约 8%~12% 的空间不擦顶
      const desiredHeight = h * 0.94 * tr.scale;
      let normScale = slot.baseHeight > 50 ? desiredHeight / slot.baseHeight : 0.42 * tr.scale;

      // 头顶防裁切安全保护：确保头顶距离屏幕上沿至少保留 7% 屏幕高度留白
      const headTopY = targetY + slot.boundsTopOffset * normScale;
      const safeTop = -h * 0.43;
      if (headTopY < safeTop) {
        const overflow = safeTop - headTopY;
        if (overflow < h * 0.08) {
          targetY += overflow;
        } else {
          const maxScale = (targetY - safeTop) / Math.max(1, -slot.boundsTopOffset);
          normScale = Math.min(normScale, maxScale);
        }
      }

      slot.targetX = targetX;
      slot.targetY = targetY;
      slot.targetScale = normScale;
      if (immediate) {
        slot.spine.position.set(targetX, targetY);
        slot.spine.scale.set(normScale);
      }
    }
  }

  public async renderLine(line: SceneLine): Promise<void> {
    const token = ++this.renderToken;

    // 只预热当前台词需要的角色。复用加载器的进行中请求，保留原来的舞台挂载顺序。
    if (!window.nikkeHost && !(line.sameStemCg && this.manifest.cg[line.sameStemCg])) {
      for (const actor of line.actors) {
        const model = this.manifest.spine[actor.asset];
        if (model && !this.activeActors.has(`${actor.asset}#${actor.position}`)) {
          void loadSpineData(`char:${actor.asset}`, model.skeletonPath, model.atlasPath, model.texturePaths)
            .catch(() => { /* 正式挂载时重试。 */ });
        }
      }
    }

    // 1. 背景加载与切换
    if (line.backgroundPath && line.backgroundPath !== this.currentBgPath) {
      try {
        const tex = await loadBackgroundTexture(line.backgroundPath);
        if (token !== this.renderToken) return;
        this.currentBgPath = line.backgroundPath;
        this.bgSprite.texture = tex;
        this.fitBackgroundSprite();
      } catch {
        // 忽略偶发缺失图
      }
    } else if (!line.backgroundPath) {
      this.currentBgPath = null;
      this.bgSprite.texture = Texture.EMPTY;
    }

    // 2. 动态 CG（如隐藏章 twoxtwo2）
    if (line.sameStemCg && this.manifest.cg[line.sameStemCg]) {
      await this.showDynamicCg(line.sameStemCg, token);
      if (token !== this.renderToken) return;
      this.actorsLayer.visible = false;
    } else {
      this.hideDynamicCg();
      this.actorsLayer.visible = true;
      await this.syncActors(line.actors, line.speakerKey, token);
      if (token !== this.renderToken) return;
    }

    // 3. 镜头与黑幕状态
    const cam = line.camera;
    const slots = [...this.activeActors.values()].sort((a, b) => a.slotIndex - b.slotIndex);
    this.portraitShot = null;
    if (this.actorsLayer.visible && slots.length === 2 && slots.every(slot => slot.portraitBounds.face)) {
      const [left, right] = slots;
      const positions = [left.position, right.position] as const;
      const from = resolvePortraitShot(cam?.from ?? undefined, positions);
      const to = resolvePortraitShot(cam?.to ?? undefined, positions);
      if (from || to) this.portraitShot = { cast: [left, right], from, to };
    }
    const fromPose = parseCameraToken(cam?.from, line.actors);
    const toPose = parseCameraToken(cam?.to, line.actors);
    const w = this.app.screen.width;
    const h = this.app.screen.height;

    this.camStart = {
      scale: fromPose.scale,
      x: fromPose.offsetX * w,
      y: fromPose.offsetY * h,
    };
    this.camTarget = {
      scale: toPose.scale,
      x: toPose.offsetX * w,
      y: toPose.offsetY * h,
    };
    this.camDuration = Math.max(0, cam?.time ?? 0);
    this.camElapsed = 0;

    if (this.camDuration <= 0.05) {
      this.camCurrent = { ...this.camTarget };
    } else {
      this.camCurrent = { ...this.camStart };
    }
    this.blackoutTarget = toPose.isBlack ? 1 : 0;
    if (fromPose.isBlack && toPose.isBlack) {
      this.blackoutAlpha = 1;
    }

    // 4. 淡入淡出（black / white）
    if (line.fade === 'black' || line.fade === 'white') {
      this.fadeColor = line.fade === 'white' ? 0xffffff : 0x000000;
      this.fadeOverlay.clear();
      this.fadeOverlay.beginFill(this.fadeColor, 1);
      this.fadeOverlay.drawRect(0, 0, w, h);
      this.fadeOverlay.endFill();
      this.fadeAlpha = 1.0;
    }

    // 5. 滤镜（blur_low/middle/high, grey, vignetting）
    const activeFilters = [];
    let blurStrength = 0;
    if (line.filters.includes('blur_low')) blurStrength = 2.5;
    if (line.filters.includes('blur_middle')) blurStrength = 5.5;
    if (line.filters.includes('blur_high')) blurStrength = 10;
    if (blurStrength > 0) {
      this.blurFilter.blur = blurStrength;
      activeFilters.push(this.blurFilter);
    }
    if (line.filters.includes('grey')) {
      activeFilters.push(this.greyFilter);
    }
    this.cameraLayer.filters = activeFilters.length > 0 ? activeFilters : null;
    this.vignetteAlpha = line.filters.includes('vignetting') ? 1 : 0;
  }

  private async showDynamicCg(cgId: string, token: number): Promise<void> {
    if (this.activeCgId === cgId && this.activeCgSpine) {
      this.cgLayer.visible = true;
      return;
    }
    this.hideDynamicCg();
    const cgInfo = this.manifest.cg[cgId];
    if (!cgInfo) return;
    try {
      const data = await loadSpineData(
        `cg:${cgId}`,
        cgInfo.skeletonPath,
        cgInfo.atlasPath,
        cgInfo.texturePaths,
      );
      if (token !== this.renderToken) return;
      const spine = createSpineInstance(data);
      const anim = cgInfo.animations.includes('idle') ? 'idle' : cgInfo.animations[0];
      if (anim) spine.state.setAnimation(0, anim, true);
      this.activeCgId = cgId;
      this.activeCgSpine = spine;
      this.cgLayer.addChild(spine);
      this.cgLayer.visible = true;
      this.layoutCg();
    } catch (err) {
      console.warn('动态 CG 加载失败:', cgId, err);
    }
  }

  private hideDynamicCg(): void {
    if (this.activeCgSpine) {
      this.cgLayer.removeChildren();
      this.activeCgSpine.destroy();
      this.activeCgSpine = null;
    }
    this.activeCgId = null;
    this.cgLayer.visible = false;
  }

  private async syncActors(actors: SceneActor[], speakerKey: string | null, token: number): Promise<void> {
    const nextKeys = new Set(actors.map((a) => `${a.asset}#${a.position}`));

    // 移除已退场的演员
    for (const [k, slot] of Array.from(this.activeActors.entries())) {
      if (!nextKeys.has(k)) {
        this.actorsLayer.removeChild(slot.spine);
        slot.spine.destroy();
        this.activeActors.delete(k);
      }
    }

    // 加载或更新在场演员
    for (let idx = 0; idx < actors.length; idx++) {
      const actor = actors[idx];
      const slotKey = `${actor.asset}#${actor.position}`;
      const isSpeaking =
        !!speakerKey &&
        (speakerKey === actor.actorKey ||
          (actors.length === 1 && !speakerKey.startsWith('<') && speakerKey !== 'Self'));

      let slot = this.activeActors.get(slotKey);
      if (!slot) {
        const model = this.manifest.spine[actor.asset];
        if (!model) continue;
        try {
          const data = await loadSpineData(
            `char:${actor.asset}`,
            model.skeletonPath,
            model.atlasPath,
            model.texturePaths,
          );
          if (token !== this.renderToken) return;

          const spine = createSpineInstance(data);
          spine.name = actor.position;

          // 预先设置默认动画以准确测量骨架包围盒高度
          const initAnim = this.pickAnimation(data, actor.animation);
          spine.state.setAnimation(0, initAnim, true);
          spine.update(0.016);
          spine.skeleton.updateWorldTransform();

          const bounds = spine.getLocalBounds();
          const baseHeight = bounds.height > 80 ? bounds.height : 1200;
          // 脚底锚定到 (0, 0)，水平中心优先对齐面部/五官附件均值而非整身包围盒，防止长发/武器/坐姿椅脚拖拽人脸偏移
          const faceAnchor = this.computeSpineFaceAnchor(spine, bounds.y, bounds.height, bounds.width);
          const faceCenterX = faceAnchor.x;
          const pivotY = bounds.y + bounds.height;
          spine.pivot.set(faceCenterX, pivotY);
          const boundsTopOffset = bounds.y - pivotY; // 负值，代表头顶相对脚底高度
          // A first-pose envelope is safe here only if animation and blending
          // can never move bones, replace attachments or deform the geometry.
          const staticGeometry = data.animations.every(anim => anim.timelines.every(t =>
            t instanceof AlphaTimeline || t instanceof RGBTimeline || t instanceof RGBATimeline ||
            t instanceof RGB2Timeline || t instanceof RGBA2Timeline || t instanceof EventTimeline));

          const hasTalkAnims = model.animations.includes('talk_a');
          slot = {
            asset: actor.asset,
            actorKey: actor.actorKey,
            position: actor.position,
            slotIndex: idx,
            spine,
            baseScale: 1,
            baseHeight,
            boundsTopOffset,
            portraitBounds: {
              // Match the old height fallback for a temporarily empty first pose.
              height: baseHeight,
              leftOfPivot: bounds.width > 1 ? Math.max(1, faceCenterX - bounds.x) : baseHeight * 0.25,
              rightOfPivot: bounds.width > 1 ? Math.max(1, bounds.x + bounds.width - faceCenterX) : baseHeight * 0.25,
              face: faceAnchor.face,
            },
            staticPortraitEnvelope: staticGeometry && bounds.width > 1 && bounds.height > 1 &&
              [bounds.x, bounds.y, bounds.width, bounds.height, faceCenterX, pivotY].every(Number.isFinite)
              ? { left: bounds.x - faceCenterX, right: bounds.x + bounds.width - faceCenterX,
                  top: boundsTopOffset, bottom: 0 }
              : null,
            portraitPose: null,
            currentAnim: initAnim,
            targetX: 0,
            targetY: 0,
            targetScale: 1,
            isSpeaking,
            hasTalkAnims,
            currentMouthAnim: null,
          };
          spine.alpha = 0;
          this.activeActors.set(slotKey, slot);
          this.actorsLayer.addChild(spine);
        } catch (err) {
          console.warn('角色 Spine 加载失败:', actor.asset, err);
          continue;
        }
      }

      if (slot) {
        slot.position = actor.position;
        slot.slotIndex = idx;
        slot.isSpeaking = isSpeaking;
        slot.spine.zIndex = isSpeaking ? 10 : 1;
        slot.spine.tint = isSpeaking || actors.length <= 1 ? 0xffffff : 0xb8becf;

        const targetAnim = this.pickAnimation(slot.spine.skeleton.data, actor.animation);
        if (slot.currentAnim !== targetAnim) {
          slot.currentAnim = targetAnim;
          slot.spine.state.setAnimation(0, targetAnim, true);
        }
      }
    }

    this.layoutActors(false);
    if (token === this.renderToken) this.trackPortraitDuet(actors);
  }

  private trackPortraitDuet(actors: SceneActor[]): void {
    const left = actors[0] && this.activeActors.get(`${actors[0].asset}#${actors[0].position}`);
    const right = actors[1] && this.activeActors.get(`${actors[1].asset}#${actors[1].position}`);
    if (actors.length !== 2 || this.activeActors.size !== 2 || !left || !right || left === right ||
        !left.staticPortraitEnvelope || !right.staticPortraitEnvelope ||
        (left.portraitBounds.face && right.portraitBounds.face)) {
      this.portraitDuet = null;
      return;
    }
    const previous = this.portraitDuet;
    // Keep an authored slot crossing on the legacy transition path for this
    // same pair, even after its visual positions have settled.
    const swapped = previous?.left === right && previous?.right === left;
    const same = previous?.left === left && previous?.right === right;
    this.portraitDuet = { left, right, stable: !swapped && !(same && !previous?.stable) };
  }

  private computeSpineFaceAnchor(
    spine: Spine,
    boundsY: number,
    boundsHeight: number,
    boundsWidth: number,
  ): { x: number; face?: PortraitActorBounds['face'] } {
    // PixiJS 中 Y 轴向下，boundsY 为头顶负坐标；脸部五官位于顶部 45% 区域内
    const headCutY = boundsY + boundsHeight * 0.45;
    const faceXs: number[] = [];
    let sumFaceY = 0;
    let minFaceX = Infinity;
    let maxFaceX = -Infinity;
    const verts: number[] = [];

    for (const slot of spine.skeleton.drawOrder) {
      const att = slot.getAttachment();
      if (!att) continue;
      const key = `${slot.data.name} ${att.name}`.toLowerCase();
      if (!/(eye|mouth|brow|face|nose|cheek)/.test(key)) continue;

      if (att instanceof RegionAttachment) {
        verts.length = 8;
        att.computeWorldVertices(slot, verts, 0, 2);
      } else if (att instanceof MeshAttachment) {
        const len = att.worldVerticesLength || 0;
        if (len < 2) continue;
        verts.length = len;
        att.computeWorldVertices(slot, 0, len, verts, 0, 2);
      } else {
        continue;
      }

      let sumX = 0;
      let sumY = 0;
      const count = verts.length / 2;
      for (let i = 0; i < verts.length; i += 2) {
        sumX += verts[i];
        sumY += verts[i + 1];
      }
      if (count > 0 && sumY / count <= headCutY) {
        faceXs.push(sumX / count);
        sumFaceY += sumY / count;
        for (let i = 0; i < verts.length; i += 2) {
          minFaceX = Math.min(minFaceX, verts[i]);
          maxFaceX = Math.max(maxFaceX, verts[i]);
        }
      }
    }

    if (faceXs.length === 0) return { x: 0 };
    const avg = faceXs.reduce((a, b) => a + b, 0) / faceXs.length;
    const limit = Math.max(120, boundsWidth * 0.22);
    const x = Math.max(-limit, Math.min(limit, avg));
    const fromTop = sumFaceY / faceXs.length - boundsY;
    // Hints are optional: an unusually broad attachment (hair/prop in a
    // generic "face" slot) is not enough to switch to paired eye alignment.
    if (fromTop < 0 || maxFaceX - minFaceX > boundsWidth * 0.65) return { x };
    return { x, face: { fromTop, left: Math.max(0, x - minFaceX), right: Math.max(0, maxFaceX - x) } };
  }

  private pickAnimation(data: Spine['skeleton']['data'], requested: string): string {
    if (data.findAnimation(requested)) return requested;
    const stripped = requested.replace(/\d+$/, '');
    if (stripped && data.findAnimation(stripped)) return stripped;
    if (data.findAnimation('idle')) return 'idle';
    return data.animations[0]?.name || 'idle';
  }

  private updatePortraitActors(frame: PortraitActorFrame, ease: number): void {
    const actors = [];
    for (const slot of this.activeActors.values()) {
      const neutral = slot.portraitPose;
      if (!neutral) continue;
      neutral.x += (slot.targetX - neutral.x) * ease;
      neutral.y += (slot.targetY - neutral.y) * ease;
      neutral.scale += (slot.targetScale - neutral.scale) * ease;
      actors.push({ slot, bounds: slot.portraitBounds, pose: neutral, opacity: slot.spine.alpha });
    }
    const d = this.portraitDuet;
    // A new line may still be loading its background. Keep the current
    // joint pose until the actual on-screen instances or their slots change.
    if (actors.length === 2 && this.activeActors.size === 2 && d?.stable && this.actorsLayer.visible &&
        d.left.slotIndex === 0 && d.right.slotIndex === 1 &&
        actors.every(({ slot }) => slot === d.left || slot === d.right) &&
        d.left.portraitPose && d.right.portraitPose && d.left.staticPortraitEnvelope && d.right.staticPortraitEnvelope &&
        [d.left, d.right].every(({ spine }) => spine.rotation === 0 && spine.skew.x === 0 && spine.skew.y === 0)) {
      const joint = composeAnonymousPortraitDuet(frame,
        { local: d.left.staticPortraitEnvelope, neutral: d.left.portraitPose, mediumScale: d.left.targetScale },
        { local: d.right.staticPortraitEnvelope, neutral: d.right.portraitPose, mediumScale: d.right.targetScale },
        this.camCurrent);
      if (joint) {
        for (const [i, slot] of [d.left, d.right].entries()) {
          slot.spine.position.set(joint[i].x, joint[i].y);
          slot.spine.scale.set(joint[i].scale);
        }
        return;
      }
    }
    const pair = actors.length === 2 ? composePortraitPair(frame, actors[0], actors[1], this.camCurrent) : null;
    const shot = this.portraitShot;
    if (pair && shot && this.actorsLayer.visible &&
        actors.every(({ slot }) => shot.cast.includes(slot))) {
      const [left, right] = shot.cast;
      const bounds = [left.portraitBounds, right.portraitBounds] as const;
      const from = shot.from ? composePortraitShot(frame, bounds, this.camCurrent, shot.from) : null;
      const to = shot.to ? composePortraitShot(frame, bounds, this.camCurrent, shot.to) : null;
      if (from || to) {
        const progress = this.camDuration <= 0.05 ? 1 : 1 - (1 - this.camElapsed / this.camDuration) ** 3;
        const fade = Math.min(left.spine.alpha, right.spine.alpha);
        for (const [i, { slot }] of actors.entries()) {
          const j = slot === left ? 0 : 1;
          const pose = blendPortraitShot(pair[i], blendPortraitShot(from?.[j] ?? pair[i], to?.[j] ?? pair[i], progress), fade);
          slot.spine.position.set(pose.x, pose.y);
          slot.spine.scale.set(pose.scale);
        }
        return;
      }
    }
    for (const [i, actor] of actors.entries()) {
      const composed = pair?.[i] ?? composePortraitPose(frame, actor.bounds, actor.pose, this.camCurrent);
      actor.slot.spine.position.set(composed.x, composed.y);
      actor.slot.spine.scale.set(composed.scale);
    }
  }

  private tick(deltaFrames: number): void {
    const dt = deltaFrames / 60;

    // 1. 镜头插值
    if (this.camDuration > 0 && this.camElapsed < this.camDuration) {
      this.camElapsed = Math.min(this.camDuration, this.camElapsed + dt);
      const t = this.camElapsed / this.camDuration;
      const ease = 1 - Math.pow(1 - t, 3);
      this.camCurrent.scale = this.camStart.scale + (this.camTarget.scale - this.camStart.scale) * ease;
      this.camCurrent.x = this.camStart.x + (this.camTarget.x - this.camStart.x) * ease;
      this.camCurrent.y = this.camStart.y + (this.camTarget.y - this.camStart.y) * ease;
    }
    this.cameraLayer.scale.set(this.camCurrent.scale);
    const w = this.app.screen.width;
    const h = this.app.screen.height;
    this.cameraLayer.position.set(w / 2 + this.camCurrent.x, h / 2 + this.camCurrent.y);

    // 2. 遮罩平滑
    this.blackoutAlpha += (this.blackoutTarget - this.blackoutAlpha) * Math.min(1, dt * 10);
    this.blackoutOverlay.alpha = this.blackoutAlpha;
    this.blackoutOverlay.visible = this.blackoutAlpha > 0.01;

    if (this.fadeAlpha > 0) {
      this.fadeAlpha = Math.max(0, this.fadeAlpha - dt * 1.9);
    }
    this.fadeOverlay.alpha = this.fadeAlpha;
    this.fadeOverlay.visible = this.fadeAlpha > 0.01;

    this.vignetteOverlay.alpha += (this.vignetteAlpha - this.vignetteOverlay.alpha) * Math.min(1, dt * 8);
    this.vignetteOverlay.visible = this.vignetteOverlay.alpha > 0.01;

    // 3. 演员位移动画与 Track 1 实时语音口型
    const voiceAmp = this.audio.getVoiceAmplitude();
    const isVoiceOn = this.audio.getIsVoicePlaying();
    this.mouthTimer += dt;
    const mouthShapes = ['talk_a', 'talk_i', 'talk_u', 'talk_a'];

    const easePose = Math.min(1, dt * 10);
    // Ease in camera-local space before making the final screen-space composition.
    if (this.portraitFrame) this.updatePortraitActors(this.portraitFrame, easePose);
    for (const slot of this.activeActors.values()) {
      if (this.portraitFrame && !slot.portraitPose) continue; // Wait until the full cast is laid out.
      slot.spine.alpha = Math.min(1, slot.spine.alpha + dt * 5.5);
      if (!this.portraitFrame) {
        slot.spine.x += (slot.targetX - slot.spine.x) * easePose;
        slot.spine.y += (slot.targetY - slot.spine.y) * easePose;
        const curScale = slot.spine.scale.x || slot.targetScale;
        slot.spine.scale.set(curScale + (slot.targetScale - curScale) * easePose);
      }

      if (slot.hasTalkAnims) {
        if (slot.isSpeaking && isVoiceOn && voiceAmp > 0.09) {
          if (this.mouthTimer > 0.12) {
            this.mouthTimer = 0;
            this.mouthCycleIndex = (this.mouthCycleIndex + 1) % mouthShapes.length;
            const targetMouth = mouthShapes[this.mouthCycleIndex];
            if (slot.currentMouthAnim !== targetMouth) {
              slot.currentMouthAnim = targetMouth;
              try {
                slot.spine.state.setAnimation(1, targetMouth, true);
              } catch {
                // 忽略个别模型口型轨差异
              }
            }
          }
        } else if (slot.currentMouthAnim !== null) {
          slot.currentMouthAnim = null;
          try {
            slot.spine.state.setEmptyAnimation(1, 0.12);
          } catch {
            // 忽略
          }
        }
      }
    }
  }
}

/**
 * 相册弹窗内的独立动态 CG（twoxtwo1 / twoxtwo2）实时预览器
 */
export class DynamicCgPreview {
  private app: Application;
  private hostEl: HTMLElement;
  private cgSpine: Spine | null = null;
  private fitMode: 'contain' | 'cover';

  constructor(hostEl: HTMLElement, fitMode: 'contain' | 'cover' = 'contain') {
    this.hostEl = hostEl;
    this.fitMode = fitMode;
    this.app = new Application({
      resizeTo: hostEl,
      backgroundColor: 0x05070d,
      backgroundAlpha: fitMode === 'cover' ? 0 : 1,
      antialias: true,
      resolution: Math.min(window.devicePixelRatio || 1, 2),
      autoDensity: true,
    });
    hostEl.appendChild(this.app.view as HTMLCanvasElement);
    this.app.renderer.on('resize', () => this.fit());
  }

  private loadToken = 0;
  private currentCgId = '';

  public async loadCg(
    id: string,
    skeletonPath: string,
    atlasPath: string,
    texturePaths: string[],
  ): Promise<void> {
    const token = ++this.loadToken;
    this.currentCgId = id;
    if (this.cgSpine) {
      this.app.stage.removeChildren();
      this.cgSpine.destroy();
      this.cgSpine = null;
    }
    const data = await loadSpineData(`cg:${id}`, skeletonPath, atlasPath, texturePaths);
    if (token !== this.loadToken) return;
    const spine = createSpineInstance(data);
    const anim = data.findAnimation('idle') ? 'idle' : data.animations[0]?.name;
    if (anim) spine.state.setAnimation(0, anim, true);
    this.cgSpine = spine;
    this.app.stage.addChild(spine);
    this.fit();
  }

  private fit(): void {
    if (!this.cgSpine) return;
    const w = this.app.screen.width;
    const h = this.app.screen.height;
    const data = this.cgSpine.skeleton.data;
    const refW = data.width > 100 ? data.width : 1920;
    const refH = data.height > 100 ? data.height : 1080;
    const isFullSquareCg = this.currentCgId === 'twoxtwo2';
    const isLandscapeSquare = this.fitMode === 'cover' && isFullSquareCg && w > h;
    // cover 模式：
    // - twoxtwo1 顶部含留白且背景宽幅，直接 cover 贴底；
    // - twoxtwo2 为 1:1 近景构图：横屏按高度完整展示（两侧由虚化背景承接，不强行放大裁切人物），竖屏按 cover 居中。
    const scale =
      this.fitMode === 'cover'
        ? isLandscapeSquare
          ? (h / refH) * 1.02
          : Math.max(w / refW, h / refH) * (isFullSquareCg ? 1.04 : 1.12)
        : Math.min(w / refW, h / refH);
    this.cgSpine.scale.set(scale);
    const drawW = refW * scale;
    const drawH = refH * scale;
    const xPos =
      this.fitMode === 'cover'
        ? isLandscapeSquare
          ? Math.min(w - drawW * 0.5, Math.max(drawW * 0.5, w * 0.58))
          : Math.max(w - drawW * 0.5, Math.min(w * 0.53, drawW * 0.5))
        : w / 2;
    const yOffset =
      this.fitMode === 'cover'
        ? isLandscapeSquare
          ? h + (drawH - h) * 0.5
          : isFullSquareCg
            ? Math.max(h, Math.min(drawH, drawH * 0.87))
            : h + drawH * 0.04
        : h - (h - drawH) / 2;
    this.cgSpine.position.set(xPos, yOffset);
    // 横屏展示 1:1 壁纸 2 时对左右边界做柔和羽化，与两侧虚化底图自然融合
    if (isLandscapeSquare) {
      const leftPct = Math.max(0, ((xPos - drawW * 0.5) / w) * 100);
      const rightPct = Math.min(100, ((xPos + drawW * 0.5) / w) * 100);
      const feather = 7;
      const mask = `linear-gradient(90deg, transparent ${leftPct.toFixed(1)}%, #000 ${Math.min(rightPct, leftPct + feather).toFixed(1)}%, #000 ${Math.max(leftPct, rightPct - feather).toFixed(1)}%, transparent ${rightPct.toFixed(1)}%)`;
      this.hostEl.style.maskImage = mask;
      this.hostEl.style.webkitMaskImage = mask;
    } else {
      this.hostEl.style.maskImage = '';
      this.hostEl.style.webkitMaskImage = '';
    }
  }

  public destroy(): void {
    this.loadToken++;
    this.app.destroy(true, { children: true });
  }
}
