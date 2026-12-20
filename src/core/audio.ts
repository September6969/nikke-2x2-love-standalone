import type { GameManifest, PlayerSettings } from '../types';
import { assetUrl } from './content';

export { assetUrl, dataUrl } from './content';

/**
 * 多通道音频管理器：
 * - BGM 通道（带交叉淡入淡出和 inherit 状态延续）
 * - 环境声 Ambient 通道（循环）
 * - 音效 SFX 通道（一次性）
 * - 语音 Voice 通道（带实时 WebAudio AnalyserNode 音量包络提取，用于驱动 Spine 口型动画）
 */
export class AudioController {
  private manifest: GameManifest;
  private settings: PlayerSettings;

  private bgmAudio: HTMLAudioElement | null = null;
  private currentBgmKey: string | null = null;

  private ambientAudio: HTMLAudioElement | null = null;
  private currentAmbientKey: string | null = null;

  private voiceAudio: HTMLAudioElement | null = null;
  private audioCtx: AudioContext | null = null;
  private voiceAnalyser: AnalyserNode | null = null;
  private voiceGain: GainNode | null = null;
  private voiceDataArray: Uint8Array<ArrayBuffer> | null = null;
  private isVoicePlaying = false;

  private readonly activeSfx = new Set<HTMLAudioElement>();
  private uiSfxBus: GainNode | null = null;

  // WebAudio 低延迟 UI / 打字机音效缓存池
  private uiSfxBuffers = new Map<string, AudioBuffer>();
  private uiSfxPending = new Map<string, Promise<AudioBuffer | null>>();
  private lastUiSfxAt = new Map<string, number>();

  constructor(manifest: GameManifest, settings: PlayerSettings) {
    this.manifest = manifest;
    this.settings = settings;
    this.preloadUiSfx([
      'nv_textwriter',
      'uis_button',
      'uis_back',
      'uis_tap',
      'nv_buttonentry',
      'nv_select',
      'nv_needselect',
    ]);
  }

  private getOrCreateContext(): AudioContext | null {
    if (!this.audioCtx && typeof AudioContext !== 'undefined') {
      try {
        this.audioCtx = new AudioContext();
      } catch {
        return null;
      }
    }
    return this.audioCtx;
  }

  public preloadUiSfx(keys: string[]): void {
    for (const k of keys) {
      if (this.manifest.sfx[k]) {
        void this.loadUiSfxBuffer(k);
      }
    }
  }

  private loadUiSfxBuffer(key: string): Promise<AudioBuffer | null> {
    const cached = this.uiSfxBuffers.get(key);
    if (cached) return Promise.resolve(cached);
    const pending = this.uiSfxPending.get(key);
    if (pending) return pending;

    const rel = this.manifest.sfx[key];
    const ctx = this.getOrCreateContext();
    if (!rel || !ctx) return Promise.resolve(null);

    const task = fetch(assetUrl(rel))
      .then((resp) => (resp.ok ? resp.arrayBuffer() : Promise.reject(new Error(`HTTP ${resp.status}`))))
      .then((arr) => ctx.decodeAudioData(arr))
      .then((buf) => {
        this.uiSfxBuffers.set(key, buf);
        this.uiSfxPending.delete(key);
        return buf;
      })
      .catch(() => {
        this.uiSfxPending.delete(key);
        return null;
      });

    this.uiSfxPending.set(key, task);
    return task;
  }

  private triggerBuffer(buf: AudioBuffer, gainScale: number, rate: number): void {
    const ctx = this.getOrCreateContext();
    if (!ctx || ctx.state !== 'running') return;
    if (this.channelVolume('sfxVolume') === 0) return;
    // 共享音效总线让正在响的打字、按钮音也能即时静音，不重启缓冲区。
    if (!this.uiSfxBus) {
      this.uiSfxBus = ctx.createGain();
      this.uiSfxBus.gain.value = this.channelVolume('sfxVolume');
      this.uiSfxBus.connect(ctx.destination);
    }

    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const gain = ctx.createGain();
    gain.gain.value = Math.max(0, Math.min(1, gainScale));
    src.connect(gain);
    gain.connect(this.uiSfxBus);
    src.onended = () => { src.disconnect(); gain.disconnect(); };
    src.start();
  }

