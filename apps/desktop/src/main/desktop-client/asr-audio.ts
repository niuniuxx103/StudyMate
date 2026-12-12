/**
 * ASR 纯函数：PCM 转换、RMS、WAV 封装、转写文本切句与时间分配、sherpa 输出解析。
 * 不依赖 Electron/node 运行时外的模块，便于用 esbuild 单独打包做单测。
 */

const SENTENCE_SPLIT = /[^。！？!?；;\n]+[。！？!?；;]?/g;
const CLAUSE_SPLIT = /[^，,、]+[，,、]?/g;

export function toInt16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const v = Math.max(-1, Math.min(1, input[i]));
    out[i] = v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
  }
  return out;
}

/** 归一化 RMS（0–1），静音判定用 */
export function rmsOf(pcm: Int16Array): number {
  if (!pcm.length) return 0;
  let sum = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = pcm[i] / 32768;
    sum += v * v;
  }
  return Math.sqrt(sum / pcm.length);
}

/** 归一化峰值（0–1） */
export function peakOf(pcm: Int16Array): number {
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) {
    const v = Math.abs(pcm[i]) / 32768;
    if (v > peak) peak = v;
  }
  return peak;
}

/** 16 kHz / 单声道 / 16 bit WAV */
export function buildWav(pcm: Int16Array, sampleRate = 16000): Buffer {
  const dataBytes = pcm.length * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write('RIFF', 0, 'ascii');
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write('WAVE', 8, 'ascii');
  buf.write('fmt ', 12, 'ascii');
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36, 'ascii');
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < pcm.length; i++) buf.writeInt16LE(pcm[i], 44 + i * 2);
  return buf;
}

function splitSentences(text: string): string[] {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  if (!raw) return [];
  const out: string[] = [];
  for (const hit of raw.match(SENTENCE_SPLIT) || []) {
    const sentence = hit.trim();
    if (!sentence) continue;
    if (sentence.length <= 60) {
      out.push(sentence);
      continue;
    }
    let clauses = (sentence.match(CLAUSE_SPLIT) || []).map((c) => c.trim()).filter(Boolean);
    if (!clauses.length) clauses = [sentence];
    for (const clause of clauses) {
      if (clause.length <= 40) {
        out.push(clause);
      } else {
        for (let i = 0; i < clause.length; i += 40) out.push(clause.slice(i, i + 40));
      }
    }
  }
  return out;
}

export interface PlanSegment {
  startMs: number;
  endMs: number;
  text: string;
  source: 'asr';
  confidence: null;
}

/**
 * 把一个分片的整段文本按句切成字幕段：
 * 时间按字数占比分配，单句至少 600 ms，末句收口到 endMs。
 */
export function planSegments(text: string, startMs: number, endMs: number): PlanSegment[] {
  const sentences = splitSentences(text);
  const start = Math.max(0, Math.round(Number(startMs) || 0));
  const end = Math.max(start + 1, Math.round(Number(endMs) || start + 1));
  const total = end - start;
  if (!sentences.length) return [];

  const weights = sentences.map((s) => Math.max(1, s.length));
  const weightSum = weights.reduce((a, b) => a + b, 0);
  const minMs = Math.min(600, Math.floor(total / sentences.length));
  let durations = weights.map((w) => Math.max(minMs, Math.round((total * w) / weightSum)));

  let sum = durations.reduce((a, b) => a + b, 0);
  // 补齐/压缩到最后一句，保证总时长严格等于分片时长
  durations[durations.length - 1] = Math.max(1, durations[durations.length - 1] + (total - sum));
  if (durations[durations.length - 1] < 1) {
    // 极端情况下均分，避免出现零或负时长
    const each = Math.max(1, Math.floor(total / sentences.length));
    durations = sentences.map(() => each);
    durations[durations.length - 1] = Math.max(1, total - each * (sentences.length - 1));
  }
  sum = durations.reduce((a, b) => a + b, 0);
  if (sum !== total) durations[durations.length - 1] = Math.max(1, durations[durations.length - 1] + (total - sum));

  const out: PlanSegment[] = [];
  let cursor = start;
  for (let i = 0; i < sentences.length; i++) {
    const next = i === sentences.length - 1 ? end : Math.min(end, cursor + durations[i]);
    out.push({ startMs: cursor, endMs: Math.max(cursor + 1, next), text: sentences[i], source: 'asr', confidence: null });
    cursor = next;
  }
  return out;
}

export interface SilenceGap {
  startMs: number;
  endMs: number;
}

/**
 * 句间静音检测：20ms 一帧，RMS 低于阈值且持续 ≥300ms 记为静音段。
 * 只用于把 ASR 的句子边界轻量吸附到静音中点，不做整段重对齐。
 */
