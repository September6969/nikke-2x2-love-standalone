import './styles.css';
import { AudioController, dataUrl } from './core/audio';
import { ProgressStore } from './core/store';
import { resolveProgressPersistence } from './platform/progressPersistence';
import type { GameManifest } from './types';
import { FlowMapView } from './ui/FlowMapView';
import { HubView } from './ui/HubView';
import { VNPlayerView } from './ui/VNPlayerView';

async function bootstrap(): Promise<void> {
  const root = document.getElementById('app');
  if (!root) return;

  root.innerHTML = `<div class="boot-screen">正在载入 2×2 LOVE 离线档案与 Spine 4.1 引擎...</div>`;

  try {
    const resp = await fetch(dataUrl('manifest.json'));
    if (!resp.ok) {
      throw new Error(`无法加载 manifest.json (${resp.status})，请先运行 tools/compile_data.py`);
    }
    const manifest = (await resp.json()) as GameManifest;
    const store = new ProgressStore(manifest, resolveProgressPersistence);
    await store.load();

    const audio = new AudioController(manifest, store.state.settings);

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
      await player.openScene(groupKey, initialLineIndex, pendingEdges);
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
