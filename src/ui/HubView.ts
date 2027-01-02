import { AudioController } from '../core/audio';
import { assetUrl, toggleFullscreen } from '../platform';
import { ProgressStore, escapeHtml } from '../core/store';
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
 * - 提供剧情流程图、背包、图鉴/动态CG、进度与教程、BlaBla 聊天、点唱机与设置入口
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
  private activeCgIndex = 0;
  private onFullscreenChange: (() => void) | null = null;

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
    // 每次进入主菜单默认随机选择一套动态壁纸；若当前会话手动切过则沿用
    const cgCount = Object.keys(this.manifest.cg).length;
    try {
      const saved = sessionStorage.getItem('nikke_hub_cg_idx');
      if (saved !== null && Number.isInteger(Number(saved)) && Number(saved) >= 0) {
        this.activeCgIndex = Number(saved);
      } else if (cgCount > 1) {
        this.activeCgIndex = Math.floor(Math.random() * cgCount);
      }
    } catch {
      if (cgCount > 1) this.activeCgIndex = Math.floor(Math.random() * cgCount);
    }
    this.render();
  }

  public render(): void {
    this.cleanupPreview();
    const ratio = this.store.getCompletionRatio();
    const completed = this.store.state.completedNodes.length;
    const total = this.manifest.nodes.length;
    const prologue = this.manifest.nodes.find(node => node.groupKey === 'event_twoxtwolove_1ch_prologue');
    const prologueTitle = this.store.state.settings.language === 'ja'
      ? prologue?.titleJa || prologue?.titleZh
      : prologue?.titleZh;
    const latestSlot = [...this.store.state.slots].sort((a, b) => b.savedAt.localeCompare(a.savedAt))[0];

    const cgKeys = Object.keys(this.manifest.cg);
    const cgIdx = cgKeys.length > 0 ? this.activeCgIndex % cgKeys.length : 0;
    const activeCgId = cgKeys[cgIdx] || 'twoxtwo1';
    const isBgmActive = !!this.audio.getCurrentBgmKey();
    const isFsActive = typeof document !== 'undefined' && !!document.fullscreenElement;

    const getFallbackBg = (cgId: string) =>
      (cgId === 'twoxtwo2'
        ? this.manifest.uiImages['ui_event_bg_2x2love_part2']
        : this.manifest.uiImages['ui_event_bg_2x2love_part1']) ||
      this.manifest.uiImages['ui_event_bg_2x2love_part1'] ||
      this.manifest.album[0]?.imagePath ||
      '';
    const fallbackBg = getFallbackBg(activeCgId);
    this.container.innerHTML = `
      <div class="hub-screen is-entering" data-cg="${activeCgId}">
        <div class="hub-bg-fallback" id="hub-bg-fallback" style="${fallbackBg ? `background-image:url('${assetUrl(fallbackBg)}')` : ''}"></div>
        <div class="hub-bg-cg" id="hub-bg-cg" data-cg="${activeCgId}"></div>
        <div class="hub-scrim"></div><div class="hub-vignette"></div>

        <header class="hub-header">
          <div class="hub-brand">
            <span class="hub-brand__tag"><i class="hub-brand__bar"></i>SCHOOL DAYS  /  02 × 02</span>
            <h1 class="hub-brand__title">2×2 LOVE</h1>
            <p class="hub-brand__sub">双倍心跳 · 剧情回忆</p>
          </div>
          <div class="hub-header__actions">
            <button class="btn-outline hub-tool-btn ${isBgmActive ? 'is-active' : ''}" id="hub-bgm-btn" aria-pressed="${isBgmActive}">${isBgmActive ? '♫ 播放中' : '♪ 主题曲'}</button>
            ${cgKeys.length > 1 ? `<button class="btn-outline hub-tool-btn" id="hub-bg-btn" title="切换主菜单动态壁纸">✦ 壁纸 ${cgIdx + 1}/${cgKeys.length}</button>` : ''}
            ${window.nikkeHost || document.fullscreenEnabled ? `<button class="btn-outline hub-tool-btn" id="hub-fullscreen-btn">${isFsActive ? '退出全屏' : '全屏'}</button>` : ''}
          </div>
        </header>

        <main class="hub-main">
          <div class="hub-status-card">
            <div class="hub-status-row">
              <span class="hub-status-label">心动足迹</span>
              <strong>${completed} / ${total} 节点 · ${ratio}%</strong>
            </div>
            <div class="hub-progress-bar" role="progressbar" aria-label="剧情达成率" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${ratio}">
              <div class="hub-progress-bar__fill" style="width:${ratio}%"></div>
            </div>
          </div>

          <div class="hub-cta-row">
            <button class="btn-hero" id="hub-flow-btn">
              <span class="btn-hero__body">
                <span class="btn-hero__main">剧情地图</span>
                <span class="btn-hero__sub">Part 1 · Part 2 · 隐藏结局</span>
              </span>
              <span class="btn-hero__arrow" aria-hidden="true">→</span>
            </button>
            ${
              latestSlot
                ? `<button class="btn-secondary-hero" id="hub-continue-btn">
                     <span>继续存档 #${latestSlot.id}</span>
                     <small>${escapeHtml(latestSlot.sceneTitle)} (第 ${latestSlot.lineIndex + 1} 句)</small>
                   </button>`
                : `<button class="btn-secondary-hero" id="hub-prologue-btn" ${prologue ? '' : 'disabled'}>
                     <span>从序章开始</span>
                     <small>${escapeHtml(prologueTitle || '')}</small>
                   </button>`
            }
          </div>
        </main>

        <nav class="hub-dock" aria-label="活动功能">
          <button class="dock-btn" id="dock-items" style="--i:1"><span class="dock-btn__icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="M8 7V5a4 4 0 0 1 8 0v2M4 7h16l1 14H3zM8 11v2m8-2v2"/></svg></span>
            <span class="dock-btn__title">背包道具</span>
            <span class="dock-btn__meta">${this.store.state.ownedItems.length} / ${this.manifest.items.length}</span>
          </button>
          <button class="dock-btn" id="dock-album" style="--i:2"><span class="dock-btn__icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="M3 4h18v16H3zM3 17l6-6 4 4 3-3 5 5M16 8h.1"/></svg></span>
            <span class="dock-btn__title">回忆图鉴</span>
            <span class="dock-btn__meta">${this.manifest.album.length} 静图 + ${Object.keys(this.manifest.cg).length} CG</span>
          </button>
          <button class="dock-btn" id="dock-mission" style="--i:3"><span class="dock-btn__icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="M2 8h20v4H2zM4 12v9h16v-9M12 8v13M12 8C0 8 8-4 12 8C16-4 24 8 12 8"/></svg></span>
            <span class="dock-btn__title">进度与教程</span>
            <span class="dock-btn__meta">${this.manifest.rewards.length} 档 · ${this.manifest.tutorials.length} 教程</span>
          </button>
          <button class="dock-btn" id="dock-supp" style="--i:4"><span class="dock-btn__icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="M3 4h18v13H10l-6 4v-4H3zM7 10h10"/></svg></span>
            <span class="dock-btn__title">BlaBla 聊天</span>
            <span class="dock-btn__meta">${this.manifest.supplemental.filter((s) => s.category === 'messenger').length} 段对话</span>
          </button>
          <button class="dock-btn" id="dock-settings" style="--i:5"><span class="dock-btn__icon" aria-hidden="true"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="M10 17V5l11-2v12M10 17a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0M21 15a3.5 3 0 1 1-7 0 3.5 3 0 1 1 7 0"/></svg></span>
            <span class="dock-btn__title">设置与点唱机</span>
            <span class="dock-btn__meta">${Object.keys(this.manifest.bgm).length} 首 BGM</span>
          </button>
        </nav>

        <div id="hub-modal-host" hidden></div>
      </div>
    `;

    this.modalHost = this.container.querySelector('#hub-modal-host');

    // 挂载主界面实时动态 CG（随机初始化，支持右上角切换）
    const hubRoot = this.container.querySelector<HTMLElement>('.hub-screen');
    const bgFallbackEl = this.container.querySelector<HTMLElement>('#hub-bg-fallback');
    const cgHost = this.container.querySelector('#hub-bg-cg') as HTMLElement | null;
    const mountCg = (idx: number) => {
      if (!cgHost || cgKeys.length === 0) return;
      const cg = this.manifest.cg[cgKeys[idx % cgKeys.length]];
      if (!cg) return;
      cgHost.dataset.cg = cg.id;
      if (hubRoot) hubRoot.dataset.cg = cg.id;
      if (bgFallbackEl) {
        const fb = getFallbackBg(cg.id);
        bgFallbackEl.style.backgroundImage = fb ? `url('${assetUrl(fb)}')` : '';
      }
      if (!this.bgPreview) {
        this.bgPreview = new DynamicCgPreview(cgHost, 'cover');
      }
      void this.bgPreview.loadCg(cg.id, cg.skeletonPath, cg.atlasPath, cg.texturePaths);
    };
    mountCg(cgIdx);

    // 活动主 BGM（支持播放/停止切换与状态高亮）
    const themeBgmKey =
      Object.keys(this.manifest.bgm).find((k) => k.includes('2x2love') && !k.includes('intro')) ||
      Object.keys(this.manifest.bgm)[0];

    const bgmBtn = this.container.querySelector<HTMLButtonElement>('#hub-bgm-btn');
    const syncBgmBtn = () => {
      if (!bgmBtn) return;
      const playing = !!this.audio.getCurrentBgmKey();
      bgmBtn.classList.toggle('is-active', playing);
      bgmBtn.setAttribute('aria-pressed', String(playing));
      bgmBtn.textContent = playing ? '♫ 播放中' : '♪ 主题曲';
    };

    bgmBtn?.addEventListener('click', () => {
      this.audio.playUiSfx('uis_button', { gain: 0.65 });
      if (this.audio.getCurrentBgmKey()) {
        this.audio.stopBgm();
      } else if (themeBgmKey) {
        this.audio.playExplicitBgm(themeBgmKey);
      }
      syncBgmBtn();
    });

    const bgBtn = this.container.querySelector<HTMLButtonElement>('#hub-bg-btn');
    bgBtn?.addEventListener('click', () => {
      if (cgKeys.length < 2) return;
      this.audio.playUiSfx('uis_button', { gain: 0.65 });
      this.activeCgIndex = (this.activeCgIndex + 1) % cgKeys.length;
      try {
        sessionStorage.setItem('nikke_hub_cg_idx', String(this.activeCgIndex));
      } catch {
        /* 忽略 */
      }
      bgBtn.textContent = `✦ 壁纸 ${this.activeCgIndex + 1}/${cgKeys.length}`;
      mountCg(this.activeCgIndex);
    });

    const fsBtn = this.container.querySelector<HTMLButtonElement>('#hub-fullscreen-btn');
    const syncFsBtn = () => {
      if (!fsBtn) return;
      const active = !!document.fullscreenElement;
      fsBtn.classList.toggle('is-active', active);
      fsBtn.textContent = active ? '退出全屏' : '全屏';
    };
    this.onFullscreenChange = syncFsBtn;
    document.addEventListener('fullscreenchange', syncFsBtn);

    fsBtn?.addEventListener('click', () => {
      this.audio.playUiSfx('uis_button', { gain: 0.65 });
      void toggleFullscreen().catch(console.warn);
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
      if (!prologue) return;
      this.audio.playUiSfx('uis_button', { gain: 0.72 });
      this.destroy();
      this.onContinueSave(prologue.groupKey, 0, []);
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
    if (this.onFullscreenChange) {
      document.removeEventListener('fullscreenchange', this.onFullscreenChange);
      this.onFullscreenChange = null;
    }
    if (this.bgPreview) {
      this.bgPreview.destroy();
      this.bgPreview = null;
    }
  }

  public destroy(): void {
    this.cleanupPreview();
  }
}
