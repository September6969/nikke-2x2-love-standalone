import './styles.css';
import './mobile.css';
import { AudioController } from './core/audio';
import { dataUrl } from './core/content';
import { ProgressStore } from './core/store';
import type { GameManifest } from './types';
import { FlowMapView, type FlowViewState } from './ui/FlowMapView';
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
    const store = new ProgressStore(manifest);
    await store.load();

    const audio = new AudioController(manifest, store.state.settings);

    let activeView: { destroy?: () => void } | null = null;
    // 跨视图保留流程图所在篇章、缩放与平移位置，避免从剧情返回时总是跳回序章
    let savedFlowState: FlowViewState = {
      tab: 'part1',
      scale: 0.85,
      panX: 48,
      panY: 48,
      needsCenterY: true,
      lastGroupKey: null,
    };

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

    const mountFlow = (focusGroupKey?: string | null) => {
      activeView?.destroy?.();
      if (focusGroupKey) {
        savedFlowState.lastGroupKey = focusGroupKey;
      }
      activeView = new FlowMapView(
        root,
        manifest,
        store,
        audio,
        (groupKey) => {
          savedFlowState.lastGroupKey = groupKey;
          void mountPlayer(groupKey, 0, []);
        },
        () => mountHub(),
        savedFlowState,
        (next) => {
          savedFlowState = next;
        },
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
      savedFlowState.lastGroupKey = groupKey;
      const player = new VNPlayerView(
        root,
        manifest,
        store,
        audio,
        () => mountFlow(groupKey),
        (nextKey, nextIdx) => {
          savedFlowState.lastGroupKey = nextKey;
          void mountPlayer(nextKey, nextIdx ?? 0, []);
        },
      );
      activeView = player;
      await player.openScene(groupKey, initialLineIndex, pendingEdges);
    };

    mountHub();
  } catch (err) {
    root.innerHTML = `
      <div class="boot-error">
        <h2>启动失败</h2>
        <pre></pre>
      </div>
    `;
    root.querySelector('pre')!.textContent = String(err);
  }
}

void bootstrap();
