import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CODE_LANG_STORAGE_KEY,
  normalizeCodeLang,
  readStoredCodeLang,
  writeStoredCodeLang
} from '../../../packages/shared/src/code-lang.js';

function memoryStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value))
  };
}

test('代码语言默认 java，并记住用户选择', () => {
  assert.equal(CODE_LANG_STORAGE_KEY, 'studymate.review.codeLang');
  assert.equal(normalizeCodeLang(null), 'java');
  assert.equal(normalizeCodeLang('ruby'), 'java');
  assert.equal(normalizeCodeLang('PYTHON'), 'python');
  const storage = memoryStorage();
  assert.equal(readStoredCodeLang(storage), 'java');
  assert.equal(writeStoredCodeLang(storage, 'python'), 'python');
  assert.equal(storage.data.get(CODE_LANG_STORAGE_KEY), 'python');
  assert.equal(readStoredCodeLang(storage), 'python');
  assert.equal(writeStoredCodeLang(storage, 'ruby'), 'java');
  assert.equal(readStoredCodeLang(storage), 'java');
});

test('localStorage 不可用时回退 java 且不抛错', () => {
  const broken = {
    getItem() {
      throw new Error('denied');
    },
    setItem() {
      throw new Error('denied');
    }
  };
  assert.equal(readStoredCodeLang(broken), 'java');
  assert.equal(writeStoredCodeLang(broken, 'c'), 'c');
});
