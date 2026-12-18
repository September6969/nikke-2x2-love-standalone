import type { CompiledScene, FlowNode, MenuOption, SceneLine } from '../types';

export type PendingFlowEdge = SceneLine['flowEdges'][number];
export type StoryStep = 'none' | 'present' | 'finish';

/** In-memory story position and ordered flow edges. No audio, timing or I/O. */
export class StorySession {
  private activeScene: CompiledScene | null = null;
  private index = 0;
  private orderedEdges: PendingFlowEdge[] = [];
  private readonly lineKeyToIndex = new Map<string, number>();

  public get scene(): CompiledScene | null {
    return this.activeScene;
  }

  public get lineIndex(): number {
    return this.index;
  }

  public get currentLine(): SceneLine | undefined {
    return this.activeScene?.lines[this.index];
  }

  public get pendingFlowEdges(): PendingFlowEdge[] {
    return this.orderedEdges;
  }

  public restorePendingEdges(edges: PendingFlowEdge[]): void {
    // Keep the original shallow copy, including edge objects and their order.
    this.orderedEdges = [...edges];
  }

  public loadScene(scene: CompiledScene, initialIndex: number): void {
    this.activeScene = scene;
    this.lineKeyToIndex.clear();
    scene.lines.forEach((line, i) => this.lineKeyToIndex.set(line.lineKey, i));
    this.index = Math.max(0, Math.min(initialIndex, scene.lines.length - 1));
  }

  public recordChoiceEdge(option: MenuOption): void {
    if (!option.flowEdgeId || !option.toGroup) return;
    this.orderedEdges.push({
      edgeId: option.flowEdgeId,
      toGroup: option.toGroup,
      requires: option.requires,
      unlocks: option.unlocks,
    });
  }

  public jumpTo(target: string | null): boolean {
    if (!target) return false;
    const index = this.lineKeyToIndex.get(target);
    if (index === undefined) return false;
    this.index = index;
    return true;
  }

  public stepAfter(line: SceneLine): StoryStep {
    if (!this.activeScene) return 'none';
    if (line.flowEdges && line.flowEdges.length > 0) {
      for (const edge of line.flowEdges) this.orderedEdges.push(edge);
    }
    if (this.jumpTo(line.jumpTarget)) return 'present';
    if (line.endBranch || this.index >= this.activeScene.lines.length - 1) return 'finish';
    this.index += 1;
    return 'present';
  }

  public nextGroup(unlockedNodes: string[], nodes: FlowNode[]): string | null {
    return this.orderedEdges.find((edge) => edge.toGroup)?.toGroup ||
      unlockedNodes[0] ||
      nodes.find((node) => node.groupKey === this.activeScene?.groupKey)?.nextGroup ||
      null;
  }

  public restart(): void {
    this.index = 0;
    this.orderedEdges = [];
  }

  public closeScene(): void {
    this.activeScene = null;
  }
}
