import type { FlowEdge, FlowNode, GameManifest, PlayerProgress, SaveSlot, UserPortraitState } from '../types';

const NICKNAME_PLACEHOLDER_RE = /\{AccountData\.NickName\}|\{nickname\}/gi;

/**
 * 统一替换剧情文本、说话人、选项及 BlaBla 中的玩家昵称占位符
 */
export function formatDisplayText(raw: string | null | undefined, nickname?: string): string {
  const nick = nickname?.trim() || '指挥官';
  return (raw || '').replace(NICKNAME_PLACEHOLDER_RE, nick);
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

const STORAGE_FALLBACK_KEY = 'nikke_2x2_love_progress_v1';

const DEFAULT_PROGRESS: PlayerProgress = {
  unlockedNodes: ['event_twoxtwolove_1ch_prologue'],
  completedNodes: [],
  traversedEdges: [],
  readLines: 0,
  ownedItems: [],
  consumedItems: [],
  unlockedAlbums: [],
  seenTutorials: false,
  slots: [],
  settings: {
    language: 'zh-CN',
    nickname: '指挥官',
    bgmVolume: 0.65,
    sfxVolume: 0.8,
    voiceVolume: 1.0,
    autoSpeedMs: 1800,
    textSpeedMs: 22,
    showSubtitlesJa: false,
  },
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isIntegerList(value: unknown): boolean {
  return Array.isArray(value) && value.every(isInteger);
}

export class ProgressStore {
  public state: PlayerProgress = structuredClone(DEFAULT_PROGRESS);
  // 运行时内存态，不写入存档 JSON；独立版默认关闭用户信息栏且无账号棱镜来源（不伪造为 true）。
  private portraitState: UserPortraitState = { showUserInfo: false, iconPrism: false };
  private manifest: GameManifest;
  private listeners: Set<() => void> = new Set();

  constructor(manifest: GameManifest) {
    this.manifest = manifest;
  }

  public getPortraitState(): Readonly<UserPortraitState> {
    return this.portraitState;
  }

  public setPortraitState(patch: Partial<UserPortraitState>): void {
    const nextShow = patch.showUserInfo ?? this.portraitState.showUserInfo;
    const nextPrism = patch.iconPrism ?? this.portraitState.iconPrism;
    if (nextShow === this.portraitState.showUserInfo && nextPrism === this.portraitState.iconPrism) return;
    this.portraitState = { showUserInfo: nextShow, iconPrism: nextPrism };
    this.notify();
  }

  public subscribe(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private notify(): void {
    for (const fn of this.listeners) fn();
  }

  public async load(): Promise<void> {
    if (window.nikkeHost) {
      // 宿主存档结构损坏时按原契约抛错，由调用方决定提示或回退，不静默吞掉也不覆写原档。
      const loaded = await window.nikkeHost.readSave();
      if (loaded != null) this.state = this.validateSave(loaded);
    } else {
      let raw: string | null = null;
      try {
        raw = localStorage.getItem(STORAGE_FALLBACK_KEY);
      } catch (error) {
        console.warn('读取本地存储失败，使用默认进度启动', error);
      }
      if (raw !== null) {
        try {
          this.state = this.validateSave(JSON.parse(raw));
        } catch (error) {
          // 备份成功后才允许后续自动保存，防止损坏的存档被直接覆盖。
          try {
            const prefix = STORAGE_FALLBACK_KEY + '_backup_';
            let index = 1;
            while (localStorage.getItem(prefix + index) !== null &&
                   localStorage.getItem(prefix + index) !== raw) index++;
            const backup = prefix + index;
            if (localStorage.getItem(backup) === null) localStorage.setItem(backup, raw);
            console.warn('存档校验失败，已保留原始内容', backup, error);
          } catch (backupError) {
            console.warn('存档校验失败且无法写入备份', backupError, error);
          }
          this.state = structuredClone(DEFAULT_PROGRESS);
        }
      }
    }

    // 确保入口节点（序章）始终处于已解锁状态
    this.ensureNodeUnlocked('event_twoxtwolove_1ch_prologue');
    this.evaluateAutoUnlocks();
  }

  public async save(): Promise<void> {
    // 先持久化成功再通知订阅者，防止写入失败时 UI 误认为已保存。
    if (window.nikkeHost) {
      if (!await window.nikkeHost.writeSave(this.state)) throw new Error('写入存档失败');
    } else {
      localStorage.setItem(STORAGE_FALLBACK_KEY, JSON.stringify(this.state));
    }
    this.notify();
  }

  public exportSave(): string {
    return JSON.stringify(this.state, null, 2);
  }

  private validateSave(input: unknown): PlayerProgress {
    if (!isRecord(input) || !Array.isArray(input.unlockedNodes)) throw new Error('无法识别此存档');
    if (input.version !== undefined && input.version !== 1) {
      throw new Error(`不支持的存档版本：${String(input.version)}`);
    }
    const defaults = structuredClone(DEFAULT_PROGRESS);
    // 显式传入 settings 时必须为普通对象，避免 null / 数组被默认配置静默吞掉。
    if (input.settings !== undefined && !isRecord(input.settings)) throw new Error('存档设置无效');
    const settings = input.settings ?? {};
    // 旧版存档缺失的新增字段安全回退默认数组，但显式传入非数组值时严格拒收。
    const checkOptionalArray = (val: unknown, name: string) => {
      if (val !== undefined && !Array.isArray(val)) throw new Error(`${name}无效`);
    };
    checkOptionalArray(input.completedNodes, '已完成节点');
    checkOptionalArray(input.traversedEdges, '分支记录');
    checkOptionalArray(input.ownedItems, '道具列表');
    checkOptionalArray(input.consumedItems, '已消耗道具');
    checkOptionalArray(input.unlockedAlbums, '图鉴列表');
    checkOptionalArray(input.slots, '存档槽');
    const rawLastSeen = input.lastSeenGroup;
    const normalizedLastSeen = (rawLastSeen === undefined || rawLastSeen === null || rawLastSeen === '')
      ? undefined
      : rawLastSeen;

    const progress = {
      ...defaults,
      ...input,
      lastSeenGroup: normalizedLastSeen as string | undefined,
      settings: { ...defaults.settings, ...settings },
    };

    const knownNodes = new Map(this.manifest.nodes.map((node) => [node.groupKey, node]));
    const knownItems = new Set(this.manifest.items.map((item) => item.id));
    const knownAlbums = new Set(this.manifest.album.map((entry) => entry.id));
    const knownEdges = new Set(this.manifest.edges.map((edge) => edge.id));
    const validNodes = (list: unknown) => Array.isArray(list) && list.every((id) => typeof id === 'string' && knownNodes.has(id));
    const validItemList = (list: unknown) => isIntegerList(list) && (list as number[]).every((id) => knownItems.has(id));
    const validAlbumList = (list: unknown) => isIntegerList(list) && (list as number[]).every((id) => knownAlbums.has(id));
    const validEdgeList = (list: unknown) => isIntegerList(list) && (list as number[]).every((id) => knownEdges.has(id));

    if (progress.traversedEdges !== undefined && !validEdgeList(progress.traversedEdges)) {
      throw new Error('分支记录无效');
    }
    if (progress.lastSeenGroup !== undefined && (typeof progress.lastSeenGroup !== 'string' || !knownNodes.has(progress.lastSeenGroup))) {
      throw new Error('上次阅读节点无效');
    }
    if (!validNodes(progress.unlockedNodes) || !validNodes(progress.completedNodes) ||
        !isInteger(progress.readLines) || !validItemList(progress.ownedItems) ||
        !validItemList(progress.consumedItems) || !validAlbumList(progress.unlockedAlbums) ||
        typeof progress.seenTutorials !== 'boolean') throw new Error('存档进度无效');

    const validSlot = (slot: unknown) => {
      if (!isRecord(slot) || typeof slot.groupKey !== 'string') return false;
      const node = knownNodes.get(slot.groupKey);
      if (!node || !isInteger(slot.id) || slot.id < 1 || slot.id > 6 || !isInteger(slot.lineIndex) || slot.lineIndex >= node.lineCount) {
        return false;
      }
      if (!['sceneTitle', 'linePreview', 'savedAt'].every((key) => typeof slot[key] === 'string')) return false;
      if (slot.pendingFlowEdges === undefined) return true;
      return Array.isArray(slot.pendingFlowEdges) && slot.pendingFlowEdges.every((edge) =>
        isRecord(edge) && isInteger(edge.edgeId) && knownEdges.has(edge.edgeId) &&
        typeof edge.toGroup === 'string' && (edge.toGroup === '' || knownNodes.has(edge.toGroup)) &&
        validItemList(edge.requires) && validItemList(edge.unlocks));
    };
    if (!Array.isArray(progress.slots) || !progress.slots.every(validSlot)) throw new Error('存档槽无效');

    // 清理旧存档或外部导入存档中的重复 ID，避免界面直接读取数组长度造成统计偏大。
    const dedupe = (list: unknown[]): number[] => [...new Set(list as number[])];
    progress.unlockedNodes = [...new Set(progress.unlockedNodes)];
    progress.completedNodes = [...new Set(progress.completedNodes)];
    progress.traversedEdges = dedupe(progress.traversedEdges ?? []);
    progress.ownedItems = dedupe(progress.ownedItems);
    progress.consumedItems = dedupe(progress.consumedItems);
    progress.unlockedAlbums = dedupe(progress.unlockedAlbums);
    progress.slots = progress.slots
      .map((slot) => ({ ...slot, pendingFlowEdges: slot.pendingFlowEdges ?? [] }))
      .filter((slot, index, list) => list.findIndex((other) => other.id === slot.id) === index);

    const prefs = progress.settings;
    const validVolume = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
    if ((prefs.language !== 'zh-CN' && prefs.language !== 'ja') || typeof prefs.nickname !== 'string' ||
        /[<>]/.test(prefs.nickname) || prefs.nickname.length > 16 ||
        !validVolume(prefs.bgmVolume) || !validVolume(prefs.sfxVolume) || !validVolume(prefs.voiceVolume) ||
        !isInteger(prefs.autoSpeedMs) || !isInteger(prefs.textSpeedMs) ||
        typeof prefs.showSubtitlesJa !== 'boolean') throw new Error('存档设置无效');

    return progress;
  }

  public async importSave(contents: string): Promise<void> {
    const progress = this.validateSave(JSON.parse(contents));
    const previous = this.state;
    this.state = progress;
    this.ensureNodeUnlocked('event_twoxtwolove_1ch_prologue');
    this.evaluateAutoUnlocks();
    try {
      if (window.nikkeHost) {
        if (!await window.nikkeHost.writeSave(this.state)) throw new Error('写入存档失败');
      } else {
        localStorage.setItem(STORAGE_FALLBACK_KEY, JSON.stringify(this.state));
      }
    } catch (error) {
      this.state = previous;
      throw error;
    }
    this.notify();
  }

  public async reset(): Promise<void> {
    const previous = structuredClone(this.state);
    const keepSettings = structuredClone(this.state.settings);
    this.state = {
      ...structuredClone(DEFAULT_PROGRESS),
      settings: keepSettings,
    };
    try {
      // 直接覆写默认进度，避免先 removeItem 再 save 失败时丢失原有 localStorage 存档。
      await this.save();
    } catch (error) {
      this.state = previous;
      throw error;
    }
  }

  // 隐藏条件引用前置剧情编号，存档中的开放列表不能跳过该条件。
  public isNodeVisible(node: FlowNode): boolean {
    if (!node.hiddenCondition) return true;
    const prerequisite = this.manifest.nodes.find(n => n.flowId === node.hiddenCondition);
    return !!prerequisite && this.isNodeCompleted(prerequisite.groupKey);
  }

  public ensureNodeUnlocked(groupKey: string): void {
    const target = this.manifest.nodes.find(n => n.groupKey === groupKey);
    if (target && this.isNodeVisible(target) && !this.state.unlockedNodes.includes(groupKey)) {
      this.state.unlockedNodes.push(groupKey);
    }
  }

  public isNodeUnlocked(node: FlowNode): boolean {
    return this.isNodeVisible(node) && this.state.unlockedNodes.includes(node.groupKey);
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
  ): Promise<{ unlockedNodes: string[]; gainedItems: number[]; nextGroup: string | null }> {
    const node = this.manifest.nodes.find((n) => n.groupKey === groupKey);
    if (!node) throw new Error('未知剧情节点，拒绝写入结算');
    const unlockedNodes: string[] = [];
    const gainedItems: number[] = [];

    this.state.lastSeenGroup = groupKey;
    if (!this.state.completedNodes.includes(groupKey)) {
      this.state.completedNodes.push(groupKey);
    }

    // 只接受当前剧情表和道具条件允许的分支，读档时也重新查表。
    const routed = this.manifest.edges.filter(e => e.fromGroup === groupKey && e.choiceKey);
    const taken = routed.filter(e => pendingEdges.some(p => p.edgeId === e.id) && this.hasAllItems(e.requires));
    const history = this.state.traversedEdges ??= [];
    for (const edge of taken) {
      if (!history.includes(edge.id)) history.push(edge.id);
    }
    if (node.items.length > 0) {
      gainedItems.push(...this.grantItems(node.items));
    }
    if (node.nextGroup && !routed.some(e => e.toGroup === node.nextGroup)) {
      if (!this.isNodeUnlockedByKey(node.nextGroup)) {
        unlockedNodes.push(node.nextGroup);
      }
      this.ensureNodeUnlocked(node.nextGroup);
    }

    // 处理本场景通关所携带的 flowEdges
    for (const edge of taken) {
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
    // 结算页只显示已通过本次条件检查且确已开放的目标。
    const direct = node?.nextGroup && !routed.some(e => e.toGroup === node.nextGroup) ? node.nextGroup : null;
    const nextGroup = [...taken.map(e => e.toGroup), direct].find(k => k && this.isNodeUnlockedByKey(k)) ?? null;
    return { unlockedNodes, gainedItems, nextGroup };
  }

  private isNodeUnlockedByKey(groupKey: string): boolean {
    const node = this.manifest.nodes.find(n => n.groupKey === groupKey);
    return !!node && this.isNodeUnlocked(node);
  }

  // RefreshStoryFlowBoard 用同组已读剧情数计算千分比，不计自由解锁。
  public getFlowPermille(groupId: number): number {
    const group = this.manifest.nodes.filter(n => n.groupId === groupId);
    const read = new Set(this.state.completedNodes);
    const count = group.filter(n => read.has(n.groupKey)).length;
    return group.length ? Math.trunc(count * 1000 / group.length) : 0;
  }

  public getCompletionRatio(): number {
    return this.getFlowPermille(this.manifest.nodes[0]?.groupId) / 10;
  }

  public async saveSlot(slot: Omit<SaveSlot, 'savedAt'>): Promise<void> {
    const previous = this.state.slots.slice();
    const full: SaveSlot = {
      ...structuredClone(slot),
      savedAt: new Date().toLocaleString('zh-CN', { hour12: false }),
    };
    const idx = this.state.slots.findIndex((s) => s.id === slot.id);
    if (idx >= 0) {
      this.state.slots[idx] = full;
    } else {
      this.state.slots.push(full);
    }
    this.state.slots.sort((a, b) => a.id - b.id);
    try {
      await this.save();
    } catch (error) {
      this.state.slots = previous;
      throw error;
    }
  }

  public async deleteSlot(slotId: number): Promise<void> {
    const previous = this.state.slots.slice();
    this.state.slots = this.state.slots.filter((s) => s.id !== slotId);
    try {
      await this.save();
    } catch (error) {
      this.state.slots = previous;
      throw error;
    }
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
