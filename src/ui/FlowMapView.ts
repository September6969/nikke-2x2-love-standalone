import { playDetailTransition, playNodeTransition } from './nodeTransition';
import { startBoardParticles, startPortraitPrism } from './BoardParticles';
import common from '../../assets/arena-ui/publicUI.json';
import prefab from '../../assets/arena-ui/prefab.json';
import { showAlbumModal, showInventoryModal, showMissionTutorialModal } from './Modals';
import layout from './flowLayout.json';
import { AudioController } from '../core/audio';
import { assetUrl } from '../platform';
import { ProgressStore } from '../core/store';
import { isPrefabLineActive } from '../core/flowLogic';
import type { FlowNode, GameManifest } from '../types';
import { showNoticeDialog } from './Modals';

interface PositionedNode {
  node: FlowNode;
  x: number;
  y: number;
  height: number;
}

interface Layer { gradient?: string; fade?: number; tint?: string; r: number[]; n: string; tile: boolean; alpha: number; sub: Layer[] }
function sprite(name: string) {
  return new URL(`../../assets/arena-ui/${name}.png`, import.meta.url).href;
}
function rect([x,y,w,h,sx,sy,angle,px,py]: number[]) {
  return `left:${x}px;top:${y}px;width:${w}px;height:${h}px;transform-origin:${px}% ${py}%;transform:rotate(${angle}deg) scale(${sx},${sy});`;
}
function layerHtml(layer: Layer): string {
  const fade = layer.fade === undefined ? '' : `mask-image:linear-gradient(black,rgba(0,0,0,${layer.fade}));`;
  const bg = layer.gradient ? `background:${layer.gradient};` : layer.n ? `background-image:url('${sprite(layer.n)}');background-size:${layer.tile ? 'auto' : '100% 100%'};` : '';
  const tint = layer.tint && layer.n
    ? `<i style="position:absolute;inset:0;${bg}background-color:${layer.tint};background-blend-mode:multiply;mask-image:url('${sprite(layer.n)}');mask-size:${layer.tile ? 'auto' : '100% 100%'}"></i>` : '';
  return `<div class="prefab-layer" style="${rect(layer.r)}${fade}${tint ? '' : bg}opacity:${layer.alpha}">${tint}${layer.sub.map(layerHtml).join('')}</div>`;
}

/**
 * 活动剧情流程图（Story Flow）
 * 按 columnIndex 与 lane 还原拓扑排布，支持拖拽缩放、解锁条件/道具展示与点击进入剧情。
 */
export class FlowMapView {
  private container: HTMLElement;
  private manifest: GameManifest;
  private store: ProgressStore;
  private audio: AudioController;
  private onStartNode: (groupKey: string) => void;
  private onBackHub: () => void;

  private scale = 0.82;
  private panX = 48;
  private panY = 48;
  private needsCenterY = true;
  private pointers = new Map<number, PointerEvent>();
  private pinchDistance = 0;
  private dragMoved = false;
  private dragStart = { x: 0, y: 0, panX: 0, panY: 0 };

  private canvasEl: HTMLElement | null = null;
  private viewportEl: HTMLElement | null = null;

  constructor(
    container: HTMLElement,
    manifest: GameManifest,
    store: ProgressStore,
    audio: AudioController,
    onStartNode: (groupKey: string) => void,
    onBackHub: () => void,
  ) {
    this.container = container;
    this.manifest = manifest;
    this.store = store;
    this.audio = audio;
    this.onStartNode = onStartNode;
    this.onBackHub = onBackHub;
    this.render();
  }

  private computeLayout(nodes: FlowNode[]): PositionedNode[] {
    // 两个父画布的纵向差为 4345。全部节点均由组件引用核对。
    const bounds: Record<string, number[]> = layout.nodes;
    return nodes.map(node => {
      const [cx, cy, width, height] = bounds[node.flowId];
      const offset = node.flowId >= 11051055 ? 4345 : 0;
      return { node, x: (3629.2 - width) / 2 + cx, y: cy + offset - height / 2, height };
    });
  }