  /**
   * 播放通用 UI / 剧情按钮 / BlaBla 短音效（优先走预解码 WebAudio 零延迟缓冲）
   */
  public playUiSfx(
    key: string,
    options: { gain?: number; rate?: number; minIntervalMs?: number; skipIfSuspended?: boolean } = {},
  ): void {
    if (this.channelVolume('sfxVolume') === 0 || !this.manifest.sfx[key]) return;
    const now = performance.now();
    if (options.minIntervalMs) {
      const prev = this.lastUiSfxAt.get(key) ?? 0;
      if (now - prev < options.minIntervalMs) return;
    }

    const ctx = this.getOrCreateContext();
    if (!ctx) return;
    if (ctx.state === 'suspended' && options.skipIfSuspended) return;

    this.lastUiSfxAt.set(key, now);
    const gainScale = options.gain ?? 0.72;
    const rate = options.rate ?? 1;
    const cached = this.uiSfxBuffers.get(key);
    if (ctx.state === 'running' && cached) {
      this.triggerBuffer(cached, gainScale, rate);
      return;
    }

    const fire = async () => {
      if (ctx.state === 'suspended') {
        try {
          await ctx.resume();
        } catch {
          return;
        }
      }
      const buf = cached ?? (await this.loadUiSfxBuffer(key));
      if (buf) {
        this.triggerBuffer(buf, gainScale, rate);
      }
    };
    void fire();
  }

  /**
   * 无配音台词逐字浮现时的原版打字机音效（nv_textwriter）
   */
  public playTypewriterTick(textSpeedMs: number): void {
    // 正常/快速打字时节流到约 58ms，避免连音重叠发糊；慢速逐字时每字清晰敲响
    const minIntervalMs = textSpeedMs >= 50 ? 48 : 58;
    const rate = 0.98 + Math.random() * 0.04;
    this.playUiSfx('nv_textwriter', {
      gain: 0.42,
      rate,
      minIntervalMs,
      skipIfSuspended: true,
    });
  }

  private get masterGain(): number {
    return this.settings.muted ? 0 : this.settings.masterVolume;
  }

  private channelVolume(channel: 'bgmVolume' | 'sfxVolume' | 'voiceVolume'): number {
    return this.masterGain * this.settings[channel];
  }

  // 过场是已混音的独立媒体，不套用 BGM/语音分轨。原生控件可再调低，但不能盖过全局静音/上限。
  public applyCutsceneVolume(video: HTMLVideoElement): void {
    video.volume = this.masterGain;
    video.addEventListener('volumechange', () => {
      if (video.volume > this.masterGain) video.volume = this.masterGain;
    });
  }

  public updateSettings(settings: PlayerSettings): void {
    this.settings = settings;
    if (this.bgmAudio) this.bgmAudio.volume = this.channelVolume('bgmVolume');
    const sfx = this.channelVolume('sfxVolume');
    if (this.ambientAudio) this.ambientAudio.volume = sfx * 0.6;
    if (this.voiceGain) this.voiceGain.gain.value = this.channelVolume('voiceVolume');
    else if (this.voiceAudio) this.voiceAudio.volume = this.channelVolume('voiceVolume');
    for (const sound of this.activeSfx) sound.volume = sfx;
    if (this.uiSfxBus) this.uiSfxBus.gain.value = sfx;
  }

  public applyBgm(command: 'set' | 'stop' | 'inherit', key: string | null): void {
    if (command === 'inherit') return;
    if (command === 'stop' || !key) {
      this.stopBgm();
      return;
    }
    if (this.currentBgmKey === key && this.bgmAudio && !this.bgmAudio.paused) {
      return;
    }
    const info = this.manifest.bgm[key];
    if (!info || !info.path) {
      this.stopBgm();
      return;
    }
    this.stopBgm();
    this.currentBgmKey = key;
    const audio = new Audio(assetUrl(info.path));
    audio.loop = true;
    audio.volume = this.channelVolume('bgmVolume');
    audio.play().catch(() => {});
    this.bgmAudio = audio;
  }

  public playExplicitBgm(key: string): void {
    this.applyBgm('set', key);
  }

  public stopBgm(): void {
    if (this.bgmAudio) {
      this.bgmAudio.pause();
      this.bgmAudio.src = '';
      this.bgmAudio = null;
    }
    this.currentBgmKey = null;
  }

