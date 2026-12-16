/** 时间码与视频时间跳转（与 src/time.js 一一对应）。 */

export type TimeJumpAction = 'seek' | 'open-course' | 'copy-timecode' | 'disabled';

export declare const TIME_JUMP_ACTIONS: {
  readonly SEEK: 'seek';
  readonly OPEN_COURSE: 'open-course';
  readonly COPY: 'copy-timecode';
  readonly DISABLED: 'disabled';
};

export interface TimeJumpInput {
  pageUrl?: string | null;
  courseUrl?: string | null;
  startMs?: number | null;
  durationMs?: number | null;
  /** false 表示这门课的播放位置不可靠（B 站桌面客户端） */
  timeReliable?: boolean | null;
}

export interface TimeJumpResult {
  action: TimeJumpAction;
  url: string | null;
  seconds: number | null;
  timecode: string;
  /** 芯片悬停提示 */
  title: string;
  /** 降级后给用户的一句说明；直接定位时为空串 */
  hint: string;
  canAct: boolean;
}

export declare function isHttpUrl(value: unknown): boolean;
export declare function normalizeMs(value: unknown): number | null;
export declare function clampMs(value: unknown, durationMs?: unknown): number | null;
export declare function formatTimecode(value: unknown): string;
export declare function seekSeconds(value: unknown, durationMs?: unknown): number;
export declare function stripSeekParam(pageUrl: unknown): string | null;
export declare function buildSeekUrl(pageUrl: unknown, startMs: unknown, durationMs?: unknown): string | null;
export declare function resolveTimeJump(input?: TimeJumpInput): TimeJumpResult;