export function findSilenceGaps(
  pcm: Int16Array,
  startMs: number,
  endMs: number,
  sampleRate = 16000
): SilenceGap[] {
  if (!pcm.length) return [];
  const frame = Math.max(1, Math.round(sampleRate * 0.02));
  const minGap = 300;
  const threshold = 0.008;
  const gaps: SilenceGap[] = [];
  let runStart: number | null = null;
  for (let off = 0; off < pcm.length; off += frame) {
    const end = Math.min(pcm.length, off + frame);
    let sum = 0;
    for (let i = off; i < end; i += 1) {
      const v = pcm[i] / 32768;
      sum += v * v;
    }
    const rms = Math.sqrt(sum / Math.max(1, end - off));
    const at = startMs + (off / sampleRate) * 1000;
    if (rms < threshold) {
      if (runStart == null) runStart = at;
    } else if (runStart != null) {
      if (at - runStart >= minGap) gaps.push({ startMs: Math.round(runStart), endMs: Math.round(at) });
      runStart = null;
    }
  }
  if (runStart != null && endMs - runStart >= minGap) {
    gaps.push({ startMs: Math.round(runStart), endMs: Math.round(endMs) });
  }
  return gaps;
}

/**
 * 把相邻句子的边界吸附到最近的静音中点（±maxShiftMs 内，单句至少 300ms）。
 * 文本与总时长保持不变；找不到合适静音时原样返回。
 */
export function snapSegmentsToSilence(
  segments: PlanSegment[],
  gaps: SilenceGap[],
  maxShiftMs = 1200
): { segments: PlanSegment[]; adjusted: number } {
  const out = segments.map((s) => ({ ...s }));
  if (out.length < 2 || !gaps.length) return { segments: out, adjusted: 0 };
  let adjusted = 0;
  for (let i = 0; i < out.length - 1; i += 1) {
    const boundary = out[i].endMs;
    const candidates = gaps
      .map((g) => {
        const mid = (g.startMs + g.endMs) / 2;
        return { mid, dist: Math.abs(mid - boundary) };
      })
      .filter((c) => c.dist <= maxShiftMs)
      .sort((a, b) => a.dist - b.dist);
    if (!candidates.length) continue;
    const target = Math.round(candidates[0].mid);
    const lo = out[i].startMs + 300;
    const hi = out[i + 1].endMs - 300;
    if (hi <= lo) continue;
    const snapped = Math.min(hi, Math.max(lo, target));
    if (Math.abs(snapped - boundary) < 120) continue;
    out[i].endMs = snapped;
    out[i + 1].startMs = snapped;
    adjusted += 1;
  }
  return { segments: out, adjusted };
}

const ANSI = /\u001b\[[0-9;]*m/g;
const NOISE =
  /^(--|sherpa-onnx|onnxruntime|warning|info|error|debug|log\b|num threads|decoding method|elapsed seconds|real time factor|creating recognizer|recognizer created|started|done!?|errors in config|offline\w*\()/i;

/**
 * 解析 sherpa-onnx-offline 的文本输出。
 * 当前版本（v2.0.3 SenseVoice）把结果作为一行 JSON 写到 stdout：
 *   {"lang":"<|zh|>",...,"text":"开饭时间早上九点至下午五点",...}
 * 老版本/其它模型可能是纯文本：
 *   /tmp/0.wav: 你好世界
 *   0.000 -- 3.200 : 你好世界
 * 优先读 JSON 的 text；回退时丢弃配置回显、日志行、ANSI 与时间戳前缀。
 */
export function parseSherpaOutput(stdout = '', stderr = ''): string {
  const lines = `${stdout}\n${stderr}`.replace(ANSI, '').split(/\r?\n/);
  const jsonTexts: string[] = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (!line.startsWith('{') || !line.includes('"text"')) continue;
    try {
      const obj = JSON.parse(line);
      if (typeof obj?.text === 'string' && obj.text.trim()) jsonTexts.push(obj.text.trim());
    } catch {
      /* 不是完整 JSON，走文本回退 */
    }
  }
  if (jsonTexts.length) return jsonTexts.join('');

  const parts: string[] = [];
  for (const raw of lines) {
    let line = raw.trim();
    if (!line || line.startsWith('{') || NOISE.test(line)) continue;
    line = line.replace(/^\S+\.(?:wav|WAV)\s*:?\s*/, '');
    line = line.replace(/^\d+(?:\.\d+)?\s*--\s*\d+(?:\.\d+)?\s*:?\s*/, '');
    line = line.replace(/^\[\d+(?:\.\d+)?\s*[-–]\s*\d+(?:\.\d+)?\]\s*/, '');
    line = line.trim();
    if (!line || NOISE.test(line)) continue;
    if (!/[\u4e00-\u9fa5a-zA-Z]/.test(line)) continue;
    parts.push(line);
  }
  return parts.join('').replace(/\s+/g, ' ').trim();
}
