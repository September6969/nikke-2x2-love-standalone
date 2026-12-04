import { AudioController, assetUrl } from '../core/audio';
import { ProgressStore } from '../core/store';
import type { FlowNode, GameManifest } from '../types';
import { showNoticeDialog } from './Modals';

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
  private isDragging = false;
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
    const lang = this.store.state.settings.language;
    const nodes = this.getFilteredNodes();
    const positioned = this.computeLayout(nodes);
    const posMap = new Map(positioned.map((p) => [p.node.groupKey, p]));

    const maxX = Math.max(1200, ...positioned.map((p) => p.x + 340));
    const maxY = Math.max(760, ...positioned.map((p) => p.y + 220));
    if (this.needsCenterY && positioned.length > 0) {
      this.needsCenterY = false;
      const firstY = positioned[0].y + 56;
      const viewH = Math.max(500, window.innerHeight - 64);
      this.panY = Math.round(viewH / 2 - firstY * this.scale);
    }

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
          <div class="flow-hint">左键拖拽画布 · 滚轮/右上角缩放 · 点击节点开始剧情</div>
        </div>
      </div>
    `;

    this.viewportEl = this.container.querySelector('#flow-viewport');
    this.canvasEl = this.container.querySelector('#flow-canvas');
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
      const nextScale = Math.max(0.32, Math.min(1.6, this.scale * factor));
      const mx = vp.clientWidth / 2;
      const my = vp.clientHeight / 2;
      this.panX = mx - ((mx - this.panX) / this.scale) * nextScale;
      this.panY = my - ((my - this.panY) / this.scale) * nextScale;
      this.scale = nextScale;
      this.updateTransform();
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

    vp.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      this.isDragging = true;
      this.dragMoved = false;
      this.dragStart = { x: e.clientX, y: e.clientY, panX: this.panX, panY: this.panY };
    });

    window.addEventListener('mousemove', this.handleMouseMove);
    window.addEventListener('mouseup', this.handleMouseUp);

    vp.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.1 : 0.9;
        const nextScale = Math.max(0.32, Math.min(1.6, this.scale * factor));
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

  private handleMouseMove = (e: MouseEvent): void => {
    if (!this.isDragging) return;
    const dx = e.clientX - this.dragStart.x;
    const dy = e.clientY - this.dragStart.y;
    if (Math.abs(dx) > 4 || Math.abs(dy) > 4) {
      this.dragMoved = true;
    }
    this.panX = this.dragStart.panX + dx;
    this.panY = this.dragStart.panY + dy;
    this.updateTransform();
  };

  private handleMouseUp = (): void => {
    this.isDragging = false;
  };

  public destroy(): void {
    window.removeEventListener('mousemove', this.handleMouseMove);
    window.removeEventListener('mouseup', this.handleMouseUp);
  }
}
