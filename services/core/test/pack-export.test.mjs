import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { openDatabase } from '../src/db.mjs';
import { createStore } from '../src/store.mjs';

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
  // 模拟上一版（docx-kp-v5，无深度讲解）的旧包
  notes.base_rev = String(notes.base_rev).replace('docx-kp-v6', 'docx-kp-v5');
  const before = fs.readFileSync(notes.path);
  const status = pack.status(1, 'concise');
  assert.equal(status.items.notes.stale, true, '旧版 PACK_VERSION 产物应标记 stale');
  assert.equal(status.items.notes.legacy, false, '旧版 Word 产物不是 legacy Markdown');
  assert.deepEqual(fs.readFileSync(notes.path), before, 'status 只读，不得改写旧包');
});

/**
 * 回归：旧版 kp_note 把证据编号存成裸数字（41 / 42 / 43 / 44），
 * 渲染时既匹配不到 [tbs]:\d+，也进不了锚点解析，正文末尾会落下 "[41][42][43][44]"，
 * 复制/提取后就是用户看到的 "41424344"。解压 docx 扫描正文，确保除 [t:]/[b:] 之外
 * 的内部码形态（[s:]、[kp:]、[S1]、裸数字编号）都不会进正文。
 */
test('详细版：旧版裸证据编号与其它内部码不会落进 docx 正文', async () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const ts = Math.floor(Date.now() / 1000);
  db.prepare(
    `INSERT INTO course (id, fingerprint, platform, title, url, total_duration_ms, created_at, last_seen_at)
     VALUES (1, 'fp-docx-leak', 'bilibili', '前端入门', 'https://www.bilibili.com/video/BV1xx411c7mD', 60000, ?, ?)`
  ).run(ts, ts);
  db.prepare(
    `INSERT INTO knowledge_point
       (id, course_id, seq, title, summary, points_json, start_ms, end_ms, content_hash, created_at, updated_at)
     VALUES (7, 1, 1, '静态资源', '重写静态资源或添加拦截器', '["重写静态资源"]', 0, 5000, 'kp-hash', ?, ?)`
  ).run(ts, ts);
  const insertSegment = db.prepare(
    `INSERT INTO transcript_segment
       (id, course_id, start_ms, end_ms, text, source, block_key, content_hash, created_at)
     VALUES (?, 1, ?, ?, ?, 'official_sub', ?, ?, ?)`
  );
  const segments = [
    [41, 0, 1000, '可以重写静态资源。'],
    [42, 1000, 2000, '也可以添加拦截器。'],
    [43, 2000, 3000, '这两种方法都要注册。'],
    [44, 3000, 4000, '注册后才会生效。']
  ];
  for (const [id, startMs, endMs, text] of segments) {
    insertSegment.run(id, startMs, endMs, text, `block-${id}`, `hash-${id}`, ts);
  }

  const llm = {
    jsonChat: async () => ({
      content: JSON.stringify({
        items: [
          {
            kpId: 7,
            explanation:
              '这里讲 Web 自动配置的覆盖方式：既可以重写静态资源，也可以添加拦截器，两种方法都要在配置类里注册后才会生效。',
            example: { kind: 'none', text: '' },
            pitfalls: [],
            links: [],
            evidence: ['t:41', 't:42', 't:43', 't:44']
          }
        ]
      }),
      model: 'deepseek-chat',
      usage: { promptTokens: 1, cachedTokens: 0, completionTokens: 1 },
      costCny: 0,
      requestId: 'leak',
      estimated: 1
    })
  };
  const pack = createPack({ store, llm, log: () => {} });
  const first = await pack.build({ courseId: 1, kinds: ['notes'], force: true, template: 'detailed' });
  assert.equal(first.ok, true, first.error);

  // 还原成旧版落库形态：ref 只有数字，讲解正文也留着裸编号与其它来源码
  db.prepare('UPDATE kp_note SET evidence_json = ?, explanation = ? WHERE kp_id = 7').run(
    JSON.stringify(
      segments.map(([id, startMs, endMs, text]) => ({
        kind: 't',
        ref: String(id),
        startMs,
        endMs,
        quote: text
      }))
    ),
    '重写静态资源或添加拦截器等方法。[41][42][43][44] [s:3] [kp:7] [S2]'
  );

  const second = await pack.build({ courseId: 1, kinds: ['notes'], force: true, template: 'detailed' });
  assert.equal(second.ok, true, second.error);
  const zip = await JSZip.loadAsync(fs.readFileSync(second.files.notes.path));
  const document = await zip.file('word/document.xml').async('string');
  const text = document.replace(/<[^>]+>/g, '');
  for (const raw of ['[t:', '[b:', '[s:', '[kp:', '[S2]', '[41]', '[42]', '[43]', '[44]', '41424344']) {
    assert.equal(text.includes(raw), false, `正文不应包含内部码 ${raw}`);
  }
  assert.match(text, /00:00:00/, '有效证据应渲染成时间锚点');
  assert.match(text, /重写静态资源或添加拦截器等方法/, '正文不能因清洗而丢句');
  db.close();
});
