/**
 * DeepSeek 调用封装：密钥只从环境变量或 Windows 用户注册表读取，永不落盘/打印。
 * - 串行队列 + 最小请求间隔（限流）
 * - 429 / 5xx / 网络错误指数退避重试（2s/4s/8s）
 * - 统一返回 usage 并折算人民币成本（价目表带版本）
 */
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const PRICE_VERSION = '2026-11-01';
export const PRICE = {
  version: PRICE_VERSION,
  currency: 'CNY',
  unit: 'per_million_tokens',
  models: {
    'deepseek-chat': { input: 2.0, input_cached: 0.5, output: 8.0 },
    'deepseek-reasoner': { input: 4.0, input_cached: 1.0, output: 16.0 }
  }
};

const BASE_URL = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';

/** 用户级注册表读取（Windows）：用于进程尚未继承新环境变量时兜底 */
function keyFromRegistry() {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync('reg', ['query', 'HKCU\\Environment', '/v', 'DEEPSEEK_API_KEY'], {
      encoding: 'utf8',
      timeout: 2000,
      windowsHide: true
    });
    const hit = out.match(/DEEPSEEK_API_KEY\s+REG_\w+\s+(\S+)/);
    return hit ? hit[1] : null;
  } catch {
    return null;
  }
}

/**
 * 应用内设置页写入的密钥：<userData>/llm.json
 *
 * 只存在于本机用户目录，不随安装包分发；按 mtime 缓存，设置页保存后
 * 下一次请求立即生效，不需要重启 core。环境变量 CC_USERDATA 由桌面端
 * 在 spawn 时注入（见 apps/desktop/src/main/core-client.ts）。
 */
function llmConfigFile() {
  const dir = String(process.env.CC_USERDATA || '').trim();
  return dir ? path.join(dir, 'llm.json') : null;
}

let configCache = { path: null, mtime: -1, key: null };

function keyFromConfig() {
  const file = llmConfigFile();
  if (!file) return null;
  let mtime = -1;
  try {
    mtime = fs.statSync(file).mtimeMs;
  } catch {
    configCache = { path: file, mtime: -1, key: null };
    return null;
  }
  if (configCache.path === file && configCache.mtime === mtime) return configCache.key;
  let key = null;
  try {
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    const raw = String(data?.apiKey || '').trim();
    key = raw || null;
  } catch {
    key = null;
  }
  configCache = { path: file, mtime, key };
  return key;
}

export function resolveApiKey() {
  const fromConfig = keyFromConfig();
  if (fromConfig) return { key: fromConfig, origin: 'settings' };
  const env = String(process.env.DEEPSEEK_API_KEY || '').trim();
  if (env) return { key: env, origin: 'env' };
  const reg = keyFromRegistry();
  if (reg) return { key: reg.trim(), origin: 'registry' };
  return { key: null, origin: null };
}

export function computeCost(model, usage) {
  const price = PRICE.models[model] || PRICE.models['deepseek-chat'];
  const prompt = Number(usage?.prompt_tokens || 0);
  const cached = Math.min(prompt, Number(usage?.prompt_cache_hit_tokens ?? usage?.cached_tokens ?? 0));
  const completion = Number(usage?.completion_tokens || 0);
  const cost =
    ((prompt - cached) / 1e6) * price.input +
    (cached / 1e6) * price.input_cached +
    (completion / 1e6) * price.output;
  return { cost, cached, prompt, completion };
}

function estimateTokens(text) {
  return Math.max(1, Math.round(String(text || '').length / 1.5));
}

/** 错误信息脱敏：上游可能回显 Key 片段，落日志/落库前必须打码 */
function redact(text, key) {
  let out = String(text || '');
  if (key) out = out.split(key).join('***');
  return out.replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***').replace(/(Bearer\s+)[A-Za-z0-9._~+/-]+=*/gi, '$1***');
}

