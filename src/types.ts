export type TextLang = 'zh-CN' | 'ja';

export interface FlowNode {
  groupKey: string;
  flowId: number;
  groupId: number;
  difficulty: number; // 11051=Part1, 11061=Part2, 11062=Hidden
  titleZh: string;
  titleJa: string;
  thumbnailPath: string | null;
  hiddenCondition: number;
  items: number[];
  nextGroup: string | null;
  columnIndex: number;
  lane: string;
  lineCount: number;
}

export interface FlowEdge {
  id: number;
  fromGroup: string | null;
  toGroup: string;
  choiceKey: string | null;
  enter: number;
  requires: number[];
  unlocks: number[];
}

export interface FlowItem {
  id: number;
  displayOrder: number;
  iconKey: string;
  iconPath: string | null;
  subIcon: string | null;
  nameEn: string;
  nameKo: string;
  nameJa: string;
  nameZh: string;
}

export interface AlbumEntry {
  id: number;
  imageKey: string;
  highlight: number;
  galleryName: string;
  imagePath: string | null;
  wallpaperVoices: Array<{
    voiceKey: string;
    wavPath: string;
    zhCN: string;
    ja: string;
  }>;
}

export interface FlowReward {
  id: number;
  ratio: number;
  rewardId: number;
}

export interface TutorialEntry {
  position: number;
  titleZh: string;
  titleJa: string;
  titleEn: string;
  imagePath: string | null;
}

export interface SpineModelEntry {
  asset: string;
  version: string;
  skeletonPath: string;
  atlasPath: string;
  texturePaths: string[];
  animations: string[];
}

export interface DynamicCgEntry {
  id: string;
  name: string;
  stem: string;
  skeletonPath: string;
  atlasPath: string;
  texturePaths: string[];
  animations: string[];
}

export interface SupplementalSceneMeta {
  groupKey: string;
  category: 'messenger' | 'event';
  lineCount: number;
  title: string;
}

export interface GameManifest {
  version: string;
  generatedAt: string;
  nodes: FlowNode[];
  edges: FlowEdge[];
  items: FlowItem[];
  album: AlbumEntry[];
  rewards: FlowReward[];
  tutorials: TutorialEntry[];
  uiImages: Record<string, string>;
  bgm: Record<string, { title: string; path: string | null; seconds?: number }>;
  sfx: Record<string, string | null>;
  spine: Record<string, SpineModelEntry>;
  cg: Record<string, DynamicCgEntry>;
  cutscenes: Record<string, { movie: string; path: string | null; duration: number }>;
  supplemental: SupplementalSceneMeta[];
}

export interface SceneActor {
  actorKey: string;
  asset: string;
  position: string;
  animation: string;
  skin: string;
}

export interface MenuOption {
  optionNumber: number;
  lineKey: string;
  zhCN: string;
  ja: string;
  jumpTarget: string | null;
  flowEdgeId: number | null;
  toGroup: string | null;
  requires: number[];
  unlocks: number[];
}

export interface SceneLine {
  seq: number;
  lineKey: string;
  localeKey: string | null;
  zhCN: string;
  ja: string;
  speakerKey: string | null;
  speakerZh: string;
  speakerJa: string;
  speechWindow: string; // Narration | Speech | Monologue | Choice | Self
  backgroundKey: string | null;
  backgroundPath: string | null;
  sameStemCg: string | null;
  actors: SceneActor[];
  voicePath: string | null;
  bgmCommand: 'set' | 'stop' | 'inherit';
  bgmKey: string | null;
  ambientCommand: 'set' | 'stop' | 'inherit';
  ambientKey: string | null;
  sfxKey: string | null;
  camera: { from: string; to: string; time: number } | null;
  fade: string | null;
  filters: string[];
  jumpTarget: string | null;
  endBranch: boolean;
  menuOptions: MenuOption[] | null;
  flowEdges: Array<{
    edgeId: number;
    toGroup: string;
    requires: number[];
    unlocks: number[];
  }>;
  cutsceneAfter: {
    movie: string;
    path: string | null;
    duration: number;
  } | null;
}

export interface CompiledScene {
  groupKey: string;
  titleZh: string;
  titleJa: string;
  lines: SceneLine[];
}

export interface SupplementalLine {
  position: number;
  recordId: string;
  category: string;
  speechWindow: string;
  speaker: string;
  zhCN: string;
  ja: string;
  ko: string;
  backgroundPath: string | null;
  jumpTarget: string | null;
}

export interface CompiledSupplemental {
  groupKey: string;
  category: string;
  lines: SupplementalLine[];
}

export interface SaveSlot {
  id: number;
  groupKey: string;
  sceneTitle: string;
  lineIndex: number;
  linePreview: string;
  savedAt: string;
  pendingFlowEdges: Array<{
    edgeId: number;
    toGroup: string;
    requires: number[];
    unlocks: number[];
  }>;
}

export interface PlayerSettings {
  language: TextLang;
  nickname: string;
  bgmVolume: number;
  sfxVolume: number;
  voiceVolume: number;
  autoSpeedMs: number;
  textSpeedMs: number;
  showSubtitlesJa: boolean;
}

export interface PlayerProgress {
  lastSeenGroup?: string;
  unlockedNodes: string[];
  completedNodes: string[];
  traversedEdges?: number[];
  readLines: number;
  ownedItems: number[];
  consumedItems: number[];
  unlockedAlbums: number[];
  seenTutorials: boolean;
  slots: SaveSlot[];
  settings: PlayerSettings;
}

/** 顶栏头像与棱镜运行时显示状态（对应原版 TopBarInfoSetter._showUserInfo 与 NKUserAccount.IconPrismProperty）。 */
export interface UserPortraitState {
  showUserInfo: boolean;
  iconPrism: boolean;
}
