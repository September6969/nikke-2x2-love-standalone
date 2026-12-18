import { AudioController, assetUrl } from '../core/audio';
import { ProgressStore } from '../core/store';
import type { FlowNode, GameManifest } from '../types';
import { showNoticeDialog } from './Modals';

interface Point {
  x: number;
  y: number;
}

function measurePinch(points: Map<number, Point>) {
  const [a, b] = points.values();
  return {
    center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    distance: Math.hypot(a.x - b.x, a.y - b.y),
  };
}

type TabMode = 'part1' | 'part2' | 'all';

interface PositionedNode {
  node: FlowNode;
  x: number;
  y: number;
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

  private tab: TabMode = 'part1';
  private scale = 0.85;
  private panX = 48;
  private panY = 48;
  private needsCenterY = true;
  private dragMoved = false;
  private viewportEvents: AbortController | null = null;
  private viewportResize: ResizeObserver | null = null;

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

  private getFilteredNodes(): FlowNode[] {
    if (this.tab === 'part1') {
      return this.manifest.nodes.filter((n) => n.difficulty === 11051);
    }
    if (this.tab === 'part2') {
      return this.manifest.nodes.filter((n) => n.difficulty >= 11061);
    }
    return this.manifest.nodes;
  }

  private computeLayout(nodes: FlowNode[]): PositionedNode[] {
    const colValues = Array.from(new Set(nodes.map((n) => n.columnIndex))).sort((a, b) => a - b);
    const colMap = new Map<number, number>();
    colValues.forEach((c, idx) => colMap.set(c, idx));

    // 同一列内按 lane/flowId 排序，对称展开纵向坐标避免连线重叠
    const byCol = new Map<number, FlowNode[]>();
    for (const n of nodes) {
      const col = colMap.get(n.columnIndex) ?? 0;
      const list = byCol.get(col) ?? [];
      list.push(n);
      byCol.set(col, list);
    }

    const colWidth = 310;
    const rowHeight = 148;
    const maxColItems = Math.max(1, ...Array.from(byCol.values()).map((l) => l.length));
    const centerY = Math.max(360, (maxColItems * rowHeight) / 2 + 80);

    const result: PositionedNode[] = [];
    for (const [col, list] of byCol.entries()) {
      list.sort((a, b) => {
        if (a.lane === b.lane) return a.flowId - b.flowId;
        return a.lane.localeCompare(b.lane);
      });
      const count = list.length;
      list.forEach((node, idx) => {
        const offsetFromCenter = idx - (count - 1) / 2;
        result.push({
          node,
          x: 80 + col * colWidth,
          y: centerY + offsetFromCenter * rowHeight,
        });
      });
    }
    return result;
  }

