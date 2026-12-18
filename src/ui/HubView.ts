import { AudioController, assetUrl } from '../core/audio';
import { ProgressStore } from '../core/store';
import { DynamicCgPreview } from '../stage/StageRenderer';
import type { GameManifest } from '../types';
import {
  showAlbumModal,
  showInventoryModal,
  showMissionTutorialModal,
  showSettingsJukeboxModal,
  showSupplementalModal,
} from './Modals';

/**
 * 2×2 LOVE 活动主界面（Hub）：
 * - 背景实时渲染动态 CG (twoxtwo1)
 * - 提供剧情流程图、背包、图鉴/动态CG、进度奖励与教程、补充聊天与小剧场、点唱机与设置入口
 */
export class HubView {
  private container: HTMLElement;
  private manifest: GameManifest;
  private store: ProgressStore;
  private audio: AudioController;
  private onOpenFlow: () => void;
  private onContinueSave: (groupKey: string, lineIndex: number, pendingEdges: any[]) => void;

  private bgPreview: DynamicCgPreview | null = null;
  private modalHost: HTMLElement | null = null;

  constructor(
    container: HTMLElement,
    manifest: GameManifest,
    store: ProgressStore,
    audio: AudioController,
    onOpenFlow: () => void,
    onContinueSave: (groupKey: string, lineIndex: number, pendingEdges: any[]) => void,
  ) {
    this.container = container;
    this.manifest = manifest;
    this.store = store;
    this.audio = audio;
    this.onOpenFlow = onOpenFlow;
    this.onContinueSave = onContinueSave;
    this.render();
  }

