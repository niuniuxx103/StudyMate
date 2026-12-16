/**
 * 时间码与「跳转到视频时间点」的共享规则。
 *
 * 渲染层（桌面端与 Web 版）必须走这里，避免三处各自拼 URL：
 * - B 站播放器只认整数秒的 t 参数，`?t=1567s` 这类写法会被忽略，统一输出 `?t=1567`；
 * - 超出视频时长的秒数按总时长钳制，未知时长时不钳制；
 * - 非法时间（NaN / Infinity / 非数字）不参与拼接，避免出现 `?t=NaN`；
 * - 超过 1 小时用 h:mm:ss，避免 16666:39 这种分钟溢出的显示。
 */

/** 跳转结果的四种形态：直接定位 / 打开课程页 / 复制时间码 / 无法操作 */
export const TIME_JUMP_ACTIONS = {
  SEEK: 'seek',
  OPEN_COURSE: 'open-course',
  COPY: 'copy-timecode',
  DISABLED: 'disabled'
};

/** 只接受 http(s)：bilibili-desktop:// 只在本机客户端有意义，浏览器打不开 */
export function isHttpUrl(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^https?:\/\//i.test(text);
}

/**
 * 归一化毫秒：非法值返回 null，负数收敛到 0。
 * 注意不要用 `Number(value) || 0`，它会把 NaN 悄悄变成 0，导致 `?t=NaN` 被藏起来。
 */
export function normalizeMs(value) {
  if (value === null || value === undefined || value === '') return null;
  const ms = Number(value);
  if (!Number.isFinite(ms)) return null;
  return ms < 0 ? 0 : ms;
}

/** 按视频时长钳制毫秒；时长未知（null / 0 / 非法）时只保证非负 */
export function clampMs(value, durationMs) {
  const ms = normalizeMs(value);
  if (ms === null) return null;
  const total = normalizeMs(durationMs);
  if (total === null || total <= 0) return ms;
  return Math.min(ms, total);
}

/**
 * 毫秒 → 时间码。非法值返回 `—`，超过 1 小时补小时位。
 */
export function formatTimecode(value) {
  const ms = normalizeMs(value);
  if (ms === null) return '—';
  const total = Math.floor(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = String(m).padStart(2, '0');
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * 毫秒 → t 参数用的整数秒，已按视频时长钳制。
 * 非法时间返回 0（调用方应先用 normalizeMs 判断是否该跳转）。
 */
export function seekSeconds(value, durationMs) {
  const ms = clampMs(value, durationMs);
  if (ms === null) return 0;
  return Math.max(0, Math.floor(ms / 1000));
}

/** 去掉 URL 上的 t 参数，用于「打开课程页但不定位」 */
export function stripSeekParam(pageUrl) {
  if (!isHttpUrl(pageUrl)) return null;
  try {
    const url = new URL(String(pageUrl));
    url.searchParams.delete('t');
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * 生成带整数秒 t 参数的视频地址；非法 URL 返回 null。
 * 例：buildSeekUrl('https://www.bilibili.com/video/BV1xx?p=2', 1567000, 3600000)
 *   → 'https://www.bilibili.com/video/BV1xx?p=2&t=1567'
 */
export function buildSeekUrl(pageUrl, startMs, durationMs) {
  if (!isHttpUrl(pageUrl)) return null;
  const ms = normalizeMs(startMs);
  if (ms === null) return null;
  try {
    const url = new URL(String(pageUrl));
    url.searchParams.set('t', String(seekSeconds(ms, durationMs)));
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * 来源芯片的降级矩阵：永远给出可执行动作与一句人话说明，不渲染死按钮。
 *
 * @param {{
 *   pageUrl?: string | null,
 *   courseUrl?: string | null,
 *   startMs?: number | null,
 *   durationMs?: number | null,
 *   timeReliable?: boolean | null
 * }} input
 * @returns {{
 *   action: string,
 *   url: string | null,
 *   seconds: number | null,
 *   timecode: string,
 *   title: string,
 *   hint: string,
 *   canAct: boolean
 * }}
 */
export function resolveTimeJump(input = {}) {
  const startMs = normalizeMs(input.startMs);
  const durationMs = normalizeMs(input.durationMs);
  const timecode = formatTimecode(clampMs(startMs, durationMs));
  const pageUrl = isHttpUrl(input.pageUrl) ? String(input.pageUrl) : null;
  const courseUrl = isHttpUrl(input.courseUrl) ? String(input.courseUrl) : null;
  const reliable = input.timeReliable !== false;
  const seconds = startMs === null ? null : seekSeconds(startMs, durationMs);

  // 桌面客户端课程：时间是 OCR 估算，不提供精确跳转，只复制时间码或打开课程页核对
  if (!reliable) {
    if (startMs === null) {
      return {
        action: TIME_JUMP_ACTIONS.DISABLED,
        url: null,
        seconds: null,
        timecode: '—',
        title: '桌面端时间为 OCR 估算，这条来源没有可用的时间点',
        hint: '桌面端时间为 OCR 估算，这条来源没有可用的时间点；精确跳转请用浏览器扩展或打开原片核对。',
        canAct: false
      };
    }
    return {
      action: TIME_JUMP_ACTIONS.COPY,
      url: null,
      seconds,
      timecode,
      title: `复制时间码 ${timecode}（桌面端为 OCR 估算，不支持精确跳转）`,
      hint: `已复制时间码 ${timecode}。桌面端时间为 OCR 估算，精确跳转请用浏览器扩展或打开原片核对。`,
      canAct: true
    };
  }

  // 时间非法：能打开课程页就打开，否则明确说明无法定位
  if (startMs === null) {
    if (courseUrl) {
      return {
        action: TIME_JUMP_ACTIONS.OPEN_COURSE,
        url: stripSeekParam(courseUrl),
        seconds: null,
        timecode: '—',
        title: '打开课程页（这条来源没有时间点）',
        hint: '这条来源没有可用的时间点，已打开课程页。',
        canAct: true
      };
    }
    return {
      action: TIME_JUMP_ACTIONS.DISABLED,
      url: null,
      seconds: null,
      timecode: '—',
      title: '这条来源没有可用的时间点，无法定位',
      hint: '这条来源没有可用的时间点，也没有可打开的课程页。',
      canAct: false
    };
  }

  if (pageUrl) {
    const url = buildSeekUrl(pageUrl, startMs, durationMs);
    if (url) {
      return {
        action: TIME_JUMP_ACTIONS.SEEK,
        url,
        seconds,
        timecode,
        title: `在视频中定位到 ${timecode}`,
        hint: '',
        canAct: true
      };
    }
  }

  if (courseUrl) {
    return {
      action: TIME_JUMP_ACTIONS.OPEN_COURSE,
      url: stripSeekParam(courseUrl),
      seconds,
      timecode,
      title: `打开课程页（当前没有打开视频页面，无法定位 ${timecode}）`,
      hint: `当前没有打开视频页面，已打开课程页；时间码 ${timecode}。`,
      canAct: true
    };
  }

  return {
    action: TIME_JUMP_ACTIONS.COPY,
    url: null,
    seconds,
    timecode,
    title: `复制时间码 ${timecode}（当前没有可打开的视频页面）`,
    hint: `当前没有可打开的视频页面，已复制时间码 ${timecode}。`,
    canAct: true
  };
}
