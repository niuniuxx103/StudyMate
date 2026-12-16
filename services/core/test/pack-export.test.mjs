import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'study-pack-export-'));
process.env.CC_LIBRARY_DIR = root;
const { createPack } = await import('../src/pack.mjs');

function fixture(platform = 'bilibili', url = 'https://www.bilibili.com/video/BV1xx411c7mD') {
  const course = {
    id: 1,
    fingerprint: '3f801d58dd873a67',
    platform,
    title: '前端入门_哔哩哔哩_bilibili',
    upName: '同砚课堂',
    url,
    totalDurationMs: 3_600_000,
    createdAt: Date.now(),
    rev: 1
  };
  const kp = {
    id: 618,
    courseId: 1,
    seq: 7,
    title: '状态转移方程',
    summary: '把前一步的最优解接到当前状态上，避免重复枚举。',
    points: ['dp[i] 表示以 i 结尾的最优解', '转移时比较取与不取两种情况', '边界要单独初始化'],
    startMs: 1_085_000,
    endMs: 1_100_000,
    state: 'active',
    origin: 'auto',
    codeText: null,
    tags: ['动态规划'],
    createdAt: Date.now(),
    updatedAt: Date.now()
  };
  const segments = [
    { id: 10830, startMs: 1_085_000, endMs: 1_088_000, text: 'dp[i] 表示以 i 结尾的最优解，然后我们比较取和不取两种情况。' },
    { id: 10827, startMs: 1_088_000, endMs: 1_092_000, text: '注意边界要单独初始化，否则会越界。' }
  ];
  const artifacts = new Map();
  const store = {
    db: { prepare: () => ({ get: () => ({ n: 1, t: 1_710_000_000 }) }) },
    getCourseById: () => course,
    listKnowledgePoints: () => [kp],
    allTranscript: () => segments,
    listBoardFrames: () => [],
    listSlidePages: () => [],
    listSlides: () => [],
    getArtifact: (_courseId, kind) => artifacts.get(kind) || null,
    saveArtifact: (row) => {
      artifacts.set(row.kind, {
        kind: row.kind,
        path: row.path,
        base_rev: row.baseRev,
        bytes: row.bytes,
        sha256: row.sha256,
        generated_at: Date.now()
      });
    }
  };
  const llm = {
    jsonChat: async () => ({
      content: JSON.stringify({
        sections: [
          {
            kpId: 618,
            problem: '状态转移方程 [t:10830]',
            idea: '把前一步的最优解接到当前状态上 [t:10830]',
            steps: ['dp[i] 表示以 i 结尾的最优解 [t:10830]', '转移时比较取与不取两种情况 [t:10830]', '边界要单独初始化 [t:10827]']
          }
        ]
      }),
      model: 'deepseek-chat',
      usage: { promptTokens: 1, cachedTokens: 0, completionTokens: 1 },
      costCny: 0,
      requestId: 'test',
      estimated: 1
    })
  };
  return { course, kp, store, llm };
}

async function buildDoc(template, fixtureData = fixture()) {
  const pack = createPack({ store: fixtureData.store, llm: fixtureData.llm, log: () => {} });
  const result = await pack.build({ courseId: 1, kinds: ['notes'], force: true, template });
  assert.equal(result.ok, true, result.error);
  const file = result.files.notes.path;
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const read = async (name) => (zip.file(name) ? zip.file(name).async('string') : '');
  const document = await read('word/document.xml');
  const footnotes = await read('word/footnotes.xml');
  const core = await read('docProps/core.xml');
  return { result, pack, zip, document, footnotes, core, text: document.replace(/<[^>]+>/g, '') };
}

test('详细版：封面/页眉页脚/脚注/证据表可用，且不泄漏内部 ID', async () => {
  const { zip, document, footnotes, core, text } = await buildDoc('detailed');
  for (const raw of ['[t:', '[b:', '知识点 #618', '模板 知识点', '要素覆盖']) {
    assert.equal(document.includes(raw), false, `document 不应包含 ${raw}`);
  }
  assert.match(text, /课程笔记：前端入门/);
  assert.match(text, /00:18:05/);
  assert.match(text, /证据与时间索引/);
  assert.ok(zip.file('word/header1.xml'), '应有页眉');
  const footer = await zip.file('word/footer1.xml').async('string');
  assert.match(footer, /PAGE/);
  assert.match(footnotes, /00:18:05/);
  assert.match(document, /footnoteReference/);
  assert.match(core, /课程笔记：前端入门/);
  assert.match(core, /墨墨/);
});

test('简洁版：正文内联时间并保留外链，不生成脚注和证据表', async () => {
  const { document, text } = await buildDoc('concise');
  assert.match(text, /00:18:05/);
  assert.doesNotMatch(document, /footnoteReference/);
  assert.doesNotMatch(text, /证据与时间索引/);
  assert.match(text, /知识点时间索引/);
  assert.match(document, /<w:hyperlink/);
});

test('桌面端：时间标「约」且不生成假链接', async () => {
  const { document, text } = await buildDoc('concise', fixture('bilibili_desktop', 'https://www.bilibili.com/video/BV1xx411c7mD'));
  assert.match(text, /约 00:18:05/);
  assert.doesNotMatch(document, /<w:hyperlink/);
  assert.doesNotMatch(text, /\?t=/);
});

test('模板切换会改动 artifact rev，让旧版式变 stale', async () => {
  const data = fixture();
  const pack = createPack({ store: data.store, llm: data.llm, log: () => {} });
  const built = await pack.build({ courseId: 1, kinds: ['notes'], force: true, template: 'detailed' });
  assert.equal(built.ok, true, built.error);
  const detailed = pack.status(1, 'detailed');
  const concise = pack.status(1, 'concise');
  assert.equal(detailed.items.notes.stale, false);
  assert.equal(concise.items.notes.stale, true);
  assert.notEqual(detailed.rev, concise.rev);
});

test('旧版 PACK_VERSION 产物只标 stale，status 不会自动覆盖文件', async () => {
  const data = fixture();
  const pack = createPack({ store: data.store, llm: data.llm, log: () => {} });
  const built = await pack.build({ courseId: 1, kinds: ['notes'], force: true, template: 'concise' });
  assert.equal(built.ok, true, built.error);
  const notes = data.store.getArtifact(1, 'notes');
  // 模拟 0.6.43 的旧包：base_rev 里仍是 docx-kp-v4
  notes.base_rev = String(notes.base_rev).replace('docx-kp-v5', 'docx-kp-v4');
  const before = fs.readFileSync(notes.path);
  const status = pack.status(1, 'concise');
  assert.equal(status.items.notes.stale, true, '旧版 PACK_VERSION 产物应标记 stale');
  assert.equal(status.items.notes.legacy, false, '旧版 Word 产物不是 legacy Markdown');
  assert.deepEqual(fs.readFileSync(notes.path), before, 'status 只读，不得改写旧包');
});