export function makeLlm({ log = () => {}, model = process.env.CC_LLM_MODEL || 'deepseek-chat', minGapMs = 1100 } = {}) {
  let chain = Promise.resolve();
  let lastStart = 0;

  function keyInfo() {
    const { key, origin } = resolveApiKey();
    return { ready: Boolean(key), origin, model };
  }

  async function request({ messages, jsonMode = false, maxTokens = 1200, temperature = 0.3, stream = false, onDelta, signal, timeoutMs = 120000 }) {
    const { key, origin } = resolveApiKey();
    if (!key) {
      const err = new Error('未配置 DEEPSEEK_API_KEY');
      err.code = 'NO_KEY';
      err.retryable = false;
      throw err;
    }
    const requestId = crypto.randomUUID();
    const startedAt = Date.now();
    let attempt = 0;
    let lastErr = null;

    while (attempt < 3) {
      attempt += 1;
      // 限流：保证相邻请求启动间隔不小于 minGapMs
      const waitMs = Math.max(0, lastStart + minGapMs - Date.now());
      if (waitMs) await new Promise((r) => setTimeout(r, waitMs));
      lastStart = Date.now();

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error('LLM_TIMEOUT')), timeoutMs);
      const composite = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;
      let emitted = false;
      try {
        const body = {
          model,
          messages,
          temperature,
          max_tokens: maxTokens,
          stream
        };
        if (stream) body.stream_options = { include_usage: true };
        if (jsonMode) body.response_format = { type: 'json_object' };

        const res = await fetch(`${BASE_URL}/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${key}`
          },
          body: JSON.stringify(body),
          signal: composite
        });

        if (!res.ok) {
          const text = await res.text().catch(() => '');
          // 保留完整上游报文供界面「详情」折叠查看，避免把英文 JSON 截成半句
          const err = new Error(`LLM_HTTP_${res.status}: ${redact(text.slice(0, 800), key)}`);
          err.status = res.status;
          err.retryable = res.status === 429 || res.status >= 500;
          throw err;
        }

        let content = '';
        let usage = null;
        if (!stream) {
          const json = await res.json();
          content = json?.choices?.[0]?.message?.content || '';
          usage = json?.usage || null;
        } else {
          const decoder = new TextDecoder();
          let buf = '';
          for await (const chunk of res.body) {
            buf += decoder.decode(chunk, { stream: true });
            let idx;
            while ((idx = buf.indexOf('\n')) >= 0) {
              const line = buf.slice(0, idx).trim();
              buf = buf.slice(idx + 1);
              if (!line.startsWith('data:')) continue;
              const data = line.slice(5).trim();
              if (!data || data === '[DONE]') continue;
              let obj;
              try {
                obj = JSON.parse(data);
              } catch {
                continue;
              }
              const delta = obj?.choices?.[0]?.delta?.content || '';
              if (delta) {
                emitted = true;
                content += delta;
                onDelta?.(delta, content);
              }
              if (obj?.usage) usage = obj.usage;
            }
          }
        }

        const priced = computeCost(model, usage);
        const estimated = !usage;
        const result = {
          requestId,
          model,
          content,
          usage: {
            promptTokens: priced.prompt || (estimated ? estimateTokens(JSON.stringify(messages)) : 0),
            cachedTokens: priced.cached,
            completionTokens: priced.completion || (estimated ? estimateTokens(content) : 0)
          },
          estimated,
          costCny: estimated
            ? computeCost(model, {
                prompt_tokens: estimateTokens(JSON.stringify(messages)),
                completion_tokens: estimateTokens(content)
              }).cost
            : priced.cost,
          priceVersion: PRICE_VERSION,
          ms: Date.now() - startedAt,
          attempts: attempt,
          keyOrigin: origin
        };
        log('llm', '调用成功', {
          requestId,
          model,
          stream,
          ms: result.ms,
          attempts: attempt,
          prompt: result.usage.promptTokens,
          completion: result.usage.completionTokens,
          cost: Number(result.costCny.toFixed(6))
        });
        return result;
      } catch (err) {
        lastErr = err;
        clearTimeout(timer);
        const aborted = composite.aborted;
        const retryable = err.retryable !== false && !aborted && (err.status === 429 || err.status >= 500 || /fetch failed|network|timeout|LLM_TIMEOUT/i.test(String(err.message)));
        log('llm', '调用失败', { attempt, message: redact(err.message, key).slice(0, 200), retryable, emitted });
        if (!retryable || emitted || attempt >= 3) break;
        await new Promise((r) => setTimeout(r, 2000 * 2 ** (attempt - 1)));
      } finally {
        clearTimeout(timer);
      }
    }
    const code = lastErr?.status === 429 ? 'RATE_LIMITED' : lastErr?.code || 'LLM_FAILED';
    const err = new Error(redact(lastErr?.message || 'LLM 调用失败', key));
    err.code = code;
    err.retryable = Boolean(lastErr?.retryable);
    err.attempts = attempt;
    throw err;
  }

  /** 串行化：所有调用排同一条队列，避免并发触发限流 */
  function enqueue(fn) {
    const run = chain.then(fn, fn);
    chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  return {
    model,
    priceVersion: PRICE_VERSION,
    keyInfo,
    chat: (opts) => enqueue(() => request({ ...opts, stream: false })),
    chatStream: (opts) => enqueue(() => request({ ...opts, stream: true })),
    jsonChat: (opts) => enqueue(() => request({ ...opts, jsonMode: true, stream: false }))
  };
}
