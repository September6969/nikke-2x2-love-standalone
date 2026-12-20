import { mountVolumeControls } from './VolumeControls';
import { AudioController, assetUrl, dataUrl } from '../core/audio';
import { ProgressStore, formatDisplayText } from '../core/store';
import { StageRenderer } from '../stage/StageRenderer';
import type { CompiledScene, GameManifest, MenuOption, SceneLine } from '../types';
import { showNoticeDialog } from './Modals';

interface LogEntry {
  speaker: string;
  text: string;
  voicePath: string | null;
}

/**
 * 视觉小说演出播放器视图：
 * - 挂载 StageRenderer（PixiJS + Spine 4.1 实时骨骼与口型）
 * - 支持逐句打字机演出、点击/空格推进、Auto、Skip、Log 历史、即时存档、Hide UI
 * - 完整处理句内跳转、选项菜单（含道具需求/解锁）、过场 MP4 以及分支通关结算
 */
export class VNPlayerView {
  private container: HTMLElement;
  private manifest: GameManifest;
  private store: ProgressStore;
  private audio: AudioController;
  private onExitToFlow: () => void;
  private onSwitchScene: (groupKey: string, initialLineIndex?: number) => void;

  private scene: CompiledScene | null = null;
  private lineIndex = 0;
  private stage: StageRenderer | null = null;
  private lineKeyToIndex = new Map<string, number>();

  private pendingFlowEdges: Array<{
    edgeId: number;
    toGroup: string;
    requires: number[];
    unlocks: number[];
  }> = [];

  private logs: LogEntry[] = [];
  private isAuto = false;
  private isSkip = false;
  private isUiHidden = false;
  private autoTimer: number | null = null;
  private skipTimer: number | null = null;
  private typewriterTimer: number | null = null;
  private isTyping = false;
  private fullText = '';

  private stageHostEl: HTMLElement | null = null;
  private textEl: HTMLElement | null = null;
  private speakerEl: HTMLElement | null = null;
  private dialogueBoxEl: HTMLElement | null = null;
  private menuLayerEl: HTMLElement | null = null;
  private overlayLayerEl: HTMLElement | null = null;
  private restoreVolumeFocus = false;
  private volumeScrollTop = 0;

  constructor(
    container: HTMLElement,
    manifest: GameManifest,
    store: ProgressStore,
    audio: AudioController,
    onExitToFlow: () => void,
    onSwitchScene: (groupKey: string, initialLineIndex?: number) => void,
  ) {
    this.container = container;
    this.manifest = manifest;
    this.store = store;
    this.audio = audio;
    this.onExitToFlow = onExitToFlow;
    this.onSwitchScene = onSwitchScene;
  }

  public async openScene(
    groupKey: string,
    initialLineIndex = 0,
    pendingEdges: VNPlayerView['pendingFlowEdges'] = [],
  ): Promise<void> {
    this.clearTimers();
    this.audio.stopVoice();
    this.pendingFlowEdges = [...pendingEdges];
    this.logs = [];

    const resp = await fetch(dataUrl(`scenes/${groupKey}.json`));
    if (!resp.ok) {
      throw new Error(`无法加载场景文件: ${groupKey}`);
    }
    this.scene = (await resp.json()) as CompiledScene;
    this.lineKeyToIndex.clear();
    this.scene.lines.forEach((ln, idx) => this.lineKeyToIndex.set(ln.lineKey, idx));
    this.lineIndex = Math.max(0, Math.min(initialLineIndex, this.scene.lines.length - 1));

    this.buildShell();
    await this.presentCurrentLine();
  }