  public applyAmbient(command: 'set' | 'stop' | 'inherit', key: string | null): void {
    if (command === 'inherit') return;
    if (command === 'stop' || !key) {
      this.stopAmbient();
      return;
    }
    if (this.currentAmbientKey === key && this.ambientAudio && !this.ambientAudio.paused) {
      return;
    }
    const rel = this.manifest.sfx[key];
    if (!rel) {
      this.stopAmbient();
      return;
    }
    this.stopAmbient();
    this.currentAmbientKey = key;
    const audio = new Audio(assetUrl(rel));
    audio.loop = true;
    audio.volume = this.channelVolume('sfxVolume') * 0.6;
    audio.play().catch(() => {});
    this.ambientAudio = audio;
  }

  public stopAmbient(): void {
    if (this.ambientAudio) {
      this.ambientAudio.pause();
      this.ambientAudio.src = '';
      this.ambientAudio = null;
    }
    this.currentAmbientKey = null;
  }

  public playSfx(key: string | null): void {
    if (!key) return;
    const rel = this.manifest.sfx[key];
    if (!rel) return;
    const audio = new Audio(assetUrl(rel));
    audio.volume = this.channelVolume('sfxVolume');
    this.activeSfx.add(audio);
    const release = () => this.activeSfx.delete(audio);
    audio.addEventListener('ended', release, { once: true });
    audio.addEventListener('error', release, { once: true });
    audio.play().catch(release);
  }

  public playVoice(relPath: string | null, onEnded?: () => void): void {
    this.stopVoice();
    if (!relPath) return;

    const audio = new Audio(assetUrl(relPath));
    audio.crossOrigin = 'anonymous';
    audio.volume = this.channelVolume('voiceVolume');
    this.voiceAudio = audio;
    this.isVoicePlaying = true;

    try {
      if (!this.audioCtx) {
        this.audioCtx = new AudioContext();
      }
      if (this.audioCtx.state === 'suspended') {
        void this.audioCtx.resume();
      }
      const source = this.audioCtx.createMediaElementSource(audio);
      const analyser = this.audioCtx.createAnalyser();
      analyser.fftSize = 128;
      // 声音包络在增益之前采样：调低音量不会把人物的口型一并关掉。
      const gain = this.audioCtx.createGain();
      gain.gain.value = this.channelVolume('voiceVolume');
      source.connect(analyser);
      analyser.connect(gain);
      gain.connect(this.audioCtx.destination);
      this.voiceGain = gain;
      audio.volume = 1;
      this.voiceAnalyser = analyser;
      this.voiceDataArray = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
    } catch {
      this.voiceAnalyser = null;
      this.voiceDataArray = null;
    }

    let settled = false;
    const finish = () => {
      if (settled || this.voiceAudio !== audio) return;
      settled = true;
      this.isVoicePlaying = false;
      onEnded?.();
    };
    audio.addEventListener('ended', finish);
    audio.addEventListener('error', finish);
    audio.play().catch(finish);
  }

  public stopVoice(): void {
    this.isVoicePlaying = false;
    if (this.voiceAudio) {
      this.voiceAudio.pause();
      this.voiceAudio.src = '';
      this.voiceAudio = null;
    }
    this.voiceAnalyser?.disconnect();
    this.voiceGain?.disconnect();
    this.voiceGain = null;
    this.voiceAnalyser = null;
    this.voiceDataArray = null;
  }

  public stopAllSceneAudio(): void {
    this.stopVoice();
    this.stopAmbient();
    this.stopBgm();
  }

  public getIsVoicePlaying(): boolean {
    return this.isVoicePlaying && !!this.voiceAudio && !this.voiceAudio.paused;
  }

  /**
   * 返回当前配音能量（0..1），用于驱动 Spine 4.1 的 talk_a / talk_i / talk_u / talk_close 口型混合
   */
  public getVoiceAmplitude(): number {
    if (!this.getIsVoicePlaying()) return 0;
    if (!this.voiceAnalyser || !this.voiceDataArray) {
      // 如果 Analyser 未能接上，用正弦波动兜底
      return 0.55;
    }
    this.voiceAnalyser.getByteFrequencyData(this.voiceDataArray);
    let sum = 0;
    const len = this.voiceDataArray.length;
    for (let i = 0; i < len; i++) {
      sum += this.voiceDataArray[i];
    }
    return Math.min(1, sum / (len * 95));
  }
}
