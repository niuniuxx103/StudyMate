export interface Bitmap {
  width: number;
  height: number;
  /** RGBA */
  data: Uint8Array | Buffer;
}

export interface SlideEntry {
  pageNo: number;
  firstMs: number;
  lastMs: number;
  seenCount: number;
  phash: string;
  imagePath: string;
  width: number;
  height: number;
  quality: string;
  createdAt: number;
  pageKey?: string | null;
  pageType?: 'slide' | 'board';
  titleText?: string;
  inkScore?: number;
}

export interface BoardEntry {
  segmentNo: number;
  firstMs: number;
  lastMs: number;
  inkScore: number;
  imagePath: string;
  width: number;
  height: number;
  createdAt: number;
}

export interface PageSignals {
  ok: boolean;
  slide: boolean;
  kind?: 'editor' | 'full-white' | 'full-dark' | 'blackboard' | 'camera' | 'blank' | 'board';
  region?: { x: number; y: number; width: number; height: number };
  railScore: number;
  canvas: {
    x: number;
    y: number;
    width: number;
    height: number;
    hits?: number;
    leftRatio?: number;
    rightRatio?: number;
  } | null;
  letterbox: { top: number; bottom: number };
  contentHeight: number;
  thumbHash: string;
  layoutHash: string;
  headerHash: string;
  inkScore: number;
  coverage?: number;
  bbox?: { width: number; height: number };
  colors?: { white: number; green: number; dark: number; skin: number; colorful: number };
  selection?: number;
  gray?: Float32Array;
  edge?: Uint8Array;
  edgeCount?: number;
  titleText: string;
}

export interface PageTracker {
  push(input: {
    bitmap?: Bitmap;
    signals?: PageSignals;
    timeMs?: number;
    now?: number;
    titleText?: string;
  }): {
    mode: 'slide' | 'board' | 'unknown';
    action: string;
    pageKey?: string;
    titleText?: string;
    inkScore?: number;
    segmentNo?: number | null;
    signals?: PageSignals;
  };
  reset(): void;
  /** 切到新的采集会话命名空间（如 s<sessionId>），页面计数同时归零 */
  setNamespace(namespace: string): void;
  debug(): unknown;
}

export declare function analyzePage(bitmap: Bitmap, titleText?: string, options?: object): PageSignals;
export declare function createPageTracker(options?: object): PageTracker;
export declare function textSimilarity(a: string, b: string): number;
export declare const PAGE_SIGNAL_DEFAULTS: Record<string, number>;

export interface PipelineResult {
  action: 'new' | 'same' | 'update' | 'pending' | 'dropped' | 'board';
  pageNo?: number;
  pageKey?: string;
  pageType?: string;
  titleText?: string;
  inkScore?: number;
  boardAction?: 'new' | 'update' | 'same' | 'blank';
  segmentNo?: number;
  phash?: string;
  hamming?: number;
  confirms?: number;
  imagePath?: string;
  reason?: string;
  timeMs: number;
  metrics?: { laplacian: number; uniqueColors: number; dominantRatio: number };
  signals?: PageSignals;
}

export declare function encodePng(bitmap: Bitmap): Buffer;
export declare function decodePng(buf: Buffer): Bitmap;
export declare function resizeBitmap(bitmap: Bitmap, maxEdge: number): Bitmap;

export declare function dhash(bitmap: Bitmap): string;
export declare function hammingDistance(a: string, b: string): number;
export declare function laplacianVariance(bitmap: Bitmap, maxEdge?: number): number;
export declare function contentStats(bitmap: Bitmap): { uniqueColors: number; dominantRatio: number };
export declare function qualityGate(
  bitmap: Bitmap,
  options?: Partial<typeof QUALITY_DEFAULTS> & { integrity?: { skipBrightBand?: boolean; lightPageRatio?: number } }
): { ok: boolean; reason: 'ok' | 'blur' | 'blank' | 'crop-chrome'; metrics: { laplacian: number; uniqueColors: number; dominantRatio: number } };
export declare const QUALITY_DEFAULTS: {
  minLaplacian: number;
  minUniqueColors: number;
  maxDominantRatio: number;
};

