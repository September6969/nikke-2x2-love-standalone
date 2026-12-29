import type { CompiledScene, PlayerProgress } from './types';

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

let mediaAliases: Record<string, string> = {};
let compatibleAudio: Record<string, string> = {};

function cleanPath(path: string): string {
  return path.replace(/^\/+/, '');
}

function webUrl(dir: string, path: string): string {
  return new URL(dir + '/' + path.split('/').map(encodeURIComponent).join('/'), document.baseURI).href;
}

export async function initializePlatform(): Promise<void> {
  if (window.nikkeHost) return;
  const response = await fetch(dataUrl('asset-index.json'));
  if (!response.ok) throw new Error('无法读取网页资源索引 (' + response.status + ')');
  const index = await response.json() as {
    aliases: Record<string, string>;
    aacFallbacks: Record<string, string>;
  };
  mediaAliases = index.aliases;
  const audio = new Audio();
  if (!audio.canPlayType('audio/ogg; codecs="opus"') && audio.canPlayType('audio/mp4; codecs="mp4a.40.2"')) {
    compatibleAudio = index.aacFallbacks;
  }
}

export function assetUrl(path: string): string {
  const clean = cleanPath(path);
  if (window.nikkeHost) return 'asset://media/' + clean;
  const resolved = mediaAliases[clean] ?? clean;
  return webUrl('media', compatibleAudio[resolved] ?? resolved);
}

export function dataUrl(path: string): string {
  const clean = cleanPath(path);
  return window.nikkeHost ? 'asset://data/' + clean : webUrl('data', clean);
}

let latestScene: { groupKey: string; request: Promise<CompiledScene> } | undefined;

export function loadScene(groupKey: string): Promise<CompiledScene> {
  const browser = !window.nikkeHost;
  if (browser && latestScene?.groupKey === groupKey) return latestScene.request;
  const url = dataUrl('scenes/' + groupKey + '.json');
  const request = (async () => {
    let response = await fetch(url).catch((error: unknown) => {
      if (!browser) throw error;
      return null;
    });
    if (browser && (!response || response.status >= 500)) {
      await new Promise((resolve) => window.setTimeout(resolve, 350));
      response = await fetch(url);
    }
    if (!response?.ok) throw new Error('无法加载场景文件：' + groupKey);
    return await response.json() as CompiledScene;
  })();
  if (browser) {
    latestScene = { groupKey, request };
    void request.catch(() => { if (latestScene?.request === request) latestScene = undefined; });
  }
  return request;
}

export async function toggleFullscreen(): Promise<void> {
  if (window.nikkeHost) {
    await window.nikkeHost.toggleFullscreen();
  } else if (document.fullscreenElement) {
    await document.exitFullscreen();
  } else if (document.fullscreenEnabled) {
    await document.documentElement.requestFullscreen();
  }
}
