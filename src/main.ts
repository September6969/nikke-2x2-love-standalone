import './styles.css';
import { AudioController } from './core/audio';
import { dataUrl, initializePlatform } from './platform';
import { ProgressStore } from './core/store';
import type { GameManifest } from './types';
import { FlowMapView } from './ui/FlowMapView';
import { HubView } from './ui/HubView';
import { showNoticeDialog } from './ui/Modals';
import { VNPlayerView } from './ui/VNPlayerView';

async function bootstrap(): Promise<void> {
  const root = document.getElementById('app');
  if (!root) return;

  root.innerHTML = `<div class="boot-screen">正在载入 2×2 LOVE 离线档案与 Spine 4.1 引擎...</div>`;

  try {
    // 两份索引彼此独立，等待两者完成后再创建播放器。
    const [, resp] = await Promise.all([initializePlatform(), fetch(dataUrl('manifest.json'))]);
    if (!resp.ok) {
      throw new Error(`无法加载 manifest.json (${resp.status})，请先运行 tools/compile_data.py`);
    }
    const manifest = (await resp.json()) as GameManifest;
    const store = new ProgressStore(manifest);
    await store.load();

    const audio = new AudioController(manifest, store.state.settings);
    if (!window.nikkeHost) {
      root.addEventListener('click', () => audio.unlockPlayback(), { capture: true, once: true });
    }

    let activeView: { destroy?: () => void } | null = null;

    const mountHub = () => {
      activeView?.destroy?.();
      activeView = new HubView(
        root,
        manifest,
        store,
        audio,
        () => mountFlow(),
        (groupKey, lineIndex, pendingEdges) => void mountPlayer(groupKey, lineIndex, pendingEdges),
      );
    };

    const mountFlow = () => {
      activeView?.destroy?.();
      activeView = new FlowMapView(
        root,
        manifest,
        store,
        audio,
        (groupKey) => void mountPlayer(groupKey, 0, []),
        () => mountHub(),
      );
    };

    const mountPlayer = async (
      groupKey: string,
      initialLineIndex = 0,
      pendingEdges: Array<{
        edgeId: number;
        toGroup: string;
        requires: number[];
        unlocks: number[];
      }> = [],
    ) => {
      activeView?.destroy?.();
      const player = new VNPlayerView(
        root,
        manifest,
        store,
        audio,
        () => mountFlow(),
        (nextKey, nextIdx) => void mountPlayer(nextKey, nextIdx ?? 0, []),
      );
      activeView = player;
      try {
        await player.openScene(groupKey, initialLineIndex, pendingEdges);
      } catch (error) {
        if (activeView !== player) return;
        mountFlow();
        await showNoticeDialog({ title: '无法打开剧情', message: String(error), audio });
      }
    };

    mountHub();
  } catch (err) {
    root.innerHTML = `
      <div class="boot-error">
        <h2>启动失败</h2>
        <pre>${String(err)}</pre>
      </div>
    `;
  }
}

void bootstrap();
