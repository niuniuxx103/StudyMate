/**
 * 演示样本的类型与加载入口。
 *
 * 仓库内置的 sample.demo.json 是一份完全虚构的合成数据（2 门示例课程、
 * 8 条知识点、16 条字幕、2 段对话、12 条用量、4 轮复习），不含任何真实
 * 学习记录。需要接真实数据时，用 apps/web/tools/export-sample.mjs 对本地
 * cc.db 做只读导出，生成的 sample.json 只放在本地（已被 .gitignore 忽略）。
 * JSON 单独成 chunk，首屏壳层不被它阻塞。
 */

export interface SampleKp {
  id: number;
  seq: number;
  title: string;
  summary: string;
  points: string[];
  tags: string[];
  startMs: number;
  endMs: number;
}

export interface SampleSegment {
  startMs: number;
  endMs: number;
  text: string;
}

export interface SampleCourse {
  id: number;
  fingerprint: string;
  platform: string;
  title: string;
  upName: string | null;
  zone: string | null;
  url: string;
  totalDurationMs: number;
  createdAt: number;
  lastSeenAt: number;
  source: string;
  seriesId: number | null;
  seriesOrder: number | null;
  seasonId: string | null;
  seasonTitle: string | null;
  pages: Array<{ page: number | null; cid: number | null; part: string; duration: number }>;
}

export interface SampleTask {
  id: number;
  roundId: number;
  courseId: number;
  kind: 'inference' | 'exercise' | 'feynman' | 'mindmap' | 'summary';
  label: string;
  dayKey: string;
  status: string;
  required: boolean;
}

export interface SampleRound {
  id: number;
  planId: number;
  courseId: number;
  roundNo: number;
  offsetDays: number;
  dueDate: string;
  status: string;
  taskTotal: number;
  taskDone: number;
  tasks: SampleTask[];
}

export interface SamplePlan {
  id: number;
  courseId: number;
  kind: 'memory' | 'skill';
  anchorDate: string;
  status: string;
}

export interface SampleClue {
  id: number;
  seq: number;
  roundIndex: number;
  text: string;
  isCorrect: boolean;
  chainIndex: number | null;
  kpId: number | null;
}

export interface SampleQuestion {
  id: number;
  seq: number;
  type: 'single' | 'multi' | 'fill' | 'short' | 'code';
  stem: string;
  options: string[];
  answer: { value?: number | number[]; keywords?: string[] };
  explanation: string;
  kpId: number | null;
}

export interface SampleThread {
  id: number;
  courseId: number | null;
  courseTitle: string | null;
  title: string;
  contextOff: boolean;
  source: 'workbench' | 'float';
  preview: string;
  firstUser: string | null;
  messageCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface SampleMessage {
  id: number;
  threadId: number;
  role: string;
  content: string;
  createdAt: number;
  anchorMs?: number | null;
  model?: string | null;
  tokensIn?: number | null;
  tokensOut?: number | null;
  latencyMs?: number | null;
  refs?: unknown;
}

export interface SampleData {
  generatedAt: string;
  source: { db: string; schemaVersion: number; today: string; reviewCourses: number[] };
  today: string;
  courses: SampleCourse[];
  series: Array<{
    id: number;
    title: string;
    kind: 'up' | 'topic';
    origin: string;
    sortOrder: number;
    createdAt: number;
    updatedAt: number;
  }>;
  sessions: Record<string, { sessions: number; firstStartedAt: number; lastEndedAt: number; durationMs: number }>;
  counts: Record<string, { kps: number; transcripts: number; slides: number }>;
  artifacts: Record<string, Record<string, unknown>>;
  dirs: Array<{ name: string; mtimeMs: number; artifacts: string[]; sizeBytes: number; files: number }>;
  kps: Record<string, SampleKp[]>;
  transcripts: Record<string, SampleSegment[]>;
  chats: { threads: SampleThread[]; messages: Record<string, SampleMessage[]> };
  usage: Array<{
    ts: number;
    courseId: number | null;
    kind: string;
    model: string;
    promptTokens: number;
    cachedTokens: number;
    completionTokens: number;
    costCny: number;
  }>;
  review: {
    plans: SamplePlan[];
    rounds: Array<Omit<SampleRound, 'tasks' | 'taskTotal' | 'taskDone'>>;
    tasks: SampleTask[];
    clues: Record<string, SampleClue[]>;
    questions: Record<string, SampleQuestion[]>;
    mindmaps: Record<string, { nodes: unknown[]; edges?: unknown[]; [key: string]: unknown }>;
    feynman: Record<string, SampleMessage[]>;
    checkins: Array<{ day: string; backfilled: boolean }>;
  };
}

import sampleJson from '../data/sample.demo.json';

export const sampleReady: Promise<SampleData> = Promise.resolve(sampleJson as unknown as SampleData);

export const clip = (value: unknown, max = 200) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export function stripBilibili(title: string) {
  return String(title || '').replace(/_哔哩哔哩_bilibili$/i, '').trim();
}
