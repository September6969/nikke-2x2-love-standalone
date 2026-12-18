import type { ProgressPersistencePort } from '../core/store';
import type { PlayerProgress } from '../types';

const STORAGE_FALLBACK_KEY = 'nikke_2x2_love_progress_v1';

declare global {
  interface Window {
    nikkeHost?: {
      readSave: () => Promise<PlayerProgress | null>;
      writeSave: (data: PlayerProgress) => Promise<boolean>;
      resetSave: () => Promise<boolean>;
      toggleFullscreen: () => Promise<boolean>;
    };
  }
}

const webProgress: ProgressPersistencePort = {
  timing: 'sync',
  read() {
    try {
      const raw = localStorage.getItem(STORAGE_FALLBACK_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  },
  write(data) {
    localStorage.setItem(STORAGE_FALLBACK_KEY, JSON.stringify(data));
  },
  remove() {
    localStorage.removeItem(STORAGE_FALLBACK_KEY);
  },
};

export function resolveProgressPersistence(): ProgressPersistencePort {
  const host = window.nikkeHost;
  if (!host) return webProgress;
  return {
    timing: 'async',
    read: () => host.readSave(),
    write: (data) => host.writeSave(data),
    remove: () => host.resetSave(),
  };
}
