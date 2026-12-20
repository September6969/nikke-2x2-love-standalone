import type { FlowEdge, FlowNode, GameManifest, PlayerProgress, SaveSlot } from '../types';

const NICKNAME_PLACEHOLDER_RE = /\{AccountData\.NickName\}|\{nickname\}/gi;

/**
 * 统一替换剧情文本、说话人、选项及 BlaBla 中的玩家昵称占位符
 */
export function formatDisplayText(raw: string | null | undefined, nickname?: string): string {
  const nick = nickname?.trim() || '指挥官';
  return (raw || '').replace(NICKNAME_PLACEHOLDER_RE, nick);
}

const STORAGE_FALLBACK_KEY = 'nikke_2x2_love_progress_v1';

const DEFAULT_PROGRESS: PlayerProgress = {
  unlockedNodes: ['event_twoxtwolove_1ch_prologue'],
  completedNodes: [],
  readLines: 0,
  ownedItems: [],
  consumedItems: [],
  unlockedAlbums: [],
  seenTutorials: false,
  slots: [],
  settings: {
    language: 'zh-CN',
    nickname: '指挥官',
    masterVolume: 1,
    muted: false,
    bgmVolume: 0.65,
    sfxVolume: 0.8,
    voiceVolume: 1.0,
    autoSpeedMs: 1800,
    textSpeedMs: 22,
    showSubtitlesJa: false,
  },
};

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

export class ProgressStore {
  public state: PlayerProgress = structuredClone(DEFAULT_PROGRESS);
  private manifest: GameManifest;
  private listeners: Set<() => void> = new Set();

  constructor(manifest: GameManifest) {
    this.manifest = manifest;
  }

