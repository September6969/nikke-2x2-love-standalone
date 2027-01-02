import speakerColors from '../../assets/arena-ui/speakerColors.json';
import prefab from '../../assets/arena-ui/prefab.json';
import motion from './choiceMotion.json';
import choiceEntry from './choiceEntryMotion.json';
import { AudioController } from '../core/audio';
import { assetUrl, loadScene } from '../platform';
import { ProgressStore, escapeHtml, formatDisplayText } from '../core/store';
import { canAdvanceNow, selectStepFlowEdges } from '../core/flowLogic';
import { StageRenderer } from '../stage/StageRenderer';
import { loadBackgroundTexture, loadSpineData } from '../stage/SpineLoader';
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
  private sceneRequest = 0;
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
  private isLogOpen = false;
  private autoTimer: number | null = null;
  private skipTimer: number | null = null;
  private typewriterTimer: number | null = null;
  private typing = false;
  private get isTyping(): boolean { return this.typing; }
  private set isTyping(value: boolean) {
    this.typing = value;
    this.dialogueBoxEl?.classList.toggle('is-typing', value);
  }
  private fullText = '';
  private finishing = false;
  // 记录已预取的语音地址，避免同一句反复发请求
  private warmTimer?: number;
  private voiceWarmup?: AbortController;
  private prefetchedVoiceUrls = new Set<string>();

  private stageHostEl: HTMLElement | null = null;
  private textEl: HTMLElement | null = null;
  private speakerEl: HTMLElement | null = null;
  private dialogueBoxEl: HTMLElement | null = null;
  private menuLayerEl: HTMLElement | null = null;
  private overlayLayerEl: HTMLElement | null = null;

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
    this.audio.stopAllSceneAudio();
    this.pendingFlowEdges = pendingEdges.map((e) => structuredClone(e));
    this.logs = [];
    this.finishing = false;
    this.isAuto = false;
    this.isSkip = false;
    this.isUiHidden = false;
    this.isLogOpen = false;

    const request = ++this.sceneRequest;
    const scene = await loadScene(groupKey);
    if (request !== this.sceneRequest) return;
    this.scene = scene;
    this.lineKeyToIndex.clear();
    this.scene.lines.forEach((ln, idx) => this.lineKeyToIndex.set(ln.lineKey, idx));
    this.lineIndex = Math.max(0, Math.min(initialLineIndex, this.scene.lines.length - 1));

    this.buildShell();
    // 从存档中间行恢复时，先重放该行之上的最后一个非 inherit BGM/Ambient 指令，避免音乐状态错误。
    let lastBgm: { command: 'set' | 'stop'; key: string | null } | null = null;
    let lastAmbient: { command: 'set' | 'stop'; key: string | null } | null = null;
    for (let i = 0; i < this.lineIndex; i++) {
      const prev = scene.lines[i];
      if (prev.bgmCommand !== 'inherit') lastBgm = { command: prev.bgmCommand, key: prev.bgmKey };
      if (prev.ambientCommand !== 'inherit') lastAmbient = { command: prev.ambientCommand, key: prev.ambientKey };
    }
    if (lastBgm) this.audio.applyBgm(lastBgm.command, lastBgm.key);
    if (lastAmbient) this.audio.applyAmbient(lastAmbient.command, lastAmbient.key);
    await this.presentCurrentLine();
  }

  private buildShell(): void {
    const lang = this.store.state.settings.language;
    this.container.innerHTML = `
      <div class="vn-screen" id="vn-screen" lang="${lang}">
        <div class="vn-stage-host" id="vn-stage-host"></div>

        <div class="vn-topbar" id="vn-topbar">
          <div class="vn-topbar__controls">
            <button id="vn-hide-btn" aria-label="隐藏界面">HIDE</button>
            <button id="vn-auto-btn" aria-label="自动播放">AUTO</button>
            <button id="vn-log-btn" aria-label="对话历史">LOG</button>
            <button id="vn-skip-btn" aria-label="快进">FAST</button>
            <button id="vn-exit-btn" aria-label="返回流程图">CANCEL</button>
          </div>
        </div>

        <div class="vn-menu-layer" id="vn-menu-layer" hidden></div>

        <div class="vn-dialogue-wrap" id="vn-dialogue-wrap">
          <div class="vn-dialogue-box" id="vn-dialogue-box">
            <div class="vn-speaker-badge" id="vn-speaker-badge"></div>
            <div class="vn-text" id="vn-text"></div>
            <div class="vn-next-caret"></div>
          </div>
        </div>

        <div class="vn-overlay-layer" id="vn-overlay-layer" hidden></div>
      </div>
    `;

    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.container.querySelector('.vn-next-caret')?.animate(
        prefab.arrow.map(([y]) => ({transform: `translateY(${-y}px)`})),
        { duration: (prefab.arrow.length - 1) * 1000 / 60, iterations: Infinity });
    }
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
      this.stage = new StageRenderer(this.stageHostEl, this.manifest, this.audio);
    }

    this.bindEvents();
    this.updateLogButtonState();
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
    this.container.querySelector('#vn-hide-btn')?.addEventListener('click', (e) => {
      (e.currentTarget as HTMLButtonElement).blur();
      this.toggleHideUi(true);
    });

    window.addEventListener('keydown', this.handleKeyDown);
  }

  private isMenuOpen(): boolean {
    return !!this.menuLayerEl && !this.menuLayerEl.hidden;
  }

  private toggleAuto(): void {
    // 选项菜单显示期间不进入 AUTO，避免选中态与推进计时器在选项上挂起。
    if (this.finishing || this.isMenuOpen()) return;
    this.isAuto = !this.isAuto;
    if (this.isAuto) this.isSkip = false;
    this.updateControlButtons();
    if (this.isAuto && !this.isTyping) this.scheduleAutoAdvance();
  }

  private toggleSkip(): void {
    if (this.finishing || this.isMenuOpen()) return;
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
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    if (document.querySelector('.nikke-dialog-layer')) return;
    if (this.overlayLayerEl && !this.overlayLayerEl.hidden) {
      if (e.key === 'Escape') this.closeOverlay();
      return;
    }
    // 选项显示期间保留原生按钮 Enter/Space 点击能力，不让全局快捷键吞掉焦点或推进剧情。
    const menuOpen = !!this.menuLayerEl && !this.menuLayerEl.hidden;
    if (menuOpen && (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowRight')) return;
    if (e.key === ' ' || e.key === 'Enter' || e.key === 'ArrowRight') {
      e.preventDefault();
      if (e.repeat) return;
      // 清除按钮焦点避免空格键误触已点击按钮
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
      if (this.isUiHidden) {
        this.toggleHideUi(false);
      } else if (!menuOpen) {
        this.advance();
      }
    } else if (e.key === 'Control') {
      if (!this.isSkip && !menuOpen && !e.repeat) {
        this.enableSkip();
      }
    } else if (e.key === 'h' || e.key === 'H' || e.key === 'Escape') {
      if (e.repeat) return;
      this.toggleHideUi(!this.isUiHidden);
    } else if (e.key === 'a' || e.key === 'A') {
      if (!e.repeat) this.toggleAuto();
    } else if (e.key === 'l' || e.key === 'L') {
      if (!e.repeat) this.openLogModal();
    } else if (e.key === 'F2') {
      if (e.repeat) return;
      const next = this.store.state.settings.language === 'zh-CN' ? 'ja' : 'zh-CN';
      this.store.state.settings.language = next;
      this.container.querySelector('#vn-screen')?.setAttribute('lang', next);
      void this.store.save();
      this.refreshCurrentTextOnly();
    } else if (e.key === 's' || e.key === 'S') {
      if (!e.repeat) this.openSaveModal();
    }
  };

  private toggleHideUi(hide: boolean): void {
    this.isUiHidden = hide;
    const top = this.container.querySelector('#vn-topbar') as HTMLElement | null;
    const box = this.container.querySelector('#vn-dialogue-wrap') as HTMLElement | null;
    // 原版 ScenarioExecutor._uiObjectForHide 通过 SetActive 切换 Displays 根节点（DialogueBox 未绑定动画组件），
    // 因此用 hidden 同步隐藏/恢复对话框与顶栏，不保留透明但仍占位/拦截事件的中间态。
    if (top) top.hidden = hide;
    if (box) { box.hidden = hide; box.style.opacity = ''; }
    this.container.querySelector('#vn-screen')?.setAttribute('data-ui-hidden', String(hide));
  }

  private updateControlButtons(): void {
    this.container.querySelector('#vn-auto-btn')?.classList.toggle('is-active', this.isAuto);
    this.container.querySelector('#vn-skip-btn')?.classList.toggle('is-active', this.isSkip);
  }

  /** 同步日志按钮（btn_board_base）Selected 与 Disabled 状态。 */
  private updateLogButtonState(): void {
    const btn = this.container.querySelector<HTMLButtonElement>('#vn-log-btn');
    if (!btn) return;
    btn.classList.toggle('is-active', this.isLogOpen);
    btn.disabled = this.finishing || this.logs.length === 0;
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
    // 选项菜单打开时切换语言：同步刷新选项文案与上下文行，不将上下文覆盖为 Choice 占位文本。
    if (line.speechWindow === 'Choice' && line.menuOptions && this.isMenuOpen()) {
      this.renderChoiceMenu(line.menuOptions, true);
      this.showContextLineForChoice();
      return;
    }
    const { speaker, text } = this.getLineSpeakerAndText(line);
    this.updateSpeaker(line.speechWindow === 'Speech' ? speaker : '', line.speakerKey);
    this.fullText = text;
    if (this.textEl) {
      // 打字过程中切换语言时直接落定新语言全文，避免继续打出旧语言残留字符。
      if (this.typewriterTimer !== null) {
        clearInterval(this.typewriterTimer);
        this.typewriterTimer = null;
      }
      this.isTyping = false;
      this.textEl.textContent = text;
    }
    if (this.isSkip) this.scheduleSkipTick();
    else if (this.isAuto && !this.audio.getIsVoicePlaying()) this.scheduleAutoAdvance();
  }

  // 快进、节流网络和隐藏页面不提前下载下一段。实际播放始终按需加载。
  private allowWarmup(): boolean {
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
    return !window.nikkeHost && !document.hidden && !this.isSkip &&
      !connection?.saveData && !['slow-2g', '2g'].includes(connection?.effectiveType ?? '');
  }

  private prefetchUpcomingLines(currentIdx: number): void {
    window.clearTimeout(this.warmTimer);
    const scene = this.scene;
    if (!scene || !this.allowWarmup()) return;
    this.warmTimer = window.setTimeout(() => {
      if (!this.finishing && scene === this.scene && currentIdx === this.lineIndex && this.allowWarmup()) {
        this.warmLines(scene.lines, currentIdx);
      }
    }, 240);
  }

  private warmLines(lines: SceneLine[], currentIdx: number): void {
    const current = lines[currentIdx];
    const actors = new Set(current.actors.map(a => a.asset));
    const backgrounds = new Set([current.backgroundPath]);
    const maxLookahead = Math.min(lines.length - 1, currentIdx + 4);
    let bgBudget = 2;
    let actorBudget = 2;
    let voiceBudget = this.store.state.settings.voiceVolume > 0 ? 1 : 0;

    for (let i = currentIdx + 1; i <= maxLookahead; i++) {
      // 选择、跳转或章节结束后，下一行未必是玩家将看到的内容。
      const prev = lines[i - 1];
      if (prev.menuOptions?.length || prev.jumpTarget || prev.endBranch || prev.flowEdges?.length || prev.cutsceneAfter) break;
      const next = lines[i];
      if (!next) break;
      if (bgBudget > 0 && next.backgroundPath && !backgrounds.has(next.backgroundPath)) {
        backgrounds.add(next.backgroundPath);
        bgBudget--;
        void loadBackgroundTexture(next.backgroundPath).catch(() => {});
      }
      if (actorBudget > 0 && !(next.sameStemCg && this.manifest.cg[next.sameStemCg])) {
        for (const actor of next.actors) {
          if (actorBudget <= 0) break;
          if (actors.has(actor.asset)) continue;
          actors.add(actor.asset);
          const model = this.manifest.spine[actor.asset];
          if (model) {
            actorBudget--;
            void loadSpineData(`char:${actor.asset}`, model.skeletonPath, model.atlasPath, model.texturePaths)
              .catch(() => {});
          }
        }
      }
      if (voiceBudget > 0 && next.voicePath) {
        voiceBudget--;
        const voiceUrl = assetUrl(next.voicePath);
        if (!this.prefetchedVoiceUrls.has(voiceUrl)) {
          this.prefetchedVoiceUrls.add(voiceUrl);
          this.voiceWarmup?.abort();
          const controller = new AbortController();
          this.voiceWarmup = controller;
          void fetch(voiceUrl, { signal: controller.signal, priority: 'low' }).then(async response => {
            if (!response.ok) throw new Error(String(response.status));
            await response.arrayBuffer();
          }).catch(() => {
            this.prefetchedVoiceUrls.delete(voiceUrl);
          });
        }
      }
      if (bgBudget <= 0 && actorBudget <= 0 && voiceBudget <= 0) break;
    }
  }

  private async presentCurrentLine(): Promise<void> {
    if (!this.scene || this.finishing) return;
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
      void this.stage.renderLine(line).catch(() => {});
    }

    // 浏览器模式下静默预热后续 4 句的新背景、新角色与下一句语音，降低弱网切句卡顿
    this.prefetchUpcomingLines(this.lineIndex);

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
    this.updateSpeaker(line.speechWindow === 'Speech' ? speaker : '', line.speakerKey);

    // 记录历史
    if (text.trim()) {
      this.logs.push({ speaker, text, voicePath: line.voicePath });
      if (this.logs.length > 300) this.logs.shift();
      this.updateLogButtonState();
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

  private updateSpeaker(speaker: string, key: string | null): void {
    // 姓名色条与右下角装饰使用同一主色。切换到无角色的对白时清除旧色。
    const tint = key && Object.hasOwn(speakerColors,key) ? speakerColors[key as keyof typeof speakerColors] : '#ffffff';
    this.dialogueBoxEl?.style.setProperty('--speaker-tint',tint);
    if (!this.speakerEl) return;
    this.speakerEl.textContent = speaker;
    this.speakerEl.hidden = !speaker;
    this.speakerEl.dataset.speakerKey = key ?? '';
  }

  private startTypewriter(text: string, withTypewriterSfx = false): void {
    this.fullText = text;
    if (!this.textEl) return;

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

  // LOG/存读档弹层打开时只暂停推进计时器，保留打字机定时器与 AUTO/FAST 选中状态以便关闭后恢复。
  private pauseAdvanceTimers(): void {
    if (this.autoTimer !== null) clearTimeout(this.autoTimer);
    if (this.skipTimer !== null) clearTimeout(this.skipTimer);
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
      this.updateSpeaker(ctxLine.speechWindow === 'Speech' ? speaker : '', ctxLine.speakerKey);
      if (this.textEl) this.textEl.textContent = text;
    }
  }

  private renderChoiceMenu(options: MenuOption[], silent = false): void {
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
                <button class="vn-choice-btn ${hasReqs ? '' : 'is-locked'}" data-idx="${i}" aria-disabled="${!hasReqs}">
                  <span class="vn-choice-diamond" aria-hidden="true"></span>
                  <span class="vn-choice-btn__text">${escapeHtml(label)}</span>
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
    if (!silent) this.audio.playUiSfx('nv_buttonentry', { gain: 0.65 });

    // 选项出现：默认状态 choice_button_entry 的 5 个根轨中视觉轨为 m_Alpha 与 m_AnchoredPosition.y（16 帧 60Hz，stopTime=0.25s）。
    // Unity Y 向上，CSS translateY 取 -y；播完取消 fill 以便后续 hover/选中曲线干净接管。
    if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const entryDuration = (choiceEntry.frames.length - 1) * 1000 / 60;
      this.menuLayerEl.querySelectorAll<HTMLElement>('.vn-choice-btn').forEach((btn) => {
        const anim = btn.animate(
          choiceEntry.frames.map(([alpha, y]) => ({ opacity: alpha, transform: `translateY(${-y}px)` })),
          { duration: entryDuration },
        );
        void anim.finished.then(() => anim.cancel()).catch(() => { /* 视图销毁取消时忽略 */ });
      });
    }

    // 使用选项预制体的根变换和透明度曲线，Unity 的纵轴方向与网页相反。
    const buttons = Array.from(this.menuLayerEl.querySelectorAll<HTMLButtonElement>('.vn-choice-btn'));
    const play = (target: HTMLElement, frames: Keyframe[]) => target.animate(frames, {
      duration: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : (frames.length - 1) * 1000 / 60,
      fill: 'forwards',
    }).finished.catch(() => {});
    let resolving = false;
    buttons.forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (resolving) return;
        const idx = Number(btn.dataset.idx);
        const opt = options[idx];
        if (!opt) return;
        resolving = true;
        const canPick = this.store.hasAllItems(opt.requires);
        if (!canPick) {
          this.audio.playUiSfx('nv_needselect', { gain: 0.68 });
          await play(btn.parentElement!, motion.shake.map(([x, y]) => ({ transform: `translate(${x}px, ${-y}px)` })));
          if (!btn.isConnected) return;
          resolving = false;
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
            message: '当前剧情内未持有解锁该分支所需的道具。请先通过其他路线收集对应道具后再试。',
            chipsHtml,
            buttonText: '返回选项',
            audio: this.audio,
          });
          return;
        }
        this.audio.playUiSfx('nv_select', { gain: 0.72 });

        await Promise.all(buttons.map(other => other === btn
          ? play(other.parentElement!, motion.select.map(([x, y, opacity]) => ({ transform: `scale(${x}, ${y})`, opacity })))
          : play(other.parentElement!, motion.other.map(([opacity, y]) => ({ transform: `translateY(${-y}px)`, opacity })))));
        if (!btn.isConnected) return;
        if (opt.flowEdgeId && opt.toGroup && !this.pendingFlowEdges.some((p) => p.edgeId === opt.flowEdgeId)) {
          this.pendingFlowEdges.push({
            edgeId: opt.flowEdgeId,
            toGroup: opt.toGroup,
            requires: [...opt.requires],
            unlocks: [...opt.unlocks],
          });
        }
        // 分支道具统一在 completeScene 对实际选中的边结算发放，避免选项后中途退出即提前获得道具。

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
    if (!this.scene) return;
    if (!canAdvanceNow(!!this.menuLayerEl && !this.menuLayerEl.hidden, !!this.overlayLayerEl && !this.overlayLayerEl.hidden, this.finishing)) return;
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
    if (!this.scene || this.finishing) return;
    if (cur.flowEdges && cur.flowEdges.length > 0) {
      // 多数行只有 1 条候选边；全表唯一多候选行（real_147 同时列 2201 尾声与 2301 隐藏）只结算实际选中的一条，
      // 不把候选列表里的隐藏边一并标记为已经过的路线。
      const selected = selectStepFlowEdges(cur.flowEdges, (toGroup) => {
        const targetNode = this.manifest.nodes.find((n) => n.groupKey === toGroup);
        return !!targetNode && this.store.isNodeVisible(targetNode) && this.store.isNodeUnlocked(targetNode);
      });
      for (const fe of selected) {
        if (!this.pendingFlowEdges.some((p) => p.edgeId === fe.edgeId)) {
          this.pendingFlowEdges.push(structuredClone(fe));
        }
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
    this.clearTimers();
    this.updateControlButtons();
    this.audio.stopAllSceneAudio();

    this.overlayLayerEl.innerHTML = `
      <div class="cutscene-modal">
        <video id="vn-cutscene-video" src="${assetUrl(videoRelPath)}" autoplay controls playsinline></video>
        <button class="btn-outline cutscene-skip" id="cutscene-skip-btn">跳过过场动画 ⏭</button>
      </div>
    `;
    this.overlayLayerEl.hidden = false;

    let cutsceneDone = false;
    const finishCutscene = () => {
      if (cutsceneDone || this.finishing) return;
      cutsceneDone = true;
      const vid = this.overlayLayerEl?.querySelector('#vn-cutscene-video') as HTMLVideoElement | null;
      if (vid) vid.pause();
      this.closeOverlay();
      onDone();
    };

    this.overlayLayerEl.querySelector('#vn-cutscene-video')?.addEventListener('ended', finishCutscene);
    this.overlayLayerEl.querySelector('#cutscene-skip-btn')?.addEventListener('click', finishCutscene);
  }

  private async finishScene(): Promise<void> {
    if (!this.scene || !this.overlayLayerEl || this.finishing) return;
    this.finishing = true;
    this.clearTimers();
    this.isAuto = false;
    this.isSkip = false;
    this.isLogOpen = false;
    this.updateControlButtons();
    this.updateLogButtonState();
    this.audio.stopVoice();

    let result: Awaited<ReturnType<ProgressStore['completeScene']>>;
    try {
      result = await this.store.completeScene(this.scene.groupKey, this.pendingFlowEdges);
    } catch (error) {
      // 写盘或校验异常时解除结算锁并提示玩家，避免界面永久卡死或产生未处理拒绝。
      this.finishing = false;
      await showNoticeDialog({
        title: '结算保存失败',
        message: String(error),
        audio: this.audio,
      });
      return;
    }
    // 原版 ScenarioExecutor 在剧情结束时对 _uiObjectForHide（Displays 根）做隐藏；结算持久化已完成，此处隐藏对白显示层。
    const finishedWrap = this.container.querySelector<HTMLElement>('#vn-dialogue-wrap');
    const finishedTop = this.container.querySelector<HTMLElement>('#vn-topbar');
    if (finishedWrap) { finishedWrap.hidden = true; finishedWrap.style.opacity = ''; }
    if (finishedTop) finishedTop.hidden = true;
    this.container.querySelector('#vn-screen')?.setAttribute('data-finish-shown', '1');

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

    const nextNodeKey = result.nextGroup;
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

    if (this.allowWarmup() && nextNode) void loadScene(nextNode.groupKey).catch(() => {});
    this.overlayLayerEl.querySelector('#finish-replay-btn')?.addEventListener('click', () => {
      this.closeOverlay();
      this.finishing = false;
      this.isUiHidden = false;
      this.isLogOpen = false;
      if (finishedWrap) finishedWrap.hidden = false;
      if (finishedTop) finishedTop.hidden = false;
      this.container.querySelector('#vn-screen')?.setAttribute('data-finish-shown', '0');
      this.container.querySelector('#vn-screen')?.setAttribute('data-ui-hidden', 'false');
      this.lineIndex = 0;
      this.pendingFlowEdges = [];
      this.updateLogButtonState();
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

  private openLogModal(): void {
    if (!this.overlayLayerEl || this.finishing) return;
    this.pauseAdvanceTimers();
    this.isLogOpen = true;
    this.updateLogButtonState();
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
                  <span class="log-item__speaker">${l.speaker ? escapeHtml(l.speaker) : '旁白'}</span>
                  ${l.voicePath ? `<button class="log-voice-btn" data-idx="${idx}">🔊 重听</button>` : ''}
                </div>
                <div class="log-item__text">${escapeHtml(l.text)}</div>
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
    if (!this.overlayLayerEl || !this.scene || this.finishing) return;
    this.pauseAdvanceTimers();
    const lang = this.store.state.settings.language;
    const sceneTitle = lang === 'ja' ? this.scene.titleJa || this.scene.titleZh : this.scene.titleZh || this.scene.titleJa;
    const slotsHtml = Array.from({ length: 6 }, (_, i) => i + 1)
      .map((slotId) => {
        const s = this.store.state.slots.find((x) => x.id === slotId);
        return `
          <div class="save-slot">
            <div class="save-slot__info">
              <div class="save-slot__title">存档 ${slotId} ${s ? `— ${escapeHtml(s.sceneTitle)}` : '（空）'}</div>
              <div class="save-slot__meta">${s ? `${escapeHtml(s.savedAt)} · 第 ${s.lineIndex + 1} 句：${escapeHtml(s.linePreview)}` : '点击保存当前阅读进度'}</div>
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
      btn.addEventListener('click', async () => {
        if (!this.scene) return;
        const id = Number(btn.dataset.id);
        const cur = this.scene.lines[this.lineIndex];
        try {
          await this.store.saveSlot({
            id,
            groupKey: this.scene.groupKey,
            sceneTitle,
            lineIndex: this.lineIndex,
            linePreview: this.formatText(cur ? (lang === 'ja' ? cur.ja || cur.zhCN : cur.zhCN || cur.ja) : '').slice(0, 32),
            pendingFlowEdges: this.pendingFlowEdges,
          });
          this.openSaveModal();
        } catch (error) {
          await showNoticeDialog({
            title: '存档保存失败',
            message: String(error),
            audio: this.audio,
          });
        }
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
      this.overlayLayerEl.hidden = true;
      this.overlayLayerEl.innerHTML = '';
    }
    this.isLogOpen = false;
    this.updateLogButtonState();
    if (this.scene && !this.finishing) {
      if (this.isAuto && !this.isTyping) this.scheduleAutoAdvance();
      if (this.isSkip && !this.isTyping) this.scheduleSkipTick();
    }
  }

  public destroy(): void {
    window.clearTimeout(this.warmTimer);
    this.voiceWarmup?.abort();
    this.sceneRequest++;
    this.finishing = true;
    this.clearTimers();
    this.audio.stopAllSceneAudio();
    window.removeEventListener('keydown', this.handleKeyDown);
    for (const vid of this.container.querySelectorAll('video')) {
      try { vid.pause(); } catch { /* 忽略 */ }
    }
    for (const el of this.container.querySelectorAll('*')) {
      el.getAnimations().forEach((a) => { try { a.cancel(); } catch { /* 忽略已释放动画 */ } });
    }
    if (this.stage) {
      this.stage.destroy();
      this.stage = null;
    }
    this.scene = null;
    this.container.innerHTML = '';
  }
}