  public render(): void {
    this.cleanupPreview();
    const ratio = this.store.getCompletionRatio();
    const completed = this.store.state.completedNodes.length;
    const total = this.manifest.nodes.length;
    const latestSlot = [...this.store.state.slots].sort((a, b) => b.savedAt.localeCompare(a.savedAt))[0];

    // 尝试找活动封面/背景兜底图与货币图标
    const fallbackBg =
      this.manifest.uiImages['ui_event_bg_2x2love_part1'] ||
      this.manifest.album[0]?.imagePath ||
      '';
    const currencyIcon = this.manifest.uiImages['icn_event_story_currency_twoxtwolove'];
    const ticketIcon = this.manifest.uiImages['icn_event_story_ticket_twoxtwolove'];

    this.container.innerHTML = `
      <div class="hub-screen is-entering">
        <div class="hub-bg-fallback" style="${fallbackBg ? `background-image:url('${assetUrl(fallbackBg)}')` : ''}"></div>
        <div class="hub-bg-cg" id="hub-bg-cg"></div>
        <div class="hub-scrim"></div><div class="hub-vignette"></div>

        <header class="hub-header">
          <div class="hub-brand">
            <span class="hub-brand__tag"><i class="hub-brand__bar"></i>GODDESS OF VICTORY: NIKKE // SCENARIO ARCHIVE</span>
            <h1 class="hub-brand__title">2×2 LOVE</h1>
            <p class="hub-brand__sub">双倍心跳 · 实时 Spine 4.1 独立复刻版</p>
          </div>
          <div class="hub-header__actions">
            <div class="hub-currency-pill">
              ${ticketIcon ? `<img src="${assetUrl(ticketIcon)}" alt="" />` : ''}
              ${currencyIcon ? `<img src="${assetUrl(currencyIcon)}" alt="" />` : ''}
              <span>已完成 ${completed}/${total}</span>
            </div>
            <button class="btn-outline" id="hub-bgm-btn">♪ 主题曲</button>
            <button class="btn-outline" id="hub-fullscreen-btn">全屏</button>
          </div>
        </header>

        <main class="hub-main">
          <div class="hub-status-card">
            <div class="hub-status-row">
              <span>剧情达成率</span>
              <strong>${completed} / ${total} 节点 (${ratio}%)</strong>
            </div>
            <div class="hub-progress-bar">
              <div class="hub-progress-bar__fill" style="width:${ratio}%"></div>
            </div>
            <div class="hub-stats">
              <span>道具 ${this.store.state.ownedItems.length}/${this.manifest.items.length}</span>
              <span>·</span>
              <span>图鉴 ${this.store.state.unlockedAlbums.length}/${this.manifest.album.length}</span>
              <span>·</span>
              <span>配音 1,904 条</span>
            </div>
          </div>

          <div class="hub-cta-row">
            <button class="btn-hero" id="hub-flow-btn">
              <span class="btn-hero__main">进入 STORY FLOW 流程图</span>
              <span class="btn-hero__sub">Part 1 · Part 2 · 隐藏结局</span>
            </button>
            ${
              latestSlot
                ? `<button class="btn-secondary-hero" id="hub-continue-btn">
                     <span>继续存档 #${latestSlot.id}</span>
                     <small>${latestSlot.sceneTitle} (第 ${latestSlot.lineIndex + 1} 句)</small>
                   </button>`
                : `<button class="btn-secondary-hero" id="hub-prologue-btn">
                     <span>直接从序章开始</span>
                     <small>青春的中心</small>
                   </button>`
            }
          </div>
        </main>

        <nav class="hub-dock">
          <button class="dock-btn" id="dock-items" style="--i:1"><span class="dock-btn__idx">01</span>
            <span class="dock-btn__title">背包道具</span>
            <span class="dock-btn__meta">${this.store.state.ownedItems.length} / ${this.manifest.items.length}</span>
          </button>
          <button class="dock-btn" id="dock-album" style="--i:2"><span class="dock-btn__idx">02</span>
            <span class="dock-btn__title">图鉴 & 动态CG</span>
            <span class="dock-btn__meta">${this.manifest.album.length} 静图 + 2 CG</span>
          </button>
          <button class="dock-btn" id="dock-mission" style="--i:3"><span class="dock-btn__idx">03</span>
            <span class="dock-btn__title">奖励与教程</span>
            <span class="dock-btn__meta">21 档 · 5 教程</span>
          </button>
          <button class="dock-btn" id="dock-supp" style="--i:4"><span class="dock-btn__idx">04</span>
            <span class="dock-btn__title">补充聊天/剧场</span>
            <span class="dock-btn__meta">${this.manifest.supplemental.length} 份档案</span>
          </button>
          <button class="dock-btn" id="dock-settings" style="--i:5"><span class="dock-btn__idx">05</span>
            <span class="dock-btn__title">设置与点唱机</span>
            <span class="dock-btn__meta">${Object.keys(this.manifest.bgm).length} 首 BGM</span>
          </button>
        </nav>

        <div id="hub-modal-host" hidden></div>
      </div>
    `;

    this.modalHost = this.container.querySelector('#hub-modal-host');

    // 挂载主界面实时动态 CG twoxtwo1
    const cgHost = this.container.querySelector('#hub-bg-cg') as HTMLElement | null;
    const cg1 = this.manifest.cg['twoxtwo1'];
    if (cgHost && cg1) {
      this.bgPreview = new DynamicCgPreview(cgHost, 'cover');
      void this.bgPreview.loadCg(cg1.id, cg1.skeletonPath, cg1.atlasPath, cg1.texturePaths);
    }

    // 尝试自动播放活动主 BGM（找含 2x2love 的主题曲）
    const themeBgmKey =
      Object.keys(this.manifest.bgm).find((k) => k.includes('2x2love') && !k.includes('intro')) ||
      Object.keys(this.manifest.bgm)[0];

    this.container.querySelector('#hub-bgm-btn')?.addEventListener('click', () => {
      this.audio.playUiSfx('uis_button', { gain: 0.65 });
      if (themeBgmKey) this.audio.playExplicitBgm(themeBgmKey);
    });

    const fullscreen = this.container.querySelector<HTMLButtonElement>('#hub-fullscreen-btn');
    if (fullscreen && !window.nikkeHost && !document.fullscreenEnabled) fullscreen.hidden = true;
    fullscreen?.addEventListener('click', () => {
      this.audio.playUiSfx('uis_button', { gain: 0.65 });
      if (window.nikkeHost) {
        void window.nikkeHost.toggleFullscreen();
      } else if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {});
      } else if (document.fullscreenEnabled) {
        void document.documentElement.requestFullscreen().catch(() => {});
      }
    });

    this.container.querySelector('#hub-flow-btn')?.addEventListener('click', () => {
      this.audio.playUiSfx('uis_button', { gain: 0.72 });
      this.destroy();
      this.onOpenFlow();
    });

    this.container.querySelector('#hub-continue-btn')?.addEventListener('click', () => {
      if (!latestSlot) return;
      this.audio.playUiSfx('uis_button', { gain: 0.72 });
      this.destroy();
      this.onContinueSave(latestSlot.groupKey, latestSlot.lineIndex, latestSlot.pendingFlowEdges || []);
    });

    this.container.querySelector('#hub-prologue-btn')?.addEventListener('click', () => {
      this.audio.playUiSfx('uis_button', { gain: 0.72 });
      this.destroy();
      this.onContinueSave('event_twoxtwolove_1ch_prologue', 0, []);
    });

    this.container.querySelector('#dock-items')?.addEventListener('click', () => {
      this.audio.playUiSfx('uis_button', { gain: 0.7 });
      if (this.modalHost) showInventoryModal(this.modalHost, this.manifest, this.store, this.audio);
    });
    this.container.querySelector('#dock-album')?.addEventListener('click', () => {
      this.audio.playUiSfx('uis_button', { gain: 0.7 });
      if (this.modalHost) showAlbumModal(this.modalHost, this.manifest, this.store, this.audio);
    });
    this.container.querySelector('#dock-mission')?.addEventListener('click', () => {
      this.audio.playUiSfx('uis_button', { gain: 0.7 });
      if (this.modalHost) showMissionTutorialModal(this.modalHost, this.manifest, this.store, this.audio);
    });
    this.container.querySelector('#dock-supp')?.addEventListener('click', () => {
      if (this.modalHost) showSupplementalModal(this.modalHost, this.manifest, this.store, this.audio);
    });
    this.container.querySelector('#dock-settings')?.addEventListener('click', () => {
      this.audio.playUiSfx('uis_button', { gain: 0.7 });
      if (this.modalHost) {
        showSettingsJukeboxModal(this.modalHost, this.manifest, this.store, this.audio, () => {
          this.render();
        });
      }
    });
  }

  private cleanupPreview(): void {
    if (this.bgPreview) {
      this.bgPreview.destroy();
      this.bgPreview = null;
    }
  }

  public destroy(): void {
    this.cleanupPreview();
  }
}
