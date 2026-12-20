import type { AudioController } from '../core/audio';
import type { ProgressStore } from '../core/store';

const channels = [
  ['masterVolume', 'master', '总音量'],
  ['bgmVolume', 'bgm', 'BGM 音量'],
  ['sfxVolume', 'sfx', '音效音量'],
  ['voiceVolume', 'voice', '语音音量'],
] as const;

/** 首页与剧情共用同一组设置。拖动时试听，仅在操作完成时写入存档。 */
export function mountVolumeControls(host: HTMLElement, store: ProgressStore, audio: AudioController): void {
  const settings = store.state.settings;
  for (const [key, id, title] of channels) {
    const row = document.createElement('label');
    row.className = 'setting-row';
    const caption = document.createElement('span');
    const value = document.createElement('span');
    value.setAttribute('aria-hidden', 'true');
    caption.append(title, ' ', value);
    const input = document.createElement('input');
    input.id = 'set-' + id;
    input.type = 'range';
    input.min = '0';
    input.max = '1';
    input.step = '0.01';
    input.value = String(settings[key]);
    const updateLabel = () => {
      const percent = Math.round(input.valueAsNumber * 100) + '%';
      value.textContent = percent;
      input.setAttribute('aria-valuetext', percent);
    };
    updateLabel();
    const apply = () => {
      settings[key] = input.valueAsNumber;
      updateLabel();
      audio.updateSettings(settings);
    };
    input.addEventListener('input', apply);
    input.addEventListener('change', () => { apply(); void store.save(); });
    row.append(caption, input);
    host.append(row);
  }

  const row = document.createElement('label');
  row.className = 'setting-row';
  const mute = document.createElement('input');
  mute.id = 'set-muted';
  mute.type = 'checkbox';
  mute.checked = settings.muted;
  mute.addEventListener('change', () => {
    settings.muted = mute.checked;
    audio.updateSettings(settings);
    void store.save();
  });
  row.append('全部静音', mute);
  host.append(row);
}