  private stopEffects?: () => void;
  private stopPrism?: () => void;
  private unsubscribeStore?: () => void;
  private closeOpenSceneInfo?: () => void;
  // 忠实于 TopBarInfo：序列化 prefab 默认显示 _pageNameRoot（board_page_info），_userInfoRoot（board_user_info）为关；
  // 棱镜仅在真实状态 showUserInfo && iconPrism 同时为 true 时挂载，默认不显示、不设手动测试按钮。

  public render(): void {
    this.unsubscribeStore?.();
    this.unsubscribeStore = undefined;
    this.stopPrism?.();
    this.stopPrism = undefined;
    this.stopEffects?.();
    this.stopEffects = undefined;
    this.closeOpenSceneInfo?.();
    const lang = this.store.state.settings.language;
    const nodes = this.manifest.nodes;
    const positioned = this.computeLayout(nodes);


    const maxX = Math.max(1200, ...positioned.map((p) => p.x + 340));
    const maxY = Math.max(760, ...positioned.map((p) => p.y + 220));
    if (this.needsCenterY && positioned.length > 0) {
      this.needsCenterY = false;
      this.panX = Math.round(window.innerWidth / 2 - 1814.6 * this.scale);
      this.panY = Math.round(479.5 * this.scale);
    }

    // 从两层原版线条组中选取可见精灵，使用统一父画布坐标。
    const shift = (part: number) => part === 2 ? 4345 : 0;
    const completed = new Set(this.store.state.completedNodes);
    const done = new Set(nodes.filter(n => completed.has(n.groupKey)).map(n => n.flowId));
    // 同一句对白可以关联多个终点（如 2201/2301 共享 real_147），必须同时核对实际走过的 edge 与目标节点。
    const taken = new Set(this.store.state.traversedEdges ?? []);
    const takenEdges = this.manifest.edges.filter(e => taken.has(e.id));
    const flowIdByGroup = new Map(nodes.map(n => [n.groupKey, n.flowId]));
    const lines = prefab.lines.map(line => {
      const active = isPrefabLineActive(line, takenEdges, done, flowIdByGroup);
      const parts = line.paths[active ? 1 : 0].map(([shape,...values]) => {
        const r = values.map(Number);
        r[1] += shift(line.part);
        return `<i class="prefab-line ${shape}" style="${rect(r)}"></i>`;
      }).join('');
      return `<div class="prefab-route ${active ? 'traversed' : ''}">${parts}</div>`;
    }).join('');
    const joints = prefab.junctions.map(j => {
      const active = j.conditions.length ? j.conditions.some(id => taken.has(id))
        : j.scenes.some(id => done.has(id));
      const pieces = j.paths[active ? 1 : 0].map(piece => {
        const r = [...piece.r];
        r[1] += shift(j.part);
        return `<i class="prefab-line" style="${rect(r)}background:${piece.color};mask-image:url('${sprite(piece.n)}')"></i>`;
      });
      return `<div class="prefab-junction">${pieces.join('')}</div>`;
    }).join('');
    const markers = prefab.choices.map(([part,id,x,y]) => {
      const seen = taken.has(id);
      return `<span class="prefab-choice ${seen ? 'seen' : ''}" style="left:${x-36}px;top:${y+shift(part)-36}px"></span>`;
    }).join('');
    const cardsHtml = positioned
      .filter(({ node }) => this.store.isNodeVisible(node))
      .map(({ node, x, y, height }) => {
        const unlocked = this.store.isNodeUnlocked(node);
        const completed = this.store.isNodeCompleted(node.groupKey);
        const isHidden = node.hiddenCondition > 0 && !unlocked;
        const title = lang === 'ja' ? node.titleJa : node.titleZh;
        const thumbHtml = node.thumbnailPath
          ? `<img src="${assetUrl(node.thumbnailPath)}" alt="" loading="lazy" />`
          : `<div class="flow-card__thumb-empty">${isHidden ? 'HIDDEN' : 'STORY'}</div>`;

        const cardState = !unlocked ? 'locked' : completed ? 'completed' : 'unread';
        return `
          <div class="flow-card ${height === 74 ? 'is-short' : ''} ${unlocked ? 'is-unlocked' : 'is-locked'} ${completed ? 'is-completed' : ''} ${
            isHidden ? 'is-hidden-ep' : ''
          }" role="button" aria-label="${title}" data-flow="${node.flowId}" data-state="${cardState}" tabindex="0" data-group="${node.groupKey}" style="left:${x}px;top:${y}px;height:${height}px;">
            <div class="flow-card__thumb"><span class="flow-card__glow" aria-hidden="true"></span>${thumbHtml}</div><i class="petal"></i><i class="petal"></i><i class="petal"></i>
            <div class="flow-card__title" title="${title}"><span class="flow-card__title-text">${title}</span></div>
            ${unlocked && this.store.state.lastSeenGroup === node.groupKey ? '<span class="flow-last-mark" aria-label="上次阅读"></span>' : ''}
          </div>
        `;
      })
      .join('');

    const permille = this.store.getFlowPermille(nodes[0].groupId);
    const ending = permille === 1000;
    this.container.innerHTML = `
      <div class="flow-screen" lang="${lang}">
        <header class="flow-topbar">
          <div class="flow-topbar__left" id="flow-page-info">
            <h2 class="flow-topbar__title">${lang === 'ja' ? 'ストーリー' : '剧情流程图'}</h2>
          </div>
          <div class="flow-user-info" id="flow-user-info" hidden>
            <div class="flow-user-portrait">
              <img class="flow-portrait-img" src="${sprite('icn_placeholder_char_si')}" alt="" style="width:9.717vh;height:9.717vh;" />
              <div class="flow-prism-stage" id="flow-prism-stage" style="width:10.5982vh;height:10.5982vh;" hidden></div>
              <img class="flow-portrait-frame" src="${sprite('icn_placeholder_char_si')}" alt="" style="width:13.0056vh;height:13.0056vh;" />
            </div>
          </div>
        </header>
            <div class="flow-zoom-group">
              <button class="btn-outline" id="flow-zoom-out" title="缩小">－</button>
              <input type="range" aria-label="流程图缩放" id="flow-slider" min="30" max="150" value="${Math.round(this.scale * 100)}" />
              <span class="flow-zoom-pct" id="flow-zoom-pct">${Math.round(this.scale * 100)}%</span>
              <button class="btn-outline" id="flow-zoom-in" title="放大">＋</button>
            </div>
        <div class="flow-viewport" id="flow-viewport">
          <div class="flow-canvas" id="flow-canvas" style="width:${maxX}px;height:${maxY}px;transform:translate(${this.panX}px,${this.panY}px) scale(${this.scale});">
            <div class="prefab-background" data-board="${ending ? 'ending' : 'normal'}" style="top:${-479.5}px">${((ending ? common.ending : prefab.background) as Layer[]).map(layerHtml).join('')}</div>
            ${lines}${joints}${markers}
            ${cardsHtml}
          </div>
        </div>
        <button id="flow-back-btn" aria-label="返回活动主页">${lang === 'ja' ? '戻る' : '返回'}</button>
        <aside class="flow-actions">
          <button aria-label="进度奖励" data-panel="achievement" style="--remaining:${100-permille/10}%"><span class="arena-percent">${permille/10}%</span></button>
          <button aria-label="道具" data-panel="inventory"></button>
          <button aria-label="相册" data-panel="album"></button>
        </aside><div id="hub-modal-host" hidden></div>
      </div>
    `;

    const board = this.container.querySelector<HTMLElement>('.prefab-background')!;
    this.stopEffects = startBoardParticles(board, ending);

    // 订阅顶栏用户信息与头像棱镜真实状态（默认均为 false，不假造账号棱镜状态）。
    this.syncPortraitPrism();
    this.unsubscribeStore = this.store.subscribe(() => this.syncPortraitPrism());
    this.pointers.clear();
    this.pinchDistance = 0;
    this.viewportEl = this.container.querySelector('#flow-viewport');
    this.canvasEl = this.container.querySelector('#flow-canvas');
    const actions = { achievement: showMissionTutorialModal, album: showAlbumModal, inventory: showInventoryModal };
    for (const [key, open] of Object.entries(actions)) {
      this.container.querySelector(`[data-panel="${key}"]`)?.addEventListener('click', () => {
        open(this.container.querySelector<HTMLElement>('#hub-modal-host')!,this.manifest,this.store,this.audio);
      });
    }
    this.container.querySelector('.flow-screen')?.append(this.container.querySelector('.flow-zoom-group')!);
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.canvasEl?.animate(prefab.intro.map(([v]) => ({scale:String(v)})), {duration:(prefab.intro.length-1)*1000/60});
    }
    this.bindEvents();
  }

  private updateTransform(): void {
    if (this.canvasEl) {
      this.canvasEl.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.scale})`;
    }
    const slider = this.container.querySelector<HTMLInputElement>('#flow-slider');
    if (slider) slider.value = String(Math.round(this.scale * 100));
    const pctEl = this.container.querySelector('#flow-zoom-pct');
    if (pctEl) pctEl.textContent = `${Math.round(this.scale * 100)}%`;
  }

  private bindEvents(): void {
    const back = this.container.querySelector<HTMLButtonElement>('#flow-back-btn')!;
    const move = (frames: number[][], exit = false, start?: Keyframe) => {
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const keys: Keyframe[] = frames.map(f => ({
        transform: `translateX(${f[exit ? 1 : 0] / 10.8}vh)`, opacity: f[exit ? 0 : 1],
      }));
      if (start) {
        const opacity = Number(start.opacity);
        const index = keys.findIndex(k => Number(k.opacity) <= opacity);
        keys.splice(0, Math.max(1,index),start);
      }
      return back.animate(keys, {duration: (keys.length - 1) * 1000 / 60, fill: 'forwards'});
    };
    const entering = move(common.enter);
    back.addEventListener('click', async () => {
      if (back.disabled) return;
      back.disabled = true;
      // 快速返回时从当前画面开始退出，避免两个动画同时控制同一属性。
      const current = getComputedStyle(back);
      const start = { transform: current.transform, opacity: current.opacity };
      const interrupted = entering?.playState === 'running';
      entering?.cancel();
      await move(common.exit, true, interrupted ? start : undefined)?.finished.catch(() => {});
      if (!back.isConnected) return;
      this.audio.playUiSfx('uis_back', { gain: 0.65 });
      this.onBackHub();
    });

    const zoomAtCenter = (factor: number) => {
      const vp = this.viewportEl;
      if (!vp) return;
      const nextScale = Math.max(0.3, Math.min(1.5, this.scale * factor));
      const mx = vp.clientWidth / 2;
      const my = vp.clientHeight / 2;
      this.panX = mx - ((mx - this.panX) / this.scale) * nextScale;
      this.panY = my - ((my - this.panY) / this.scale) * nextScale;
      this.scale = nextScale;
      this.updateTransform();
    };
    const slider = this.container.querySelector<HTMLInputElement>('#flow-slider');
    slider?.addEventListener('input', () => zoomAtCenter(slider.valueAsNumber / 100 / this.scale));
    this.container.querySelector('#flow-zoom-in')?.addEventListener('click', () => zoomAtCenter(1 + 0.1 / this.scale));
    this.container.querySelector('#flow-zoom-out')?.addEventListener('click', () => zoomAtCenter(1 - 0.1 / this.scale));

    const vp = this.viewportEl;
    if (!vp) return;

    vp.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || this.pointers.size >= 2) return;
      this.pointers.set(e.pointerId, e);
      if (this.pointers.size === 1) {
        this.dragMoved = false;
        this.dragStart = { x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY };
      } else {
        this.dragMoved = true;
        this.pinchDistance = this.getPinchDistance();
      }
    });

    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerEnd);
    window.removeEventListener('pointercancel', this.handlePointerEnd);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerEnd);
    window.addEventListener('pointercancel', this.handlePointerEnd);

    vp.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.1 : 0.9;
        const nextScale = Math.max(0.3, Math.min(1.5, this.scale * factor));
        const rect = vp.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        this.panX = mx - ((mx - this.panX) / this.scale) * nextScale;
        this.panY = my - ((my - this.panY) / this.scale) * nextScale;
        this.scale = nextScale;
        this.updateTransform();
      },
      { passive: false },
    );

    this.container.querySelectorAll<HTMLElement>('.flow-card').forEach((card) => {
      card.addEventListener('keydown', e => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        this.dragMoved = false;
        card.click();
      });
      card.addEventListener('click', () => {
        if (this.dragMoved) { this.dragMoved = false; return; }
        const gk = card.dataset.group;
        if (!gk) return;
        const node = this.manifest.nodes.find((n) => n.groupKey === gk);
        if (!node) return;
        if (!this.store.isNodeUnlocked(node)) {
          this.audio.playUiSfx('nv_needselect', { gain: 0.6 });
          void showNoticeDialog({
            title: '节点尚未解锁',
            message: '请先通关前置剧情节点以正常推进路线。',
            audio: this.audio,
          });
          return;
        }
        this.audio.playUiSfx('uis_button', { gain: 0.72 });
        this.openSceneInfo(node, card);
      });
    });
  }

  // 详情面板的透明度和纵向位移取自两条动画轨的逐帧采样。
  private openSceneInfo(node: FlowNode, card: HTMLElement): void {
    this.closeOpenSceneInfo?.();
    const ja = this.store.state.settings.language === 'ja';
    const panel = document.createElement('dialog');
    panel.className = 'flow-scene-info';
    panel.setAttribute('aria-labelledby', 'flow-scene-title');
    panel.innerHTML = `<div class="modal-header"><h2 id="flow-scene-title"></h2>
      <button class="btn-ghost" aria-label="关闭">✕</button></div>
      <div class="flow-info-items"></div>
      <button class="btn-accent" id="flow-play">${ja ? '再生' : '播放剧情'}</button>`;
    panel.querySelector('h2')!.textContent = ja ? node.titleJa : node.titleZh;
    const items = panel.querySelector('.flow-info-items')!;
    for (const id of node.items) {
      const item = this.manifest.items.find(i => i.id === id);
      if (!item) continue;
      const row = document.createElement('div');
      if (item.iconPath) {
        const icon = new Image(32, 32);
        icon.src = assetUrl(item.iconPath);
        icon.alt = '';
        row.append(icon);
      }
      row.append(ja ? item.nameJa : item.nameZh);
      items.append(row);
    }
    items.classList.toggle('no-items', !items.childElementCount);
    if (!items.childElementCount) items.textContent = ja ? 'アイテムなし' : '暂无道具';
    card.setAttribute('aria-pressed', 'true');
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const duration = (prefab.select.length-1)*1000/60;
      card.querySelectorAll('.petal').forEach((el,i) => {
        el.animate(prefab.select.map(f => ({opacity:f[20-i],transform:`scale(${f[3+i*3]},${f[4+i*3]})`})),{duration});
      });
    }
    this.container.append(panel);
    const shade = document.createElement('div');
    shade.className = 'flow-shade';
    this.container.append(shade);
    const animations: Animation[] = [];
    const thumb = card.querySelector<HTMLElement>('.flow-card__thumb');
    const stopTransition = thumb && !card.classList.contains('is-short')
      ? playNodeTransition(thumb, prefab.select, matchMedia('(prefers-reduced-motion: reduce)').matches)
      : undefined;
    const title = card.querySelector<HTMLElement>('.flow-card__title');
    const stopDetail = title ? playDetailTransition(title, prefab.select, matchMedia('(prefers-reduced-motion: reduce)').matches) : undefined;
    const titleText = title?.querySelector<HTMLElement>('.flow-card__title-text');
    if (titleText && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      // _textSelectTitle 绑定 txt_num_value，轨道 15 至 17 分别是文字的 RGB。
      animations.push(titleText.animate(prefab.select.map(f => ({ color: `rgb(${f[15] * 255} ${f[16] * 255} ${f[17] * 255})` })), {
        duration: (prefab.select.length - 1) * 1000 / 60, fill: 'forwards',
      }));
    }
    const glow = card.querySelector<HTMLElement>('.flow-card__glow');
    if (glow && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      // 选中 Timeline 的第 13 轨绑定 img_bg_glow 的 CanvasGroup 透明度。
      animations.push(glow.animate(prefab.select.map(f => ({ opacity: f[13] })), {
        duration: (prefab.select.length - 1) * 1000 / 60,
        fill: 'forwards',
      }));
    }
    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      for (const anim of animations) {
        try { anim.cancel(); } catch { /* 忽略已释放动画 */ }
      }
      stopTransition?.();
      stopDetail?.();
      card.removeAttribute('aria-pressed');
      shade.remove();
      if (panel.open) panel.close();
      panel.remove();
      if (this.closeOpenSceneInfo === cleanup) this.closeOpenSceneInfo = undefined;
    };
    this.closeOpenSceneInfo = cleanup;
    panel.addEventListener('close', cleanup, { once: true });
    const animate = (frames: number[][]) => {
      const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? 0 : (frames.length - 1) * 1000 / 60;
      const endY = layout.open[layout.open.length - 1][1];
      const opts = { duration, fill: 'forwards' as const };
      const shadeAnim = shade.animate(frames.map(([, , opacity]) => ({ opacity })), opts);
      const panelAnim = panel.animate(frames.map(([opacity, y]) => ({
        opacity, transform: `translateY(${endY - y}px)`,
      })), opts);
      animations.push(shadeAnim, panelAnim);
      return panelAnim.finished.catch(() => {});
    };
    let closing = false;
    const finish = async (play: boolean) => {
      if (closing || cleaned) return;
      closing = true;
      await animate(layout.close);
      if (cleaned) return;
      // 播放前再次核对开放状态，避免面板打开期间状态变化导致进入未解锁节点。
      const canPlay = play && this.store.isNodeUnlocked(node);
      cleanup();
      if (canPlay) this.onStartNode(node.groupKey);
    };
    panel.addEventListener('cancel', e => { e.preventDefault(); void finish(false); });
    panel.querySelector('.btn-ghost')!.addEventListener('click', () => void finish(false));
    panel.querySelector('#flow-play')!.addEventListener('click', () => void finish(true));
    panel.showModal();
    void animate(layout.open);
  }

  private getPinchDistance(): number {
    const [a, b] = this.pointers.values();
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY);
  }

  private handlePointerMove = (e: PointerEvent): void => {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.set(e.pointerId, e);
    if (this.pointers.size === 2) {
      const [a, b] = this.pointers.values();
      const rect = this.viewportEl!.getBoundingClientRect();
      const distance = this.getPinchDistance();
      if (this.pinchDistance > 0 && distance > 0) {
        const scale = Math.max(0.3, Math.min(1.5, this.scale * distance / this.pinchDistance));
        const x = (a.clientX + b.clientX) / 2 - rect.left;
        const y = (a.clientY + b.clientY) / 2 - rect.top;
        this.panX = x - (x - this.panX) * scale / this.scale;
        this.panY = y - (y - this.panY) * scale / this.scale;
        this.scale = scale;
        this.updateTransform();
      }
      this.pinchDistance = distance;
      return;
    }
    const dx = e.clientX - this.dragStart.x;
    const dy = e.clientY - this.dragStart.y;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) this.dragMoved = true;
    if (!this.dragMoved) return;
    this.panX = this.dragStart.panX + dx;
    this.panY = this.dragStart.panY + dy;
    this.updateTransform();
  };

  private handlePointerEnd = (e: PointerEvent): void => {
    if (!this.pointers.delete(e.pointerId)) return;
    const [remaining] = this.pointers.values();
    if (remaining) {
      this.dragStart = {
        x: remaining.clientX, y: remaining.clientY, panX: this.panX, panY: this.panY,
      };
    }
  };

  private syncPortraitPrism(): void {
    const pageInfo = this.container.querySelector<HTMLElement>('#flow-page-info');
    const userInfo = this.container.querySelector<HTMLElement>('#flow-user-info');
    const prismStage = this.container.querySelector<HTMLElement>('#flow-prism-stage');
    if (!pageInfo || !userInfo || !prismStage) return;
    const { showUserInfo, iconPrism } = this.store.getPortraitState();
    pageInfo.hidden = showUserInfo;
    userInfo.hidden = !showUserInfo;
    if (showUserInfo && iconPrism) {
      prismStage.hidden = false;
      this.stopPrism ??= startPortraitPrism(prismStage);
    } else {
      prismStage.hidden = true;
      this.stopPrism?.();
      this.stopPrism = undefined;
    }
  }

  public destroy(): void {
    this.unsubscribeStore?.();
    this.unsubscribeStore = undefined;
    this.stopPrism?.();
    this.stopPrism = undefined;
    this.stopEffects?.();
    this.stopEffects = undefined;
    this.closeOpenSceneInfo?.();
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerEnd);
    window.removeEventListener('pointercancel', this.handlePointerEnd);
    for (const el of this.container.querySelectorAll('*')) {
      el.getAnimations().forEach(a => { try { a.cancel(); } catch { /* 忽略 */ } });
    }
    this.container.innerHTML = '';
  }
}