  public subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    for (const fn of this.listeners) fn();
  }

  public async load(): Promise<void> {
    let loaded: PlayerProgress | null = null;
    if (window.nikkeHost) {
      loaded = await window.nikkeHost.readSave();
    } else {
      try {
        const raw = localStorage.getItem(STORAGE_FALLBACK_KEY);
        if (raw) loaded = JSON.parse(raw);
      } catch {
        loaded = null;
      }
    }

    if (loaded) {
      this.state = {
        ...structuredClone(DEFAULT_PROGRESS),
        ...loaded,
        settings: {
          ...DEFAULT_PROGRESS.settings,
          ...(loaded.settings || {}),
        },
      };
      // 旧存档没有总音量/静音字段；损坏的数值也不能交给 HTMLMediaElement.volume。
      const s = this.state.settings;
      for (const key of ['masterVolume', 'bgmVolume', 'sfxVolume', 'voiceVolume'] as const) {
        s[key] = Number.isFinite(s[key]) ? Math.min(1, Math.max(0, s[key])) : DEFAULT_PROGRESS.settings[key];
      }
      s.muted = s.muted === true;
    }

    // 确保入口节点（序章）始终处于已解锁状态
    this.ensureNodeUnlocked('event_twoxtwolove_1ch_prologue');
    this.evaluateAutoUnlocks();
  }

  public async save(): Promise<void> {
    this.notify();
    if (window.nikkeHost) {
      await window.nikkeHost.writeSave(this.state);
    } else {
      localStorage.setItem(STORAGE_FALLBACK_KEY, JSON.stringify(this.state));
    }
  }

  public async reset(): Promise<void> {
    const keepSettings = structuredClone(this.state.settings);
    this.state = {
      ...structuredClone(DEFAULT_PROGRESS),
      settings: keepSettings,
    };
    if (window.nikkeHost) {
      await window.nikkeHost.resetSave();
    } else {
      localStorage.removeItem(STORAGE_FALLBACK_KEY);
    }
    await this.save();
  }

  public ensureNodeUnlocked(groupKey: string): void {
    const target = this.manifest.nodes.find((n) => n.groupKey === groupKey);
    if (target && target.hiddenCondition > 0) {
      const reqNode = this.manifest.nodes.find((n) => n.flowId === target.hiddenCondition);
      if (reqNode && !this.state.completedNodes.includes(reqNode.groupKey)) {
        return;
      }
    }
    if (!this.state.unlockedNodes.includes(groupKey)) {
      this.state.unlockedNodes.push(groupKey);
    }
  }

  public isNodeUnlocked(node: FlowNode): boolean {
    if (this.state.unlockedNodes.includes(node.groupKey)) return true;
    // 隐藏章条件（hidden_condition == flow_id）
    if (node.hiddenCondition > 0) {
      const reqNode = this.manifest.nodes.find((n) => n.flowId === node.hiddenCondition);
      if (reqNode && this.state.completedNodes.includes(reqNode.groupKey)) {
        return true;
      }
    }
    return false;
  }

  public isNodeCompleted(groupKey: string): boolean {
    return this.state.completedNodes.includes(groupKey);
  }

  public hasItem(itemId: number): boolean {
    return this.state.ownedItems.includes(itemId);
  }

  public hasAllItems(reqIds: number[]): boolean {
    return reqIds.every((id) => this.hasItem(id));
  }

  public grantItems(itemIds: number[]): number[] {
    const newlyAdded: number[] = [];
    for (const id of itemIds) {
      if (!this.state.ownedItems.includes(id)) {
        this.state.ownedItems.push(id);
        newlyAdded.push(id);
      }
    }
    return newlyAdded;
  }

  public unlockAlbumByImageKey(bgKey: string | null): void {
    if (!bgKey) return;
    const low = bgKey.toLowerCase();
    for (const entry of this.manifest.album) {
      if (
        entry.imageKey.toLowerCase() === low ||
        entry.galleryName.toLowerCase() === low
      ) {
        if (!this.state.unlockedAlbums.includes(entry.id)) {
          this.state.unlockedAlbums.push(entry.id);
        }
      }
    }
  }

  /**
   * 检查无前置选择的顺序章节（如 prologue -> 1ch_01、尾声触发隐藏章）与原版周目里程碑道具：
   * - 1064 优秀教师资格证：Part 1 教师线任意 Normal/True 结局通关
   * - 1065 优秀学生证：Part 1 学生线任意 Normal/True 结局通关
   * - 1003 黑暗之匙 A：Part 1 任意 Normal/True 结局通关（解锁 Story I 的 6 个 Bad End）
   * - 1004 黑暗之匙 B：Part 2 任意 Normal/Real 结局通关（解锁 Story II 的 4 个 Bad End）
   */
  public evaluateAutoUnlocks(): number[] {
    const milestoneItems: number[] = [];

    const hasP1TeacherClear = this.state.completedNodes.some(
      (k) => k.startsWith('event_twoxtwolove_1ch_10_t_') && !k.endsWith('_bad'),
    );
    const hasP1StudentClear = this.state.completedNodes.some(
      (k) => k.startsWith('event_twoxtwolove_1ch_10_s_') && !k.endsWith('_bad'),
    );
    const hasP2Clear = this.state.completedNodes.some(
      (k) => k.startsWith('event_twoxtwolove_2ch_10_') && !k.endsWith('_bad'),
    );

    if (hasP1TeacherClear) {
      milestoneItems.push(...this.grantItems([1064]));
    }
    if (hasP1StudentClear) {
      milestoneItems.push(...this.grantItems([1065]));
    }
    if (hasP1TeacherClear || hasP1StudentClear) {
      milestoneItems.push(...this.grantItems([1003]));
      this.ensureNodeUnlocked('event_twoxtwolove_2ch_01');
    }
    if (hasP2Clear) {
      milestoneItems.push(...this.grantItems([1004]));
      this.ensureNodeUnlocked('event_twoxtwolove_2ch_epilogue');
    }

    for (const node of this.manifest.nodes) {
      if (node.hiddenCondition > 0) {
        const reqNode = this.manifest.nodes.find((n) => n.flowId === node.hiddenCondition);
        if (reqNode && this.state.completedNodes.includes(reqNode.groupKey)) {
          this.ensureNodeUnlocked(node.groupKey);
        }
      }
    }
    return milestoneItems;
  }

  /**
   * 场景分支通关结算：记录已完成场景、发放节点自带道具、执行边解锁与消耗
   */
  public async completeScene(
    groupKey: string,
    pendingEdges: Array<{
      edgeId: number;
      toGroup: string;
      requires: number[];
      unlocks: number[];
    }>,
  ): Promise<{ unlockedNodes: string[]; gainedItems: number[] }> {
    const unlockedNodes: string[] = [];
    const gainedItems: number[] = [];

    if (!this.state.completedNodes.includes(groupKey)) {
      this.state.completedNodes.push(groupKey);
    }

    const node = this.manifest.nodes.find((n) => n.groupKey === groupKey);
    if (node) {
      if (node.items.length > 0) {
        gainedItems.push(...this.grantItems(node.items));
      }
      if (node.nextGroup) {
        if (!this.isNodeUnlockedByKey(node.nextGroup)) {
          unlockedNodes.push(node.nextGroup);
        }
        this.ensureNodeUnlocked(node.nextGroup);
      }
    }

    // 处理本场景通关所携带的 flowEdges
    for (const edge of pendingEdges) {
      if (edge.unlocks.length > 0) {
        gainedItems.push(...this.grantItems(edge.unlocks));
      }
      if (edge.toGroup) {
        const wasUnlocked = this.isNodeUnlockedByKey(edge.toGroup);
        this.ensureNodeUnlocked(edge.toGroup);
        if (!wasUnlocked && this.isNodeUnlockedByKey(edge.toGroup)) {
          unlockedNodes.push(edge.toGroup);
        }
      }
    }

    // 若本场景没有 pendingEdges，检查是否有无 choiceKey 的直连边或唯一出边
    if (pendingEdges.length === 0) {
      const directEdges: FlowEdge[] = this.manifest.edges.filter(
        (e) => e.fromGroup === groupKey && !e.choiceKey,
      );
      for (const e of directEdges) {
        if (e.unlocks.length > 0) gainedItems.push(...this.grantItems(e.unlocks));
        if (e.toGroup) {
          if (!this.isNodeUnlockedByKey(e.toGroup)) unlockedNodes.push(e.toGroup);
          this.ensureNodeUnlocked(e.toGroup);
        }
      }
    }

    gainedItems.push(...this.evaluateAutoUnlocks());
    await this.save();
    return { unlockedNodes, gainedItems };
  }

  private isNodeUnlockedByKey(groupKey: string): boolean {
    return this.state.unlockedNodes.includes(groupKey);
  }

  public getCompletionRatio(): number {
    const total = this.manifest.nodes.length || 1;
    return Math.round((this.state.completedNodes.length / total) * 100);
  }

  public async saveSlot(slot: Omit<SaveSlot, 'savedAt'>): Promise<void> {
    const full: SaveSlot = {
      ...slot,
      savedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    };
    const idx = this.state.slots.findIndex((s) => s.id === slot.id);
    if (idx >= 0) {
      this.state.slots[idx] = full;
    } else {
      this.state.slots.push(full);
    }
    this.state.slots.sort((a, b) => a.id - b.id);
    await this.save();
  }

  public async deleteSlot(slotId: number): Promise<void> {
    this.state.slots = this.state.slots.filter((s) => s.id !== slotId);
    await this.save();
  }

  /**
   * 仅本地测试/玩家自由全解锁模式（方便直接鉴赏全部117节点/54图鉴/65道具）
   */
  public async unlockAllForGallery(): Promise<void> {
    this.state.unlockedNodes = this.manifest.nodes.map((n) => n.groupKey);
    this.state.ownedItems = this.manifest.items.map((i) => i.id);
    this.state.unlockedAlbums = this.manifest.album.map((a) => a.id);
    await this.save();
  }
}
