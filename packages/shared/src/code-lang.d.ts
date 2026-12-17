export declare const CODE_LANG_STORAGE_KEY: 'studymate.review.codeLang';
export declare const CODE_LANGS: readonly ['python', 'c', 'java'];
export type CodeLang = 'python' | 'c' | 'java';
export declare function normalizeCodeLang(value: unknown, fallback?: CodeLang): CodeLang;
export declare function readStoredCodeLang(
  storage: Pick<Storage, 'getItem'> | null | undefined,
  fallback?: CodeLang
): CodeLang;
export declare function writeStoredCodeLang(
  storage: Pick<Storage, 'setItem'> | null | undefined,
  lang: unknown
): CodeLang;