  private buildShell(): void {
    const lang = this.store.state.settings.language;
    const title = this.scene ? (lang === 'ja' ? this.scene.titleJa : this.scene.titleZh) : '';

    this.container.innerHTML = `
      <div class="vn-screen" id="vn-screen">
        <div class="vn-stage-host" id="vn-stage-host">
          <div class="vn-actor-safe-frame" aria-hidden="true"></div>
        </div>

        <div class="vn-topbar" id="vn-topbar">
          <div class="vn-topbar__left">
            <button class="btn-ghost" id="vn-exit-btn">← 流程图</button>
            <span class="vn-scene-title" id="vn-scene-title">${title}</span>
            <button class="btn-ghost" id="vn-volume-btn" aria-haspopup="dialog">音量</button>
          </div>
          <div class="vn-topbar__controls">
            <button class="vn-ctrl-btn" id="vn-lang-btn">${lang === 'zh-CN' ? '简中' : '日本語'}</button>
            <button class="vn-ctrl-btn" id="vn-auto-btn">AUTO</button>
            <button class="vn-ctrl-btn" id="vn-skip-btn">SKIP</button>
            <button class="vn-ctrl-btn" id="vn-log-btn">LOG</button>
            <button class="vn-ctrl-btn" id="vn-save-btn">存/读档</button>
            <button class="vn-ctrl-btn" id="vn-hide-btn" aria-label="隐藏界面">
              <span class="vn-hide-full">隐藏界面</span><span class="vn-hide-compact">隐藏</span>
            </button>
          </div>
        </div>

        <div class="vn-menu-layer" id="vn-menu-layer" hidden></div>

        <div class="vn-dialogue-wrap" id="vn-dialogue-wrap">
          <div class="vn-dialogue-box" id="vn-dialogue-box">
            <div class="vn-speaker-badge" id="vn-speaker-badge"></div>
            <div class="vn-text" id="vn-text"></div>
            <div class="vn-next-caret">▼</div>
          </div>
        </div>

        <div class="vn-overlay-layer" id="vn-overlay-layer" hidden></div>
      </div>
    `;

    this.stageHostEl = this.container.querySelector('#vn-stage-host');
    this.textEl = this.container.querySelector('#vn-text');
    this.speakerEl = this.container.querySelector('#vn-speaker-badge');
    this.dialogueBoxEl = this.container.querySelector('#vn-dialogue-box');
    this.menuLayerEl = this.container.querySelector('#vn-menu-layer');
    this.overlayLayerEl = this.container.querySelector('#vn-overlay-layer');

    if (this.stage) {
      this.stage.destroy();
      this.stage = null;
    }
    if (this.stageHostEl) {
      const guide = this.stageHostEl.querySelector<HTMLElement>('.vn-actor-safe-frame');
      const toolbar = this.container.querySelector<HTMLElement>('#vn-topbar');
      this.stage = new StageRenderer(this.stageHostEl, this.manifest, this.audio,
        guide && toolbar ? { guide, toolbar } : undefined);
    }

    this.bindEvents();
  }