  public render(): void {
    this.viewportEvents?.abort();
    this.viewportResize?.disconnect();
    this.dragMoved = false;
    const lang = this.store.state.settings.language;
    const nodes = this.getFilteredNodes();
    const positioned = this.computeLayout(nodes);
    const posMap = new Map(positioned.map((p) => [p.node.groupKey, p]));

    const maxX = Math.max(1200, ...positioned.map((p) => p.x + 340));
    const maxY = Math.max(760, ...positioned.map((p) => p.y + 220));

    // 构建可见连线
    const nodeKeys = new Set(nodes.map((n) => n.groupKey));
    const visibleEdges = this.manifest.edges.filter(
      (e) => e.fromGroup && nodeKeys.has(e.fromGroup) && nodeKeys.has(e.toGroup),
    );
    // 也补充 nextGroup 直连（如序章 -> 1ch_01）
    const edgeSet = new Set(visibleEdges.map((e) => `${e.fromGroup}->${e.toGroup}`));
    const extraLinks: Array<{ from: string; to: string; requires: number[] }> = [];
    for (const n of nodes) {
      if (n.nextGroup && nodeKeys.has(n.nextGroup) && !edgeSet.has(`${n.groupKey}->${n.nextGroup}`)) {
        extraLinks.push({ from: n.groupKey, to: n.nextGroup, requires: [] });
      }
      if (n.hiddenCondition > 0) {
        const req = nodes.find((x) => x.flowId === n.hiddenCondition);
        if (req && !edgeSet.has(`${req.groupKey}->${n.groupKey}`)) {
          extraLinks.push({ from: req.groupKey, to: n.groupKey, requires: [] });
        }
      }
    }

    const svgLines = [
      ...visibleEdges.map((e) => ({
        from: e.fromGroup!,
        to: e.toGroup,
        requires: e.requires,
      })),
      ...extraLinks,
    ]
      .map((link) => {
        const p1 = posMap.get(link.from);
        const p2 = posMap.get(link.to);
        if (!p1 || !p2) return '';
        const x1 = p1.x + 236;
        const y1 = p1.y + 54;
        const x2 = p2.x;
        const y2 = p2.y + 54;
        const cx = (x1 + x2) / 2;
        const active =
          this.store.isNodeCompleted(link.from) && this.store.isNodeUnlocked(p2.node);
        const cls = active ? 'flow-edge flow-edge--active' : 'flow-edge';
        return `<path class="${cls}" d="M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}" />`;
      })
      .join('');

    const cardsHtml = positioned
      .map(({ node, x, y }) => {
        const unlocked = this.store.isNodeUnlocked(node);
        const completed = this.store.isNodeCompleted(node.groupKey);
        const isHidden = node.difficulty === 11062;
        const title = lang === 'ja' ? node.titleJa : node.titleZh;
        const thumbHtml = node.thumbnailPath
          ? `<img src="${assetUrl(node.thumbnailPath)}" alt="" loading="lazy" />`
          : `<div class="flow-card__thumb-empty">${isHidden ? 'HIDDEN' : 'STORY'}</div>`;

        const itemBadges = node.items
          .map((itemId) => {
            const item = this.manifest.items.find((i) => i.id === itemId);
            if (!item) return '';
            const owned = this.store.hasItem(itemId);
            const label = lang === 'ja' ? item.nameJa : item.nameZh;
            return `<span class="flow-card__item ${owned ? 'is-owned' : ''}" title="${label}">${
              item.iconPath ? `<img src="${assetUrl(item.iconPath)}" alt="${label}" />` : '★'
            }</span>`;
          })
          .join('');

        return `
          <div class="flow-card ${unlocked ? 'is-unlocked' : 'is-locked'} ${completed ? 'is-completed' : ''} ${
            isHidden ? 'is-hidden-ep' : ''
          }" data-group="${node.groupKey}" style="left:${x}px;top:${y}px;">
            <div class="flow-card__thumb">${thumbHtml}</div>
            <div class="flow-card__body">
              <div class="flow-card__meta">
                <span class="flow-card__lane">${node.lane.toUpperCase()}</span>
                <span class="flow-card__status">${
                  completed ? '✓ 已通关' : unlocked ? '可游玩' : '未解锁'
                }</span>
              </div>
              <div class="flow-card__title" title="${title}">${title}</div>
              <div class="flow-card__foot">
                <span class="flow-card__lines">${node.lineCount} 句</span>
                <div class="flow-card__items">${itemBadges}</div>
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    const ratio = this.store.getCompletionRatio();
    const bgKey = this.tab === 'part2' ? 'ui_event_bg_2x2love_part2' : 'ui_event_bg_2x2love_part1';
    const bgPath = this.manifest.uiImages[bgKey] || this.manifest.uiImages['ui_event_bg_2x2love_part1'];
    const ticketPath = this.manifest.uiImages['icn_event_story_ticket_twoxtwolove'];

    this.container.innerHTML = `
      <div class="flow-screen">
        ${bgPath ? `<div class="flow-bg-art" style="background-image:url('${assetUrl(bgPath)}')"></div>` : ''}
        <header class="flow-topbar">
          <div class="flow-topbar__left">
            <button class="btn-ghost" id="flow-back-btn">← 返回活动主页</button>
            <h2 class="flow-topbar__title">STORY FLOW // 剧情流程图</h2>
          </div>
          <div class="flow-tabs">
            <button class="flow-tab ${this.tab === 'part1' ? 'is-active' : ''}" data-tab="part1">STORY I (Part 1)</button>
            <button class="flow-tab ${this.tab === 'part2' ? 'is-active' : ''}" data-tab="part2">STORY II + 隐藏章</button>
            <button class="flow-tab ${this.tab === 'all' ? 'is-active' : ''}" data-tab="all">全览 (117 节点)</button>
          </div>
          <div class="flow-topbar__right">
            <span class="flow-progress">
              ${ticketPath ? `<img class="flow-ticket-icon" src="${assetUrl(ticketPath)}" alt="" />` : ''}
              进度 ${this.store.state.completedNodes.length}/${this.manifest.nodes.length} (${ratio}%)
            </span>
            <div class="flow-zoom-group">
              <button class="btn-outline" id="flow-zoom-out" title="缩小">－</button>
              <span class="flow-zoom-pct" id="flow-zoom-pct">${Math.round(this.scale * 100)}%</span>
              <button class="btn-outline" id="flow-zoom-in" title="放大">＋</button>
            </div>
            <button class="btn-outline" id="flow-reset-view">居中</button>
            <button class="btn-accent" id="flow-unlock-all">全节点自由解锁</button>
          </div>
        </header>
        <div class="flow-viewport" id="flow-viewport">
          <div class="flow-canvas" id="flow-canvas" style="width:${maxX}px;height:${maxY}px;transform:translate(${this.panX}px,${this.panY}px) scale(${this.scale});">
            <svg class="flow-svg" width="${maxX}" height="${maxY}">${svgLines}</svg>
            ${cardsHtml}
          </div>
          <div class="flow-hint">
            <span class="flow-hint__pointer">左键拖拽画布 · 滚轮/右上角缩放 · 点击节点开始剧情</span>
            <span class="flow-hint__touch">单指拖动 · 双指或 ＋/－ 缩放 · 轻触节点开始</span>
          </div>
        </div>
      </div>
    `;

    this.viewportEl = this.container.querySelector('#flow-viewport');
    this.canvasEl = this.container.querySelector('#flow-canvas');
    if (this.viewportEl) this.trackViewportSize(this.viewportEl, positioned[0]);
    this.bindEvents();
  }

  private updateTransform(): void {
    if (this.canvasEl) {
      this.canvasEl.style.transform = `translate(${this.panX}px, ${this.panY}px) scale(${this.scale})`;
    }
    const pctEl = this.container.querySelector('#flow-zoom-pct');
    if (pctEl) pctEl.textContent = `${Math.round(this.scale * 100)}%`;
  }

  private bindEvents(): void {
    this.container.querySelector('#flow-back-btn')?.addEventListener('click', () => {
      this.audio.playUiSfx('uis_back', { gain: 0.65 });
      this.onBackHub();
    });

    this.container.querySelectorAll<HTMLButtonElement>('.flow-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.audio.playUiSfx('uis_tap', { gain: 0.6 });
        this.tab = (btn.dataset.tab as TabMode) || 'part1';
        this.panX = 48;
        this.scale = this.tab === 'all' ? 0.52 : 0.82;
        this.needsCenterY = true;
        this.render();
      });
    });

    this.container.querySelector('#flow-reset-view')?.addEventListener('click', () => {
      this.audio.playUiSfx('uis_tap', { gain: 0.55 });
      this.panX = 48;
      this.scale = this.tab === 'all' ? 0.52 : 0.82;
      this.needsCenterY = true;
      this.render();
    });

    const zoomAtCenter = (factor: number) => {
      const vp = this.viewportEl;
      if (!vp) return;
      this.zoomAt(this.scale * factor, { x: vp.clientWidth / 2, y: vp.clientHeight / 2 });
    };
    this.container.querySelector('#flow-zoom-in')?.addEventListener('click', () => zoomAtCenter(1.16));
    this.container.querySelector('#flow-zoom-out')?.addEventListener('click', () => zoomAtCenter(0.86));

    this.container.querySelector('#flow-unlock-all')?.addEventListener('click', async () => {
      this.audio.playUiSfx('uis_button', { gain: 0.7 });
      await this.store.unlockAllForGallery();
      this.render();
      await showNoticeDialog({
        title: '全节点自由解锁已开启',
        message: '已解锁全部 117 个剧情节点、65 个关键道具与 54 张图鉴，现在可在流程图中任意跳转并进入任意分支选项。',
        audio: this.audio,
      });
    });

    const vp = this.viewportEl;
    if (!vp) return;

    this.bindViewportGestures(vp);

    this.container.querySelectorAll<HTMLElement>('.flow-card').forEach((card) => {
      card.addEventListener('click', () => {
        if (this.dragMoved) return;
        const gk = card.dataset.group;
        if (!gk) return;
        const node = this.manifest.nodes.find((n) => n.groupKey === gk);
        if (!node) return;
        if (!this.store.isNodeUnlocked(node)) {
          this.audio.playUiSfx('nv_needselect', { gain: 0.6 });
          void showNoticeDialog({
            title: '节点尚未解锁',
            message: '请先通关前置剧情节点以正常推进路线，或点击流程图右上角「全节点自由解锁」直接体验全部剧情。',
            audio: this.audio,
          });
          return;
        }
        this.audio.playUiSfx('uis_button', { gain: 0.72 });
        this.onStartNode(gk);
      });
    });
  }

  private bindViewportGestures(vp: HTMLElement): void {
    const events = new AbortController();
    this.viewportEvents = events;
    const opts = { signal: events.signal };
    const points = new Map<number, Point>();
    let drag: { point: Point; panX: number; panY: number } | null = null;
    const startDrag = (point: Point) => ({ point, panX: this.panX, panY: this.panY });
    const position = (e: PointerEvent): Point => {
      const rect = vp.getBoundingClientRect();
      return { x: e.clientX - rect.left, y: e.clientY - rect.top };
    };

    vp.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || points.size >= 2 || (e.pointerType === 'mouse' && points.size > 0)) return;
      const point = position(e);
      if (points.size === 0) {
        drag = startDrag(point);
        this.dragMoved = false;
      } else {
        // Any two-finger action is a map gesture, never an activation of a card.
        this.dragMoved = true;
      }
      points.set(e.pointerId, point);
      // Capture on the original target so a tap still reaches its card. Capturing
      // on the map itself would divert the synthesized click from that card.
      if (e.target instanceof Element) e.target.setPointerCapture(e.pointerId);
    }, opts);

    vp.addEventListener('pointermove', (e) => {
      if (!points.has(e.pointerId)) return;
      const point = position(e);
      if (points.size === 2) {
        const before = measurePinch(points);
        points.set(e.pointerId, point);
        const after = measurePinch(points);
        this.zoomAt(this.scale * (after.distance / Math.max(1, before.distance)), before.center, after.center);
      } else if (drag) {
        points.set(e.pointerId, point);
        const dx = point.x - drag.point.x;
        const dy = point.y - drag.point.y;
        const threshold = e.pointerType === 'mouse' ? 4 : 7;
        if (Math.abs(dx) > threshold || Math.abs(dy) > threshold) this.dragMoved = true;
        if (this.dragMoved || e.pointerType === 'mouse') {
          this.panX = drag.panX + dx;
          this.panY = drag.panY + dy;
          this.updateTransform();
        }
      }
    }, opts);

    const endPointer = (e: PointerEvent) => {
      if (!points.delete(e.pointerId)) return;
      const remaining = points.values().next().value;
      drag = remaining ? startDrag(remaining) : null;
    };
    vp.addEventListener('pointerup', endPointer, opts);
    vp.addEventListener('pointercancel', endPointer, opts);
    vp.addEventListener('lostpointercapture', endPointer, opts);
    vp.addEventListener('dragstart', (e) => e.preventDefault(), opts);
    vp.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = vp.getBoundingClientRect();
      this.zoomAt(this.scale * (e.deltaY < 0 ? 1.1 : 0.9), { x: e.clientX - rect.left, y: e.clientY - rect.top });
    }, { ...opts, passive: false });
  }

  private zoomAt(scale: number, from: Point, to = from): void {
    const nextScale = Math.max(0.32, Math.min(1.6, scale));
    this.panX = to.x - ((from.x - this.panX) / this.scale) * nextScale;
    this.panY = to.y - ((from.y - this.panY) / this.scale) * nextScale;
    this.scale = nextScale;
    this.updateTransform();
  }

  private trackViewportSize(vp: HTMLElement, first?: PositionedNode): void {
    let width = vp.clientWidth;
    let height = vp.clientHeight;
    let compact = getComputedStyle(vp).getPropertyValue('--flow-compact').trim() === '1';

    const center = (node: PositionedNode) => {
      const viewH = compact ? height : Math.max(500, window.innerHeight - 64);
      this.panY = Math.round(viewH / 2 - (node.y + 56) * this.scale);
      if (compact) this.panX = Math.min(48, Math.round(width / 2 - (node.x + 118) * this.scale));
      this.updateTransform();
    };

    if (this.needsCenterY && first) {
      this.needsCenterY = false;
      center(first);
    }

    this.viewportResize = new ResizeObserver(() => {
      const wasCompact = compact;
      const dx = vp.clientWidth - width;
      const dy = vp.clientHeight - height;
      width = vp.clientWidth;
      height = vp.clientHeight;
      compact = getComputedStyle(vp).getPropertyValue('--flow-compact').trim() === '1';
      if (compact && !wasCompact && first) {
        center(first);
      } else if (compact && (dx || dy)) {
        // Keep the current world point near the center across rotation or browser chrome changes.
        this.panX += dx / 2;
        this.panY += dy / 2;
        this.updateTransform();
      }
    });
    this.viewportResize.observe(vp);
  }

  public destroy(): void {
    this.viewportEvents?.abort();
    this.viewportResize?.disconnect();
    this.viewportEvents = null;
    this.viewportResize = null;
  }
}
