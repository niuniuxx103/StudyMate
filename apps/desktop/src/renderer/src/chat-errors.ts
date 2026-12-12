export type UiError = { text: string; detail: string | null };

/**
 * 把上游 / 主进程的原始错误统一映射成中文文案。
 * 原始报文（可能含英文 JSON、request_id）不丢弃，折叠进「详情」里查看，不截断句子。
 */
const ERROR_RULES: Array<[RegExp, string]> = [
  [/NO_KEY|未配置\s*DEEPSEEK|未配置密钥/i, '还没有配置 DeepSeek 密钥。请到「设置」页按说明配置后重启应用。'],
  [
    /invalid_api_key|Authentication Fails|incorrect api key|LLM_HTTP_40[13]|unauthorized/i,
    'DeepSeek 密钥无效或已失效。请到「设置」页更新密钥后重启应用。'
  ],
  [/LLM_HTTP_402|Insufficient Balance|余额不足/i, 'DeepSeek 账户余额不足，充值后即可继续对话。'],
  [/LLM_HTTP_429|RATE_LIMIT|rate limit|限流/i, '上游请求过于频繁，已被限流。请稍等一会儿再试。'],
  [/LLM_TIMEOUT|ETIMEDOUT|timeout|超时/i, '请求超时，网络或上游响应过慢。请稍后重试。'],
  [
    /fetch failed|ENOTFOUND|ECONNREFUSED|ECONNRESET|EAI_AGAIN|network|网络不可达/i,
    '网络不可达，连不上 DeepSeek 服务。请检查网络或代理后重试。'
  ],
  [/IMAGE_MISSING|图片.*不存在/i, '有图片已经不存在。已保留图片占位，请移除后重新添加再发送。'],
  [/NO_SUBTITLE|没有可用字幕/i, '这门课还没有可用字幕，暂时无法用课程内容回答。'],
  [/NO_COURSE|课程不存在/i, '当前课程不存在，请重新打开课程页面后再试。'],
  [/NO_THREAD|会话不存在/i, '这个会话已被删除，请新建一个对话。'],
  [/EMPTY|问题不能为空/i, '问题不能为空。']
];

export function humanizeError(raw: unknown, code?: string | null, fallback = '生成失败，请稍后重试'): UiError {
  const value = String(raw ?? '').trim();
  const probe = `${code || ''} ${value}`;
  for (const [re, text] of ERROR_RULES) {
    if (re.test(probe)) return { text, detail: value || null };
  }
  if (!value) return { text: fallback, detail: null };
  return { text: fallback, detail: value };
}