  private bindEvents(): void {
    const screen = this.container.querySelector('#vn-screen');
    screen?.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      if (target.closest('.vn-topbar, .vn-menu-layer, .vn-overlay-layer')) return;
      if (this.isUiHidden) {
        this.toggleHideUi(false);
        return;
      }
      if (this.menuLayerEl && !this.menuLayerEl.hidden) return;
      this.audio.playUiSfx('uis_tap', { gain: 0.4 });
      this.advance();
    });

    // 右键快速切换隐藏/显示 UI 纯享模式
    screen?.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      if (this.overlayLayerEl && !this.overlayLayerEl.hidden) return;
      this.toggleHideUi(!this.isUiHidden);
    });

    // 鼠标滚轮向上快速打开对话历史记录
    screen?.addEventListener(
      'wheel',
      (e) => {
        const wheel = e as WheelEvent;
        if (this.overlayLayerEl && !this.overlayLayerEl.hidden) return;
        if (wheel.deltaY < -20) {
          this.openLogModal();
        }
      },
      { passive: true },
    );

    this.container.querySelector('#vn-exit-btn')?.addEventListener('click', () => {
      this.audio.playUiSfx('uis_back', { gain: 0.65 });
      this.destroy();
      this.onExitToFlow();
    });

    this.container.querySelector<HTMLButtonElement>('#vn-volume-btn')?.addEventListener('click', (event) => {
      this.restoreVolumeFocus = event.detail === 0;
      this.openVolumeModal();
    });

    this.container.querySelector('#vn-lang-btn')?.addEventListener('click', async (e) => {
      const btn = e.currentTarget as HTMLButtonElement;
      btn.blur();
      const next = this.store.state.settings.language === 'zh-CN' ? 'ja' : 'zh-CN';
      this.store.state.settings.language = next;
      await this.store.save();
      btn.textContent = next === 'zh-CN' ? '简中' : '日本語';
      if (this.scene) {
        const titleEl = this.container.querySelector('#vn-scene-title');
        if (titleEl) titleEl.textContent = next === 'ja' ? this.scene.titleJa : this.scene.titleZh;
      }
      this.refreshCurrentTextOnly();
    });

    this.container.querySelector('#vn-auto-btn')?.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.toggleAuto();
    });

    this.container.querySelector('#vn-skip-btn')?.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.toggleSkip();
    });

    this.container.querySelector('#vn-log-btn')?.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.openLogModal();
    });
    this.container.querySelector('#vn-save-btn')?.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.openSaveModal();
    });
    this.container.querySelector('#vn-hide-btn')?.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.toggleHideUi(true);
    });

    window.addEventListener('keydown', this.handleKeyDown);
  }

  private toggleAuto(): void {
    this.isAuto = !this.isAuto;
    if (this.isAuto) this.isSkip = false;
    this.updateControlButtons();
    if (this.isAuto && !this.isTyping) this.scheduleAutoAdvance();
  }

  private toggleSkip(): void {
    this.isSkip = !this.isSkip;
    if (this.isSkip) {
      this.enableSkip();
    } else {
      this.updateControlButtons();
    }
  }

  private enableSkip(): void {
    this.isSkip = true;
    this.isAuto = false;
    if (this.isTyping) {
      this.clearTimers();
      this.isTyping = false;
      if (this.textEl) this.textEl.textContent = this.fullText;
    }
    this.updateControlButtons();
    this.scheduleSkipTick();
  }

  private handleKeyDown = (e: KeyboardEvent): void => {
    if (!this.scene) return;
    if (document.querySelector('.nikke-dialog-layer')) return;
    if (this.overlayLayerEl && !this.overlayLayerEl.hidden) {
      if (e.key === 'Escape') this.closeOverlay();
      return;
    }
    if ((e.key === 'Enter' || e.key === ' ') && (e.target as HTMLElement)?.id === 'vn-volume-btn') return;
    if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowRight') {
      e.preventDefault();
      // 清除按钮焦点避免空格键误触已点击按钮
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      if (this.isUiHidden) {
        this.toggleHideUi(false);
      } else if (!this.menuLayerEl || this.menuLayerEl.hidden) {
        this.advance();
      }
    } else if (e.key === 'Control') {
      if (!this.isSkip) {
        this.enableSkip();
      }
    } else if (e.key === 'h' || e.key === 'H' || e.key === 'Escape') {
      this.toggleHideUi(!this.isUiHidden);
    } else if (e.key === 'a' || e.key === 'A') {
      this.toggleAuto();
    } else if (e.key === 'l' || e.key === 'L') {
      this.openLogModal();
    } else if (e.key === 's' || e.key === 'S') {
      this.openSaveModal();
    }
  };

  private toggleHideUi(hide: boolean): void {
    this.isUiHidden = hide;
    this.container.querySelector('#vn-screen')?.classList.toggle('is-ui-hidden', hide);
    const top = this.container.querySelector('#vn-topbar') as HTMLElement | null;
    const box = this.container.querySelector('#vn-dialogue-wrap') as HTMLElement | null;
    if (top) top.style.opacity = hide ? '0' : '1';
    if (box) box.style.opacity = hide ? '0' : '1';
  }

  private updateControlButtons(): void {
    this.container.querySelector('#vn-auto-btn')?.classList.toggle('is-active', this.isAuto);
    this.container.querySelector('#vn-skip-btn')?.classList.toggle('is-active', this.isSkip);
  }

  private formatText(raw: string): string {
    return formatDisplayText(raw, this.store.state.settings.nickname);
  }

  private getLineSpeakerAndText(line: SceneLine): { speaker: string; text: string } {
    const lang = this.store.state.settings.language;
    const rawSpeaker = lang === 'ja' ? line.speakerJa : line.speakerZh;
    const speaker = this.formatText(rawSpeaker);
    const primary = lang === 'ja' ? line.ja || line.zhCN : line.zhCN || line.ja;
    const text = this.formatText(primary);
    return { speaker, text };
  }

  private refreshCurrentTextOnly(): void {
    if (!this.scene) return;
    const line = this.scene.lines[this.lineIndex];
    if (!line) return;
    const { speaker, text } = this.getLineSpeakerAndText(line);
    if (this.speakerEl) {
      this.speakerEl.textContent = speaker;
      this.speakerEl.hidden = !speaker;
    }
    this.fullText = text;
    if (!this.isTyping && this.textEl) {
      this.textEl.textContent = text;
    }
  }

  private async presentCurrentLine(): Promise<void> {
    if (!this.scene) return;
    this.clearTimers();

    const line = this.scene.lines[this.lineIndex];
    if (!line) return;

    // 跳过纯过场占位空行（例如序章第 150 句 twoxtwolove）
    if (
      line.speechWindow !== 'Choice' &&
      !line.zhCN.trim() &&
      !line.ja.trim() &&
      !line.voicePath
    ) {
      this.stepAfterLine(line);
      return;
    }

    // 统计与图鉴自动解锁
    this.store.state.readLines += 1;
    this.store.unlockAlbumByImageKey(line.backgroundKey);

    // 音频控制
    this.audio.applyBgm(line.bgmCommand, line.bgmKey);
    this.audio.applyAmbient(line.ambientCommand, line.ambientKey);
    if (line.sfxKey) this.audio.playSfx(line.sfxKey);

    // 舞台与 Spine 4.1 异步并行渲染（不阻塞对白切换与点击响应，内部已有 renderToken 防竞态）
    if (this.stage) {
      void this.stage.renderLine(line);
    }

    // 遇到 Choice 菜单首行时展示选项，并在下方保留前一句提问上下文
    if (line.speechWindow === 'Choice' && line.menuOptions && line.menuOptions.length > 0) {
      this.isAuto = false;
      this.isSkip = false;
      this.updateControlButtons();
      this.showContextLineForChoice();
      this.renderChoiceMenu(line.menuOptions);
      return;
    }

    if (this.menuLayerEl) this.menuLayerEl.hidden = true;

    // 对白框样式（恢复正常可视态与三角提示）
    const box = this.dialogueBoxEl;
    if (box) {
      box.className = `vn-dialogue-box style-${line.speechWindow.toLowerCase()}`;
      const caret = box.querySelector('.vn-next-caret') as HTMLElement | null;
      if (caret) caret.style.visibility = 'visible';
    }

    const { speaker, text } = this.getLineSpeakerAndText(line);
    if (this.speakerEl) {
      this.speakerEl.textContent = speaker;
      this.speakerEl.hidden = !speaker;
    }

    // 记录历史
    if (text.trim()) {
      this.logs.push({ speaker, text, voicePath: line.voicePath });
      if (this.logs.length > 300) this.logs.shift();
    }

    // 播放语音（无配音时启用原版打字机音效）
    if (line.voicePath) {
      this.audio.playVoice(line.voicePath, () => {
        if (this.isAuto && !this.isTyping) {
          this.scheduleAutoAdvance();
        }
      });
    } else {
      this.audio.stopVoice();
    }

    this.startTypewriter(text, !line.voicePath);
  }

  private startTypewriter(text: string, withTypewriterSfx = false): void {
    this.fullText = text;
    if (!this.textEl) return;

    this.textEl.scrollTop = 0;
    const speed = this.isSkip ? 0 : this.store.state.settings.textSpeedMs;
    if (speed <= 0 || text.length === 0) {
      this.isTyping = false;
      this.textEl.textContent = text;
      if (this.isSkip) this.scheduleSkipTick();
      else if (this.isAuto && !this.audio.getIsVoicePlaying()) this.scheduleAutoAdvance();
      return;
    }

    this.isTyping = true;
    this.textEl.textContent = '';
    let pos = 0;

    this.typewriterTimer = window.setInterval(() => {
      pos += 1;
      if (!this.textEl) return;
      this.textEl.textContent = text.slice(0, pos);
      if (withTypewriterSfx) {
        const ch = text.charAt(pos - 1);
        if (ch && !/\s/.test(ch)) {
          this.audio.playTypewriterTick(speed);
        }
      }
      if (pos >= text.length) {
        if (this.typewriterTimer !== null) clearInterval(this.typewriterTimer);
        this.typewriterTimer = null;
        this.isTyping = false;
        if (this.isAuto && !this.audio.getIsVoicePlaying()) {
          this.scheduleAutoAdvance();
        }
      }
    }, speed);
  }

  private scheduleAutoAdvance(): void {
    if (this.autoTimer !== null) clearTimeout(this.autoTimer);
    this.autoTimer = window.setTimeout(() => {
      if (this.isAuto) this.advance();
    }, this.store.state.settings.autoSpeedMs);
  }

  private scheduleSkipTick(): void {
    if (this.skipTimer !== null) clearTimeout(this.skipTimer);
    this.skipTimer = window.setTimeout(() => {
      if (this.isSkip) this.advance();
    }, 90);
  }

  private clearTimers(): void {
    if (this.typewriterTimer !== null) clearInterval(this.typewriterTimer);
    if (this.autoTimer !== null) clearTimeout(this.autoTimer);
    if (this.skipTimer !== null) clearTimeout(this.skipTimer);
    this.typewriterTimer = null;
    this.autoTimer = null;
    this.skipTimer = null;
  }

  private showContextLineForChoice(): void {
    if (!this.scene || !this.dialogueBoxEl) return;
    // 往前找最近一条非 Choice 台词作为选择时的背景对话上下文
    let ctxLine: SceneLine | null = null;
    for (let i = this.lineIndex - 1; i >= 0; i--) {
      const candidate = this.scene.lines[i];
      if (candidate && candidate.speechWindow !== 'Choice' && (candidate.zhCN || candidate.ja)) {
        ctxLine = candidate;
        break;
      }
    }
    this.dialogueBoxEl.classList.add('is-choice-context');
    const caret = this.dialogueBoxEl.querySelector('.vn-next-caret') as HTMLElement | null;
    if (caret) caret.style.visibility = 'hidden';

    if (ctxLine) {
      const { speaker, text } = this.getLineSpeakerAndText(ctxLine);
      if (this.speakerEl) {
        this.speakerEl.textContent = speaker;
        this.speakerEl.hidden = !speaker;
      }
      if (this.textEl) this.textEl.textContent = text;
    }
  }

  private renderChoiceMenu(options: MenuOption[]): void {
    if (!this.menuLayerEl) return;
    const lang = this.store.state.settings.language;

    this.menuLayerEl.innerHTML = `
      <div class="vn-choice-list">
        ${options
          .map((opt, i) => {
            const label = this.formatText(lang === 'ja' ? opt.ja || opt.zhCN : opt.zhCN || opt.ja);
            const hasReqs = this.store.hasAllItems(opt.requires);
            const reqBadges = opt.requires
              .map((id) => {
                const it = this.manifest.items.find((x) => x.id === id);
                const owned = this.store.hasItem(id);
                const name = it ? (lang === 'ja' ? it.nameJa : it.nameZh) : String(id);
                const icon = it?.iconPath ? `<img class="choice-item-icon" src="${assetUrl(it.iconPath)}" alt="" />` : '';
                return `<span class="choice-req ${owned ? 'is-ok' : 'is-missing'}">${icon}${owned ? '' : '🔒 '}${name}</span>`;
              })
              .join('');
            const unlockBadges = opt.unlocks
              .map((id) => {
                const it = this.manifest.items.find((x) => x.id === id);
                const name = it ? (lang === 'ja' ? it.nameJa : it.nameZh) : String(id);
                const icon = it?.iconPath ? `<img class="choice-item-icon" src="${assetUrl(it.iconPath)}" alt="" />` : '';
                return `<span class="choice-unlock">${icon}+ ${name}</span>`;
              })
              .join('');

            return `
              <div class="vn-choice-frame ${hasReqs ? '' : 'is-locked'}">
                <button class="vn-choice-btn ${hasReqs ? '' : 'is-locked'}" data-idx="${i}">
                  <span class="vn-choice-diamond" aria-hidden="true"></span>
                  <span class="vn-choice-btn__text">${label}</span>
                  <span class="vn-choice-btn__tags">${reqBadges}${unlockBadges}</span>
                  <span class="vn-choice-diamond is-right" aria-hidden="true"></span>
                </button>
              </div>
            `;
          })
          .join('')}
      </div>
    `;
    this.menuLayerEl.hidden = false;
    this.audio.playUiSfx('nv_buttonentry', { gain: 0.65 });

    this.menuLayerEl.querySelectorAll<HTMLButtonElement>('.vn-choice-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.dataset.idx);
        const opt = options[idx];
        if (!opt) return;
        const canPick = this.store.hasAllItems(opt.requires);
        if (!canPick) {
          this.audio.playUiSfx('nv_needselect', { gain: 0.68 });
          const lang = this.store.state.settings.language;
          const chipsHtml = opt.requires
            .filter((id) => !this.store.hasItem(id))
            .map((id) => {
              const it = this.manifest.items.find((i) => i.id === id);
              const name = (lang === 'ja' ? it?.nameJa : it?.nameZh) || it?.nameZh || id;
              const icon = it?.iconPath ? `<img src="${assetUrl(it.iconPath)}" alt="" />` : '';
              return `<div class="finish-chip is-missing-chip">${icon}<span>🔒 ${name}</span></div>`;
            })
            .join('');
          await showNoticeDialog({
            title: '分支条件未满足',
            message: '当前剧情内未持有解锁该分支所需的道具。请先通过其他路线收集对应道具，或在「流程图」右上角开启全节点自由解锁后再试。',
            chipsHtml,
            buttonText: '返回选项',
            audio: this.audio,
          });
          return;
        }
        this.audio.playUiSfx('nv_select', { gain: 0.72 });

        if (opt.flowEdgeId && opt.toGroup) {
          this.pendingFlowEdges.push({
            edgeId: opt.flowEdgeId,
            toGroup: opt.toGroup,
            requires: opt.requires,
            unlocks: opt.unlocks,
          });
        }
        if (opt.unlocks.length > 0) {
          this.store.grantItems(opt.unlocks);
        }

        if (this.menuLayerEl) this.menuLayerEl.hidden = true;
        if (opt.jumpTarget && this.lineKeyToIndex.has(opt.jumpTarget)) {
          this.lineIndex = this.lineKeyToIndex.get(opt.jumpTarget)!;
          void this.presentCurrentLine();
        } else {
          void this.finishScene();
        }
      });
    });
  }

  public advance(): void {
    if (!this.scene || this.overlayLayerEl?.querySelector('.volume-modal')) return;
    if (this.isTyping) {
      this.clearTimers();
      this.isTyping = false;
      if (this.textEl) this.textEl.textContent = this.fullText;
      if (this.isSkip) this.scheduleSkipTick();
      else if (this.isAuto && !this.audio.getIsVoicePlaying()) this.scheduleAutoAdvance();
      return;
    }

    const cur = this.scene.lines[this.lineIndex];
    if (!cur) return;

    // 检查过场动画触发（例如序章第 149 句）
    if (cur.cutsceneAfter?.path) {
      this.playCutsceneThenContinue(cur.cutsceneAfter.path, () => this.stepAfterLine(cur));
      return;
    }

    this.stepAfterLine(cur);
  }

  private stepAfterLine(cur: SceneLine): void {
    if (!this.scene) return;
    if (cur.flowEdges && cur.flowEdges.length > 0) {
      for (const fe of cur.flowEdges) {
        this.pendingFlowEdges.push(fe);
      }
    }

    if (cur.jumpTarget && this.lineKeyToIndex.has(cur.jumpTarget)) {
      this.lineIndex = this.lineKeyToIndex.get(cur.jumpTarget)!;
      void this.presentCurrentLine();
      return;
    }

    if (cur.endBranch || this.lineIndex >= this.scene.lines.length - 1) {
      void this.finishScene();
      return;
    }

    this.lineIndex += 1;
    void this.presentCurrentLine();
  }

  private playCutsceneThenContinue(videoRelPath: string, onDone: () => void): void {
    if (!this.overlayLayerEl) {
      onDone();
      return;
    }
    this.isAuto = false;
    this.isSkip = false;
    this.updateControlButtons();
    this.audio.stopAllSceneAudio();

    this.overlayLayerEl.innerHTML = `
      <div class="cutscene-modal">
        <video id="vn-cutscene-video" src="${assetUrl(videoRelPath)}" autoplay controls playsinline></video>
        <button class="btn-outline cutscene-skip" id="cutscene-skip-btn">跳过过场动画 ⏭</button>
      </div>
    `;
    const video = this.overlayLayerEl.querySelector<HTMLVideoElement>('#vn-cutscene-video')!;
    this.audio.applyCutsceneVolume(video);
    this.overlayLayerEl.hidden = false;

    const finishCutscene = () => {
      const vid = this.overlayLayerEl?.querySelector('#vn-cutscene-video') as HTMLVideoElement | null;
      if (vid) vid.pause();
      this.closeOverlay();
      onDone();
    };

    this.overlayLayerEl.querySelector('#vn-cutscene-video')?.addEventListener('ended', finishCutscene);
    this.overlayLayerEl.querySelector('#cutscene-skip-btn')?.addEventListener('click', finishCutscene);
  }

  private async finishScene(): Promise<void> {
    if (!this.scene || !this.overlayLayerEl) return;
    this.clearTimers();
    this.isAuto = false;
    this.isSkip = false;
    this.updateControlButtons();
    this.audio.stopVoice();

    const result = await this.store.completeScene(this.scene.groupKey, this.pendingFlowEdges);
    const lang = this.store.state.settings.language;

    const gainedHtml =
      result.gainedItems.length > 0
        ? `<div class="finish-section">
             <div class="finish-section__title">获得新道具</div>
             <div class="finish-chips">
               ${result.gainedItems
                 .map((id) => {
                   const it = this.manifest.items.find((x) => x.id === id);
                   if (!it) return '';
                   const name = lang === 'ja' ? it.nameJa : it.nameZh;
                   return `<div class="finish-chip">${
                     it.iconPath ? `<img src="${assetUrl(it.iconPath)}" alt="" />` : ''
                   }<span>${name}</span></div>`;
                 })
                 .join('')}
             </div>
           </div>`
        : '';

    const nextNodeKey =
      this.pendingFlowEdges.find((e) => e.toGroup)?.toGroup ||
      result.unlockedNodes[0] ||
      this.manifest.nodes.find((n) => n.groupKey === this.scene?.groupKey)?.nextGroup ||
      null;
    const nextNode = nextNodeKey ? this.manifest.nodes.find((n) => n.groupKey === nextNodeKey) : null;

    this.overlayLayerEl.innerHTML = `
      <div class="modal-card finish-card">
        <div class="finish-badge">EPISODE COMPLETE</div>
        <h3>${lang === 'ja' ? this.scene.titleJa : this.scene.titleZh}</h3>
        ${gainedHtml}
        ${
          nextNode
            ? `<div class="finish-next-info">下一剧情节点：<strong>${
                lang === 'ja' ? nextNode.titleJa : nextNode.titleZh
              }</strong></div>`
            : `<div class="finish-next-info">本路线已到达终点，可在流程图探索其他分支！</div>`
        }
        <div class="finish-actions">
          <button class="btn-outline" id="finish-replay-btn">重看本节</button>
          <button class="btn-outline" id="finish-flow-btn">返回流程图</button>
          ${
            nextNode
              ? `<button class="btn-accent" id="finish-next-btn">进入下一节 →</button>`
              : ''
          }
        </div>
      </div>
    `;
    this.overlayLayerEl.hidden = false;

    this.overlayLayerEl.querySelector('#finish-replay-btn')?.addEventListener('click', () => {
      this.closeOverlay();
      this.lineIndex = 0;
      this.pendingFlowEdges = [];
      void this.presentCurrentLine();
    });
    this.overlayLayerEl.querySelector('#finish-flow-btn')?.addEventListener('click', () => {
      this.destroy();
      this.onExitToFlow();
    });
    this.overlayLayerEl.querySelector('#finish-next-btn')?.addEventListener('click', () => {
      if (!nextNode) return;
      this.closeOverlay();
      this.onSwitchScene(nextNode.groupKey, 0);
    });
  }

  private openVolumeModal(): void {
    const host = this.overlayLayerEl;
    if (!host || !host.hidden) return;
    this.volumeScrollTop = this.container.scrollTop;
    host.innerHTML = `
      <div class="modal-card volume-modal" role="dialog" aria-modal="true" aria-labelledby="vn-volume-title">
        <div class="modal-header">
          <h3 id="vn-volume-title">音量设置</h3>
          <button class="btn-ghost" id="modal-close-btn" aria-label="关闭音量设置">✕</button>
        </div>
        <div class="volume-controls"></div>
      </div>`;
    mountVolumeControls(host.querySelector<HTMLElement>('.volume-controls')!, this.store, this.audio);
    host.hidden = false;
    host.querySelector<HTMLInputElement>('#set-master')?.focus({ preventScroll: true });
    host.querySelector('.volume-modal')?.addEventListener('keydown', (event) => {
      if (!(event instanceof KeyboardEvent) || event.key !== 'Tab') return;
      const controls = host.querySelectorAll<HTMLElement>('button, input');
      const first = controls[0], last = controls[controls.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    });
    host.querySelector('#modal-close-btn')?.addEventListener('click', (event) => {
      event.stopPropagation();
      this.closeOverlay();
    });
  }

  private openLogModal(): void {
    if (!this.overlayLayerEl) return;
    this.overlayLayerEl.innerHTML = `
      <div class="modal-card log-modal">
        <div class="modal-header">
          <h3>剧情对话记录 (LOG)</h3>
          <button class="btn-ghost" id="modal-close-btn">✕</button>
        </div>
        <div class="log-list" id="log-list">
          ${this.logs
            .map(
              (l, idx) => `
              <div class="log-item">
                <div class="log-item__head">
                  <span class="log-item__speaker">${l.speaker || '旁白'}</span>
                  ${l.voicePath ? `<button class="log-voice-btn" data-idx="${idx}">🔊 重听</button>` : ''}
                </div>
                <div class="log-item__text">${l.text}</div>
              </div>
            `,
            )
            .join('')}
        </div>
      </div>
    `;
    this.overlayLayerEl.hidden = false;
    const listEl = this.overlayLayerEl.querySelector('#log-list');
    if (listEl) listEl.scrollTop = listEl.scrollHeight;

    this.overlayLayerEl.querySelector('#modal-close-btn')?.addEventListener('click', () => this.closeOverlay());
    this.overlayLayerEl.querySelectorAll<HTMLButtonElement>('.log-voice-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = this.logs[Number(btn.dataset.idx)];
        if (item?.voicePath) this.audio.playVoice(item.voicePath);
      });
    });
  }

  private openSaveModal(): void {
    if (!this.overlayLayerEl || !this.scene) return;
    const slotsHtml = Array.from({ length: 6 }, (_, i) => i + 1)
      .map((slotId) => {
        const s = this.store.state.slots.find((x) => x.id === slotId);
        return `
          <div class="save-slot">
            <div class="save-slot__info">
              <div class="save-slot__title">存档 ${slotId} ${s ? `— ${s.sceneTitle}` : '（空）'}</div>
              <div class="save-slot__meta">${s ? `${s.savedAt} · 第 ${s.lineIndex + 1} 句：${s.linePreview}` : '点击保存当前阅读进度'}</div>
            </div>
            <div class="save-slot__btns">
              <button class="btn-accent save-write-btn" data-id="${slotId}">保存</button>
              ${s ? `<button class="btn-outline save-load-btn" data-id="${slotId}">读取</button>` : ''}
            </div>
          </div>
        `;
      })
      .join('');

    this.overlayLayerEl.innerHTML = `
      <div class="modal-card save-modal">
        <div class="modal-header">
          <h3>本地即时存档 / 读档</h3>
          <button class="btn-ghost" id="modal-close-btn">✕</button>
        </div>
        <div class="save-list">${slotsHtml}</div>
      </div>
    `;
    this.overlayLayerEl.hidden = false;

    this.overlayLayerEl.querySelector('#modal-close-btn')?.addEventListener('click', () => this.closeOverlay());
    this.overlayLayerEl.querySelectorAll<HTMLButtonElement>('.save-write-btn').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        if (!this.scene) return;
        const id = Number(btn.dataset.id);
        const cur = this.scene.lines[this.lineIndex];
        await this.store.saveSlot({
          id,
          groupKey: this.scene.groupKey,
          sceneTitle: this.scene.titleZh,
          lineIndex: this.lineIndex,
          linePreview: this.formatText(cur?.zhCN || cur?.ja || '').slice(0, 32),
          pendingFlowEdges: this.pendingFlowEdges,
        });
        this.openSaveModal();
      });
    });
    this.overlayLayerEl.querySelectorAll<HTMLButtonElement>('.save-load-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const slot = this.store.state.slots.find((x) => x.id === Number(btn.dataset.id));
        if (!slot) return;
        this.closeOverlay();
        await this.openScene(slot.groupKey, slot.lineIndex, slot.pendingFlowEdges || []);
      });
    });
  }

  private closeOverlay(): void {
    if (this.overlayLayerEl) {
      const wasVolume = !!this.overlayLayerEl.querySelector('.volume-modal');
      this.overlayLayerEl.hidden = true;
      this.overlayLayerEl.innerHTML = '';
      if (wasVolume) {
        if (this.restoreVolumeFocus) this.container.querySelector<HTMLButtonElement>('#vn-volume-btn')?.focus({ preventScroll: true });
        // 触屏聚焦滑杆时 Chromium 可能滚动 overflow:hidden 的游戏根节点。关窗后恢复原机位。
        this.container.scrollTop = this.volumeScrollTop;
        if (this.isSkip) this.scheduleSkipTick();
        else if (this.isAuto && !this.isTyping && !this.audio.getIsVoicePlaying()) this.scheduleAutoAdvance();
      }
    }
  }

  public destroy(): void {
    this.clearTimers();
    this.audio.stopAllSceneAudio();
    window.removeEventListener('keydown', this.handleKeyDown);
    if (this.stage) {
      this.stage.destroy();
      this.stage = null;
    }
    this.scene = null;
  }
}
