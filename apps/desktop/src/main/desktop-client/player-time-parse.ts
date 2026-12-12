/**
 * 播放器时间读数解析（纯函数，方便单测）。
 * 输入控制栏 OCR 文本，输出已播放/总时长；无法得到合法总时长时返回 null，不猜。
 */

export interface PlayerTime {
  elapsedMs: number;
  totalMs: number;
}

const FULLWIDTH = /[０-９：／｜]/g;
const FULLWIDTH_MAP: Record<string, string> = {
  '０': '0', '１': '1', '２': '2', '３': '3', '４': '4',
  '５': '5', '６': '6', '７': '7', '８': '8', '９': '9',
  '：': ':', '／': '/', '｜': '|'
};

/** OCR 常见混淆：只在“看起来像时间”的片段里做替换，避免把正文改坏 */
function fixDigits(token: string) {
  return token
    .replace(/[OoО]/g, '0')
    .replace(/[lI|]/g, '1')
    .replace(/[，,]/g, ':')
    .replace(/[．。]/g, ':');
}

export function parseClock(raw: string): number | null {
  const text = fixDigits(String(raw || '').trim());
  const parts = text.split(':').map((p) => Number(p));
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 2) {
    const [m, s] = parts;
    if (m > 599 || s > 59) return null;
    return (m * 60 + s) * 1000;
  }
  if (parts.length === 3) {
    const [h, m, s] = parts;
    if (h > 99 || m > 59 || s > 59) return null;
    return (h * 3600 + m * 60 + s) * 1000;
  }
  return null;
}

function checked(elapsedMs: number, totalMs: number): PlayerTime | null {
  if (!Number.isFinite(elapsedMs) || !Number.isFinite(totalMs)) return null;
  // 总时长至少 5s，且不能小于已播放；上限 24h 防误识别
  if (totalMs < 5_000 || totalMs > 86_400_000) return null;
  if (elapsedMs < 0 || elapsedMs > totalMs + 5_000) return null;
  return { elapsedMs: Math.min(elapsedMs, totalMs), totalMs };
}

/**
 * 优先匹配 “a / b”；OCR 丢掉斜杠时退化为“两个连续时间 token，第二个大于第一个”。
 */
export function parsePlayerTime(raw: string): PlayerTime | null {
  const text = String(raw || '')
    .replace(FULLWIDTH, (ch) => FULLWIDTH_MAP[ch] || ch)
    // 控制栏文本很短，直接做 OCR 混淆归一；中文说明文字不受影响
    .replace(/[OoО]/g, '0')
    .replace(/[lI|]/g, '1')
    .replace(/[，,．。]/g, ':')
    // OCR 可能把数字拆开（"1 0:30"），先合并数字内空格
    .replace(/(?<=[\d:])\s+(?=[\d:])/g, '')
    // OCR 常在冒号/斜杠两侧插空格（"00 ： 12 / 10 ： 30"），先压掉再匹配
    .replace(/\s*([:/|])\s*/g, '$1')
    .replace(/\s+/g, ' ');
  if (!text) return null;

  const pair = text.match(/(\d{1,2}:\d{2}(?::\d{2})?)\s*[\/|]\s*(\d{1,2}:\d{2}(?::\d{2})?)/);
  if (pair) {
    const elapsed = parseClock(pair[1]);
    const total = parseClock(pair[2]);
    if (elapsed != null && total != null) return checked(elapsed, total);
  }

  const clocks = [...text.matchAll(/\d{1,2}:\d{2}(?::\d{2})?/g)].map((m) => parseClock(m[0]));
  const valid = clocks.filter((n): n is number => n != null);
  for (let i = 0; i + 1 < valid.length; i += 1) {
    const hit = checked(valid[i], valid[i + 1]);
    if (hit) return hit;
  }
  return null;
}
