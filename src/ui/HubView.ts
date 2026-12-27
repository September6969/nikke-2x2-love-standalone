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
    const lang = this.store.state.settings.language;
    const isJa = lang === 'ja';
    const messengerCount = this.manifest.supplemental.filter((s) => s.category === 'messenger').length;
    const latestSlot = [...this.store.state.slots].sort((a, b) => b.savedAt.localeCompare(a.savedAt))[0];

    // 尝试找活动封面/背景兜底图与货币图标
    const fallbackBg =
      this.manifest.uiImages['ui_event_bg_2x2love_part1'] ||
      this.manifest.album[0]?.imagePath ||
      '';
    const currencyIcon = this.manifest.uiImages['icn_event_story_currency_twoxtwolove'];
    const ticketIcon = this.manifest.uiImages['icn_event_story_ticket_twoxtwolove'];

    // 尝试自动匹配活动主 BGM（优先原版主界面曲目 Between the lines of us）
    const themeBgmKey =
      Object.keys(this.manifest.bgm).find((k) => k === 'event_bgm_2x2love_menu_a') ||
      Object.keys(this.manifest.bgm).find((k) => k.includes('2x2love') && !k.includes('intro')) ||
      Object.keys(this.manifest.bgm)[0];
    const isBgmPlaying = !!this.audio.getCurrentBgmKey();

    // 柔和樱花漂浮氛围微粒（纯 CSS 动画，不遮挡角色）
    const petalsHtml = Array.from({ length: 8 }, (_, i) => `<span class="hub-petal" style="--p:${i + 1}"></span>`).join('');

    this.container.innerHTML = `
      <div class="hub-screen is-entering">
        <div class="hub-bg-fallback" style="${fallbackBg ? `background-image:url('${assetUrl(fallbackBg)}')` : ''}"></div>
        <div class="hub-bg-cg" id="hub-bg-cg"></div>
        <div class="hub-scrim"></div>
        <div class="hub-petals" aria-hidden="true">${petalsHtml}</div>

        <header class="hub-header">
          <div class="hub-brand">
            <span class="hub-brand__tag"><i class="hub-brand__dot"></i>${isJa ? 'NIKKE · イベントアーカイブ' : 'NIKKE · 特别活动档案'}</span>
            <h1 class="hub-brand__title">2<span class="hub-brand__x">×</span>2 LOVE</h1>
            <p class="hub-brand__sub">${isJa ? 'ダブルハートビート · アルカナ & プリバティ' : '双倍心跳 · 阿尔卡娜 & 普丽瓦蒂'}</p>
          </div>
          <div class="hub-header__actions">
            <div class="hub-currency-pill">
              ${ticketIcon ? `<img src="${assetUrl(ticketIcon)}" alt="" />` : ''}
              ${currencyIcon ? `<img src="${assetUrl(currencyIcon)}" alt="" />` : ''}
              <span>${isJa ? 'クリア' : '已完成'} <strong>${completed}</strong>/${total}</span>
            </div>
            <button class="btn-outline hub-bgm-btn ${isBgmPlaying ? 'is-active' : ''}" id="hub-bgm-btn">
              <span class="eq-bars" aria-hidden="true"><i></i><i></i><i></i></span>
              <span class="hub-bgm-btn__label">${isBgmPlaying ? (isJa ? '再生中' : '播放中') : isJa ? 'テーマ曲' : '主题曲'}</span>
            </button>
            <button class="btn-outline hub-fullscreen-btn" id="hub-fullscreen-btn">${isJa ? '全画面' : '全屏'}</button>
          </div>
        </header>

        <main class="hub-main">
          <div class="hub-status-card">
            <div class="hub-status-row">
              <span class="hub-status-label">${isJa ? 'ストーリー達成率' : '剧情达成率'}</span>
              <strong class="hub-status-val">${completed} / ${total} <em>${ratio}%</em></strong>
            </div>
            <div class="hub-progress-bar">
              <div class="hub-progress-bar__fill" style="width:${ratio}%"></div>
            </div>
            <div class="hub-stats">
              <span>${isJa ? 'アイテム' : '道具'} <strong>${this.store.state.ownedItems.length}</strong>/${this.manifest.items.length}</span>
              <span class="hub-stats__dot">·</span>
              <span>${isJa ? 'アルバム' : '图鉴'} <strong>${this.store.state.unlockedAlbums.length}</strong>/${this.manifest.album.length}</span>
              <span class="hub-stats__dot">·</span>
              <span>${isJa ? 'ボイス' : '配音'} <strong>1,904</strong> ${isJa ? '件' : '条'}</span>
            </div>
          </div>

          <div class="hub-cta-row">
            <button class="btn-hero" id="hub-flow-btn">
              <span class="btn-hero__main">${isJa ? 'ストーリーフローへ' : '进入剧情流程图'}</span>
              <span class="btn-hero__sub">${isJa ? 'Part 1 · Part 2 · 隠しエンド' : 'Part 1 · Part 2 · 隐藏结局'}</span>
            </button>
            ${
              latestSlot
                ? `<button class="btn-secondary-hero is-has-save" id="hub-continue-btn">
                     <span>${isJa ? `セーブ再開 #${latestSlot.id}` : `继续存档 #${latestSlot.id}`}</span>
                     <small>${latestSlot.sceneTitle} · ${isJa ? `${latestSlot.lineIndex + 1} 行目` : `第 ${latestSlot.lineIndex + 1} 句`}</small>
                   </button>`
                : `<button class="btn-secondary-hero" id="hub-prologue-btn">
                     <span>${isJa ? 'プロローグから' : '从序章开始'}</span>
                     <small>${isJa ? '青春の真っ只中' : '青春的中心'}</small>
                   </button>`
            }
          </div>
        </main>

        <div class="hub-dock-wrap">
          <nav class="hub-dock">
            <button class="dock-btn" id="dock-items">
              <svg class="dock-btn__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 7h12l1 13H5L6 7Z"/><path d="M9 7V5a3 3 0 0 1 6 0v2"/></svg>
              <span class="dock-btn__text">
                <span class="dock-btn__title">${isJa ? 'バッグ' : '背包道具'}</span>
                <span class="dock-btn__meta">${this.store.state.ownedItems.length} / ${this.manifest.items.length}</span>
              </span>
            </button>
            <span class="hub-dock-sep" aria-hidden="true"></span>
            <button class="dock-btn" id="dock-album">
              <svg class="dock-btn__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="m21 15-5-5L5 20"/></svg>
              <span class="dock-btn__text">
                <span class="dock-btn__title">${isJa ? 'アルバム' : '图鉴 & CG'}</span>
                <span class="dock-btn__meta">${this.manifest.album.length} ${isJa ? '枚 · 2 動画' : '静图 · 2 动态'}</span>
              </span>
            </button>
            <span class="hub-dock-sep" aria-hidden="true"></span>
            <button class="dock-btn" id="dock-mission">
              <svg class="dock-btn__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 2l2.9 6.26L22 9.27l-5 4.87L18.2 21 12 17.77 5.8 21 7 14.14 2 9.27l7.1-1.01L12 2Z"/></svg>
              <span class="dock-btn__text">
                <span class="dock-btn__title">${isJa ? '報酬・ガイド' : '奖励与教程'}</span>
                <span class="dock-btn__meta">${this.manifest.rewards.length} ${isJa ? '段階' : '档'} · ${this.manifest.tutorials.length} ${isJa ? '件' : '教程'}</span>
              </span>
            </button>
            <span class="hub-dock-sep" aria-hidden="true"></span>
            <button class="dock-btn" id="dock-supp">
              <svg class="dock-btn__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21 12a8 8 0 0 1-8 8H5l-2 2V12a8 8 0 0 1 18 0Z"/><path d="M8 11h8M8 14h5"/></svg>
              <span class="dock-btn__text">
                <span class="dock-btn__title">BlaBla</span>
                <span class="dock-btn__meta">${messengerCount} ${isJa ? '件のトーク' : '段对话'}</span>
              </span>
            </button>
            <span class="hub-dock-sep" aria-hidden="true"></span>
            <button class="dock-btn" id="dock-settings">
              <svg class="dock-btn__icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="2.5"/><path d="M12 3v3M12 18v3"/></svg>
              <span class="dock-btn__text">
                <span class="dock-btn__title">${isJa ? '設定・音楽' : '设置与点唱机'}</span>
                <span class="dock-btn__meta">${Object.keys(this.manifest.bgm).length} ${isJa ? '曲' : '首原声'}</span>
              </span>
            </button>
          </nav>
        </div>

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

    const bgmBtn = this.container.querySelector('#hub-bgm-btn') as HTMLButtonElement | null;
    bgmBtn?.addEventListener('click', () => {
      this.audio.playUiSfx('uis_button', { gain: 0.65 });
      if (this.audio.getCurrentBgmKey()) {
        this.audio.stopBgm();
        bgmBtn.classList.remove('is-active');
        const lb = bgmBtn.querySelector('.hub-bgm-btn__label');
        if (lb) lb.textContent = isJa ? 'テーマ曲' : '主题曲';
      } else if (themeBgmKey) {
        this.audio.playExplicitBgm(themeBgmKey);
        bgmBtn.classList.add('is-active');
        const lb = bgmBtn.querySelector('.hub-bgm-btn__label');
        if (lb) lb.textContent = isJa ? '再生中' : '播放中';
      }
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
        showSettingsJukeboxModal(
          this.modalHost,
          this.manifest,
          this.store,
          this.audio,
          () => this.render(),
          () => this.syncHubStateAfterModal(),
        );
      }
    });
  }

  /**
   * 关闭设置弹窗后轻量同步主页文案、统计与主题曲状态（避免重挂载 Spine Canvas 闪屏）
   */
  private syncHubStateAfterModal(): void {
    const lang = this.store.state.settings.language;
    const isJa = lang === 'ja';
    const bgmPlaying = !!this.audio.getCurrentBgmKey();
    const bgmBtn = this.container.querySelector('#hub-bgm-btn');
    if (bgmBtn) {
      bgmBtn.classList.toggle('is-active', bgmPlaying);
      const lb = bgmBtn.querySelector('.hub-bgm-btn__label');
      if (lb) lb.textContent = bgmPlaying ? (isJa ? '再生中' : '播放中') : isJa ? 'テーマ曲' : '主题曲';
    }
    // 刷新统计与语言：若语言或进度发生变更则安全重绘
    const completed = this.store.state.completedNodes.length;
    const items = this.store.state.ownedItems.length;
    const albums = this.store.state.unlockedAlbums.length;
    const statText = this.container.querySelector('.hub-stats')?.textContent || '';
    const langTag = this.container.querySelector('.hub-brand__tag')?.textContent || '';
    const needLangRerender = isJa ? !langTag.includes('イベント') : langTag.includes('イベント');
    const needCountRerender =
      !statText.includes(String(items)) ||
      !statText.includes(String(albums)) ||
      !(this.container.querySelector('.hub-currency-pill')?.textContent || '').includes(String(completed));
    if (needLangRerender || needCountRerender) {
      this.render();
    }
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