export declare function visibleRatio(
  videoRect: { x: number; y: number; width: number; height: number } | null,
  viewport: { width: number; height: number } | null
): number;
export declare function aspectOk(
  videoRect: { width: number; height: number } | null,
  opts?: Partial<typeof GEOMETRY_DEFAULTS>
): boolean;
export declare function judgeGeometry(
  page: Record<string, unknown>,
  opts?: Partial<typeof GEOMETRY_DEFAULTS>
): { fullBleed: boolean; ratio: number; aspect: number; mode: string | null; reason: string };
export declare const GEOMETRY_DEFAULTS: {
  enterRatio: number;
  exitRatio: number;
  minAspect: number;
  maxAspect: number;
  strictRatio: number;
  enterHoldMs: number;
  exitHoldMs: number;
  minSegmentMs: number;
};
export declare const PLAYER_MODES: string[];

export declare class FullscreenTracker {
  constructor(opts?: Partial<typeof GEOMETRY_DEFAULTS>);
  active: boolean;
  push(
    page: Record<string, unknown>,
    now?: number
  ): { active: boolean; ratio: number; reason: string; since: number; durationMs: number; changed: string[] };
  reset(now?: number): { active: boolean; ratio: number; reason: string; since: number; durationMs: number };
  state(now?: number): { active: boolean; ratio: number; reason: string; since: number; durationMs: number };
}

export declare class SlideStore {
  rootDir: string;
  constructor(options: { rootDir: string });
  list(courseId: number | string): SlideEntry[];
  stats(courseId: number | string): {
    slides: number;
    boards: number;
    dropped: Record<string, number>;
    last: SlideEntry | null;
    updatedAt: number;
  };
  match(
    courseId: number | string,
    phash: string,
    threshold?: number
  ): { pageNo: number; hamming: number; slide: SlideEntry } | null;
  findByKey(courseId: number | string, pageKey: string): SlideEntry | null;
  add(input: {
    courseId: number | string;
    bitmap: Bitmap;
    phash: string;
    timeMs: number;
    quality?: string;
    pageKey?: string | null;
    pageType?: 'slide' | 'board';
    titleText?: string;
    inkScore?: number;
  }): SlideEntry & { absolutePath: string };
  replaceImage(input: {
    courseId: number | string;
    pageKey: string;
    bitmap: Bitmap;
    timeMs: number;
    inkScore?: number;
    phash?: string | null;
  }): (SlideEntry & { absolutePath: string }) | null;
  addBoard(input: {
    courseId: number | string;
    segmentNo: number;
    bitmap: Bitmap;
    timeMs: number;
    inkScore?: number;
  }): BoardEntry & { absolutePath: string };
  replaceBoard(input: {
    courseId: number | string;
    segmentNo: number;
    bitmap: Bitmap;
    timeMs: number;
    inkScore?: number;
  }): (BoardEntry & { absolutePath: string }) | null;
  touchBoard(courseId: number | string, segmentNo: number, timeMs: number): BoardEntry | null;
  listBoards(courseId: number | string): BoardEntry[];
  touch(courseId: number | string, pageNo: number, timeMs: number): SlideEntry | null;
  noteDrop(courseId: number | string, reason: string): void;
  debug(): { courses: number; slides: number };
}

export declare function createSlidePipeline(input: {
  store: SlideStore;
  options?: Partial<typeof PIPELINE_DEFAULTS>;
}): {
  push(input: {
    courseId: number | string;
    bitmap: Bitmap;
    timeMs: number;
    now?: number;
    qualityOptions?: Partial<typeof QUALITY_DEFAULTS> & { integrity?: { skipBrightBand?: boolean; lightPageRatio?: number } };
    signals?: PageSignals;
    titleText?: string;
    tracker?: PageTracker;
  }): PipelineResult;
  reset(courseId?: number | string): void;
  debug(): {
    courses: number;
    frames: number;
    bytes: number;
    detail: Record<string, { frames: number; bytes: number }>;
  };
};
export declare const PIPELINE_DEFAULTS: {
  sameThreshold: number;
  changeThreshold: number;
  confirmMin: number;
  confirmMaxFrames: number;
  pendingWindowMs: number;
};
