/**
 * 代码补全语言选择的本地记忆：只做字符串归一化与 Storage 读写，不碰业务。
 * key 固定为 studymate.review.codeLang，默认 java。
 */
export const CODE_LANG_STORAGE_KEY = 'studymate.review.codeLang';
export const CODE_LANGS = ['python', 'c', 'java'];

export function normalizeCodeLang(value, fallback = 'java') {
  const text = String(value || '').trim().toLowerCase();
  return CODE_LANGS.includes(text) ? text : fallback;
}

export function readStoredCodeLang(storage, fallback = 'java') {
  try {
    return normalizeCodeLang(storage?.getItem(CODE_LANG_STORAGE_KEY), fallback);
  } catch {
    return fallback;
  }
}

export function writeStoredCodeLang(storage, lang) {
  const value = normalizeCodeLang(lang);
  try {
    storage?.setItem(CODE_LANG_STORAGE_KEY, value);
  } catch {
    /* 写入失败不影响本次选择 */
  }
  return value;
}
