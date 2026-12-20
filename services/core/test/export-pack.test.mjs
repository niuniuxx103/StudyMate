import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import JSZip from 'jszip';
import sharp from 'sharp';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'study-export-'));
process.env.CC_LIBRARY_DIR = root;
const { createPack } = await import('../src/pack.mjs');
const { createExport } = await import('../src/export.mjs');
const { NOTE_FIELDS } = await import('../src/apkg.mjs');
const { openDatabase, migrate, SCHEMA_VERSION } = await import('../src/db.mjs');

function sha1(buffer) {
  return crypto.createHash('sha1').update(buffer).digest('hex');
}

async function pngFixture(file, background = '#f5f5f5') {
  await sharp({ create: { width: 640, height: 360, channels: 3, background } })
    .png()
    .toFile(file);
  return file;
}

let fixtureSeq = 0;

async function fixture({ platform = 'bilibili', courseUrl = 'https://www.bilibili.com/video/BV1xx411c7mD' } = {}) {
  fixtureSeq += 1;
  const courseId = fixtureSeq;
  const dir = fs.mkdtempSync(path.join(root, 'media-'));
  const boardImage = await pngFixture(path.join(dir, 'board.png'), '#f5f5f5');
  const slideImage = await pngFixture(path.join(dir, 'slide.png'), '#dbe7f5');
  const course = {
    id: courseId,
    fingerprint: `fp-${String(courseId).padStart(3, '0')}-3f801d58dd87`,
    platform,
    title: '动态规划入门_哔哩哔哩_bilibili',
    upName: '同砚课堂',
    url: courseUrl,
    totalDurationMs: 3_600_000,
    createdAt: Date.now(),
    rev: 1
  };
  const kps = [
    {
      id: 618,
      courseId,
      seq: 7,
      title: '状态转移方程',
      summary: '把前一步的最优解接到当前状态上，避免重复枚举。',
      points: ['dp[i] 表示以 i 结尾的最优解', '转移时比较取与不取两种情况'],
      startMs: 1_085_000,
      endMs: 1_100_000,
      state: 'active',
      relatedKpId: 631,
      tags: ['动态规划'],
      createdAt: Date.now(),
      updatedAt: Date.now()
    },
    {
      id: 631,
      courseId,
      seq: 8,
      title: '记忆化搜索',
      summary: '自顶向下带缓存的递归写法。',
      points: ['先查缓存再递归'],
      startMs: 1_100_000,
      endMs: 1_140_000,
      state: 'active',
      relatedKpId: null,
      tags: ['动态规划'],
      createdAt: Date.now(),
      updatedAt: Date.now()
    }
  ];
  const segments = [
    { id: 10830, startMs: 1_085_000, endMs: 1_088_000, text: 'dp[i] 表示以 i 结尾的最优解，然后我们比较取和不取两种情况。' },
    { id: 10827, startMs: 1_088_000, endMs: 1_092_000, text: '注意边界要单独初始化，否则会越界。' },
    { id: 10840, startMs: 1_101_000, endMs: 1_104_000, text: '记忆化搜索先查缓存，命中就直接返回。' }
  ];
  const boards = [
    {
      segmentNo: 3,
      firstMs: 1_080_000,
      lastMs: 1_095_000,
      imagePath: boardImage,
      width: 1920,
      height: 1080,
      inkScore: 0.3,
      ocrText: 'public static int dfs(int i) { if (i < 0) return 0; return dfs(i - 1) + 1; }'
    }
  ];
  const slides = [
    {
      pageNo: 2,
      firstMs: 1_100_000,
      lastMs: 1_140_000,
      imagePath: slideImage,
      width: 1920,
      height: 1080,
      titleText: '记忆化搜索'
    }
  ];
  const artifacts = new Map();
  const saved = [];
  const store = {
    db: { prepare: () => ({ get: () => ({ n: kps.length, t: 1_710_000_000 }) }) },
    getCourseById: () => course,
    listKnowledgePoints: () => kps,
    allTranscript: () => segments,
    listBoardFrames: () => boards,
    listSlidePages: () => slides,
    listSlides: () => slides,
    getArtifact: (_courseId, kind) => artifacts.get(kind) || null,
    saveArtifact: (row) => {
      saved.push(row);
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
    variant: 'a',
    jsonChat: async () => ({
      content: JSON.stringify({
        sections: kps.map((kp, index) => ({
          kpId: kp.id,
          problem: `${kp.title} 的问题 [t:${index === 0 ? 10830 : 10840}]`,
          idea: `${kp.summary} [t:${index === 0 ? 10830 : 10840}]`,
          steps: (kp.points || []).map((point) => `${point} [t:${index === 0 ? 10830 : 10840}]`),
          code: index === 0 ? 'int dp[N];\nfor (int i = 1; i <= n; i++) dp[i] = max(dp[i-1], dp[i-2]); [t:10830]' : null,
          pitfalls: index === 0 ? ['注意边界要单独初始化 [t:10827]'] : []
        }))
      }),
      model: 'deepseek-chat',
      usage: { promptTokens: 1, cachedTokens: 0, completionTokens: 1 },
      costCny: 0,
      requestId: 'test',
      estimated: 1
    })
  };
  const pack = createPack({ store, llm, log: () => {} });
  const exporter = createExport({ store, pack, log: () => {} });
  return { course, kps, store, llm, pack, exporter, artifacts, saved, boardImage, slideImage };
}

function fieldsOf(note) {
  const values = note.flds.split('\x1f');
  return Object.fromEntries(NOTE_FIELDS.map((name, index) => [name, values[index]]));
}

async function readApkg(file) {  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const collection = await zip.file('collection.anki2').async('nodebuffer');
  const mediaJson = JSON.parse(await zip.file('media').async('string'));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anki-read-'));
  const dbFile = path.join(dir, 'collection.anki2');
  fs.writeFileSync(dbFile, collection);
  const db = new DatabaseSync(dbFile);
  const notes = db.prepare('SELECT * FROM notes').all();
  const cards = db.prepare('SELECT * FROM cards').all();
  const col = db.prepare('SELECT * FROM col').get();
  const mediaRows = db.prepare('SELECT * FROM media').all();
  db.close();
  return { zip, collection, mediaJson, notes, cards, col, mediaRows };
}

test('apkg：collection.anki2 结构 / 字段映射 / 媒体 sha1 / 稳定 GUID', async () => {
  const data = await fixture();
  const result = await data.exporter.run({ courseId: data.course.id, formats: ['apkg'], force: true });
  assert.equal(result.ok, true, result.error);
  assert.equal(result.files.apkg.cards, 2);

  const apkg = await readApkg(result.files.apkg.path);
  assert.equal(apkg.col.ver, 11, '目标 Anki schema 11');
  const models = JSON.parse(apkg.col.models);
  const modelId = String(apkg.col.conf ? JSON.parse(apkg.col.conf).curModel : '');
  const model = models[Object.keys(models)[0]];
  assert.ok(model, '应有笔记类型');
  assert.deepEqual(model.flds.map((f) => f.name), NOTE_FIELDS);
  assert.equal(model.flds.length, 15);
  assert.match(model.tmpls[0].afmt, /\{\{AnchorUrl\}\}/);
  assert.match(model.tmpls[0].qfmt, /StudyMate/);

  assert.equal(apkg.notes.length, 2);
  assert.equal(apkg.cards.length, 2);
  const guids = apkg.notes.map((note) => note.guid);
  assert.equal(new Set(guids).size, 2, 'GUID 必须唯一');
  for (const note of apkg.notes) assert.match(note.guid, /^[0-9a-f]{16}$/);

  const kp618 = apkg.notes.find((note) => fieldsOf(note).KpId === '618');
  const byName = fieldsOf(kp618);
  assert.equal(byName.Title, '状态转移方程');
  assert.match(byName.Anchor, /^00:18:05$/);
  assert.match(byName.AnchorUrl, /\?t=1085$/, '可靠课程应有可点击跳转链接');
  assert.match(byName.BoardImage, /<img src="kp-0007-board-\d+-[0-9a-f]{8}\.png"/);
  assert.match(byName.Pitfalls, /边界/);
  assert.match(byName.Evidence, /字幕/);
  assert.equal(byName.FormatVersion, 'apkg-v2', '笔记深度合入后导出内容取 kp_note，格式版本升到 v2');

  assert.equal(apkg.mediaRows.length, 2, '两张不同的图各打包一次');
  const mediaName = apkg.mediaJson['0'];
  assert.match(mediaName, /^kp-0007-board-\d+-[0-9a-f]{8}\.png$/);
  const mediaBytes = await apkg.zip.file('0').async('nodebuffer');
  assert.equal(apkg.mediaRows[0].sha1, sha1(mediaBytes));
  assert.equal(apkg.mediaRows[0].size, mediaBytes.length);
  assert.equal(apkg.mediaRows[0].fname, mediaName);

  const tags = kp618.tags;
  for (const tag of ['studymate', 'course:', 'subject:', 'kp:', 'anchor:']) assert.ok(tags.includes(tag), `标签应含 ${tag}`);
  assert.ok(modelId !== '');
});

test('apkg：同内容重复导入不翻倍，内容变化换新 GUID', async () => {
  const data = await fixture();
  const first = await data.exporter.run({ courseId: data.course.id, formats: ['apkg'], force: true });
  const firstZip = await readApkg(first.files.apkg.path);
  const firstGuids = firstZip.notes.map((note) => note.guid).sort();

  const again = await data.exporter.run({ courseId: data.course.id, formats: ['apkg'], force: true });
  const againZip = await readApkg(again.files.apkg.path);
  assert.deepEqual(againZip.notes.map((note) => note.guid).sort(), firstGuids, 'GUID 必须稳定');
  assert.equal(againZip.notes.length, firstGuids.length);

  // 默认 detailed 走 kp_note 管线：这里按新的 items 结构返回改写后的讲解
  data.llm.jsonChat = async ({ messages }) => {
    const payload = JSON.parse(messages[1].content);
    const items = payload.knowledgePoints.map((kp) => ({
      kpId: kp.id,
      explanation: `${kp.title} 的改写讲解：说明为什么这样定义状态、转移为什么不会漏解，以及边界为什么要单独处理，保证每一步都基于已经算出的子问题。`,
      example: { kind: 'code', text: 'for (int i = 1; i <= n; i++) dp[i] = max(dp[i-1], dp[i-2]);' },
      pitfalls: [{ text: '边界没有初始化会越界', evidence: kp.evidence[0].id }],
      links: [],
      evidence: kp.evidence.slice(0, 2).map((row) => row.id)
    }));
    return {
      content: JSON.stringify({ items }),
      model: 'deepseek-chat',
      usage: { promptTokens: 1, cachedTokens: 0, completionTokens: 1 },
      costCny: 0,
      requestId: 'test2',
      estimated: 1
    };
  };
  const changed = await data.exporter.run({ courseId: data.course.id, formats: ['apkg'], force: true });
  const changedZip = await readApkg(changed.files.apkg.path);
  const changedGuids = changedZip.notes.map((note) => note.guid).sort();
  assert.notDeepEqual(changedGuids, firstGuids, '讲解变了应生成新 GUID');
  assert.equal(changed.files.apkg.added, 2);
});

test('媒体：同一张图被多个知识点引用只打包一次', async () => {
  const data = await fixture();
  data.store.listSlidePages = () => [
    { pageNo: 2, firstMs: 1_100_000, lastMs: 1_140_000, imagePath: data.boardImage, width: 1920, height: 1080 }
  ];
  const result = await data.exporter.run({ courseId: data.course.id, formats: ['apkg'], force: true });
  assert.equal(result.ok, true, result.error);
  const apkg = await readApkg(result.files.apkg.path);
  assert.equal(apkg.mediaRows.length, 1, '同一 sha1 只打一次');
  assert.equal(Object.keys(apkg.mediaJson).length, 1);
  const images = apkg.notes.map((note) => (fieldsOf(note).BoardImage.match(/src="([^"]+)"/) || [])[1]);
  assert.equal(new Set(images).size, 1, '两个知识点复用同一个媒体文件');
});

test('apkg：桌面端课程不生成假链接，时间标「约」', async () => {
  const data = await fixture({ platform: 'bilibili_desktop', courseUrl: 'bilibili-desktop://window/1' });
  const result = await data.exporter.run({ courseId: data.course.id, formats: ['apkg'], force: true });
  assert.equal(result.ok, true, result.error);
  const apkg = await readApkg(result.files.apkg.path);
  const byName = fieldsOf(apkg.notes.find((note) => fieldsOf(note).KpId === '618'));
  assert.equal(byName.AnchorUrl, '');
  assert.match(byName.Anchor, /约 00:18:05/);
  assert.doesNotMatch(byName.Anchor, /\?t=/);
});

test('Markdown：一课程一索引 + 一知识点一文件 + wiki 双链 + frontmatter 锚点', async () => {
  const data = await fixture();
  const result = await data.exporter.run({ courseId: data.course.id, formats: ['markdown'], force: true });
  assert.equal(result.ok, true, result.error);
  const dir = result.files.markdown.path;
  const index = fs.readFileSync(path.join(dir, 'index.md'), 'utf8');
  assert.match(index, /^---\nstudymate: 1/m);
  assert.match(index, /\[\[KP-0007-状态转移方程\|KP-0007 状态转移方程\]\]/);
  assert.match(index, /\[\[KP-0008-记忆化搜索/);
  assert.match(index, /00:18:05/);

  const files = fs.readdirSync(path.join(dir, 'kp'));
  assert.deepEqual(files.sort(), ['KP-0007-状态转移方程.md', 'KP-0008-记忆化搜索.md']);

  const note = fs.readFileSync(path.join(dir, 'kp', 'KP-0007-状态转移方程.md'), 'utf8');
  assert.match(note, /^---\nstudymate: 1/m);
  assert.match(note, /^kp_id: 618$/m);
  assert.match(note, /^anchor: "00:18:05"$/m);
  assert.match(note, /^anchor_ms: 1085000$/m);
  assert.match(note, /^anchor_reliable: true$/m);
  assert.match(note, /^anchor_url: "https:\/\/www\.bilibili\.com\/video\/BV1xx411c7mD\?t=1085"$/m);
  assert.match(note, /## 一句话/);
  assert.match(note, /## 讲解/);
  assert.match(note, /## 例子/);
  assert.match(note, /## 易错/);
  assert.match(note, /## 关联/);
  assert.match(note, /## 证据/);
  assert.match(note, /\[\[KP-0008-记忆化搜索\|KP-0008 记忆化搜索\]\]/);
  assert.match(note, /!\[板书[^\]]*\]\(\.\.\/assets\/kp-0007-board-\d+-[0-9a-f]{8}\.png\)/);
  assert.doesNotMatch(note, /\[t:\d+\]/, '不得泄漏内部证据编号');
  assert.doesNotMatch(note, new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), '不得写入本机绝对路径');

  const assets = fs.readdirSync(path.join(dir, 'assets'));
  assert.equal(assets.length, 2);
  for (const name of assets) assert.match(name, /^kp-\d{4}-(board|slide)-\d{2}-[0-9a-f]{8}\.png$/);

  const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'export-manifest.json'), 'utf8'));
  assert.equal(manifest.media.length, 2);
  assert.ok(manifest.media.every((item) => item.kpId && item.mediaFile && item.sha1));
  assert.ok(fs.existsSync(path.join(dir, '..', 'export-manifest.json')));
});

test('Markdown：桌面端时间全带「约」且无链接', async () => {
  const data = await fixture({ platform: 'bilibili_desktop', courseUrl: 'bilibili-desktop://window/1' });
  const result = await data.exporter.run({ courseId: data.course.id, formats: ['markdown'], force: true });
  assert.equal(result.ok, true, result.error);
  const note = fs.readFileSync(path.join(result.files.markdown.path, 'kp', 'KP-0007-状态转移方程.md'), 'utf8');
  assert.match(note, /约 00:18:05/);
  assert.doesNotMatch(note, /\?t=/);
  assert.match(note, /^anchor_reliable: false$/m);
  assert.doesNotMatch(note, /^anchor_url:/m);
});

test('导出产物登记与幂等：artifact kind 正确，重复导出直接复用', async () => {
  const data = await fixture();
  const first = await data.exporter.run({ courseId: data.course.id, formats: ['apkg', 'markdown'], force: true });
  assert.equal(first.ok, true, first.error);
  assert.equal(data.artifacts.get('anki_apkg').kind, 'anki_apkg');
  assert.equal(data.artifacts.get('markdown').kind, 'markdown');
  assert.equal(fs.existsSync(data.artifacts.get('anki_apkg').path), true);

  const status = data.pack.status(data.course.id, 'detailed');
  assert.equal(status.items.apkg.exists, true);
  assert.equal(status.items.apkg.stale, false);
  assert.equal(status.items.markdown.exists, true);
  assert.equal(status.items.markdown.stale, false);

  // 只读：status 不得改写产物
  const before = fs.readFileSync(data.artifacts.get('anki_apkg').path);
  data.pack.status(data.course.id, 'detailed');
  assert.deepEqual(fs.readFileSync(data.artifacts.get('anki_apkg').path), before, 'status 只读');

  const second = await data.exporter.run({ courseId: data.course.id, formats: ['apkg', 'markdown'] });
  assert.equal(second.ok, true, second.error);
  assert.equal(second.reused, true, '签名未变时应复用，不重新调用模型');
});

test('预览：给出知识点/配图数量与是否需要重新调用模型', async () => {
  const data = await fixture();
  const preview = data.exporter.preview({ courseId: data.course.id, formats: ['apkg', 'markdown'], template: 'concise' });
  assert.equal(preview.ok, true);
  assert.equal(preview.kpCount, 2);
  assert.equal(preview.imageCount, 2);
  assert.equal(preview.needsModel, true);
  assert.equal(preview.template, 'concise');
  assert.ok(preview.estimatedCostCny >= 0);
  assert.ok(preview.estimatedSeconds > 0);
});

test('迁移 17：artifact 表可容纳新 kind，旧 base_rev 文本值原样保留', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-artifact-mig-'));
  const file = path.join(dir, 'cc.db');
  const { db } = openDatabase({ file });
  // 还原成 v16 的 artifact 表（旧 CHECK，不支持 anki_apkg / markdown）
  db.exec(`
    DROP TABLE artifact;
    CREATE TABLE artifact (
      id          INTEGER PRIMARY KEY,
      course_id   INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
      kind        TEXT NOT NULL CHECK (kind IN ('notes','study_plan','review_plan','slides_pdf','slides_pptx','code','summary')),
      path        TEXT NOT NULL,
      base_rev    INTEGER NOT NULL,
      bytes       INTEGER,
      sha256      TEXT,
      generated_at INTEGER NOT NULL,
      state       TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('ready','stale','failed')),
      UNIQUE (course_id, kind, base_rev)
    );
    PRAGMA user_version = 16;
  `);
  const courseRow = db
    .prepare(
      'INSERT INTO course (fingerprint, platform, title, url, total_duration_ms, created_at, last_seen_at, rev) VALUES (?, ?, ?, ?, ?, ?, ?, 1)'
    )
    .run('fp-mig', 'bilibili', '测试课程', 'https://example.com/v', 1000, 1, 1);
  const courseId = Number(courseRow.lastInsertRowid);
  const legacyRev = '3:1710000000:docx-kp-v5';
  db.prepare(
    "INSERT INTO artifact (course_id, kind, path, base_rev, bytes, sha256, generated_at, state) VALUES (?, 'notes', '/tmp/a.docx', ?, 10, 'x', 1, 'ready')"
  ).run(courseId, legacyRev);

  const result = migrate(db);
  assert.equal(Number(db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION, '升级后取当前 SCHEMA_VERSION');
  assert.ok(result.applied.includes('artifact-export-kinds'));

  const legacy = db.prepare("SELECT * FROM artifact WHERE kind = 'notes'").get();
  assert.equal(legacy.base_rev, legacyRev, '旧 base_rev 的文本值必须原样保留');
  assert.equal(legacy.path, '/tmp/a.docx');

  db.prepare(
    "INSERT INTO artifact (course_id, kind, path, base_rev, bytes, sha256, generated_at, state) VALUES (?, 'anki_apkg', '/tmp/a.apkg', ?, 1, 'y', 1, 'ready')"
  ).run(courseId, '2:1:apkg-v1:detailed');
  db.prepare(
    "INSERT INTO artifact (course_id, kind, path, base_rev, bytes, sha256, generated_at, state) VALUES (?, 'markdown', '/tmp/md', ?, 1, 'z', 1, 'ready')"
  ).run(courseId, '2:1:md-v1:detailed');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM artifact').get().n, 3);
  db.close();
});

const ARTIFACT_V16_DDL = `
  DROP TABLE artifact;
  CREATE TABLE artifact (
    id          INTEGER PRIMARY KEY,
    course_id   INTEGER NOT NULL REFERENCES course(id) ON DELETE CASCADE,
    kind        TEXT NOT NULL CHECK (kind IN ('notes','study_plan','review_plan','slides_pdf','slides_pptx','code','summary')),
    path        TEXT NOT NULL,
    base_rev    INTEGER NOT NULL,
    bytes       INTEGER,
    sha256      TEXT,
    generated_at INTEGER NOT NULL,
    state       TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('ready','stale','failed')),
    UNIQUE (course_id, kind, base_rev)
  );
  INSERT INTO artifact (id, course_id, kind, path, base_rev, bytes, sha256, generated_at, state)
    SELECT id, course_id, kind, path, base_rev, bytes, sha256, generated_at, state FROM artifact_keep;
  DROP TABLE artifact_keep;
`;

/**
 * 合并兼容：导出（v17）与周报（v17 顺延 18）曾在单分支上把库升到同一个中间版本 17。
 * 停在那里的库只跑过其中一条，migrate 必须把另一条的对象补齐，且两种先后顺序都成立。
 */
test('合并兼容：停在中间版本 17 的库按任一顺序都能补齐导出与周报对象', () => {
  function hasTable(db, name) {
    return Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  }
  function artifactKinds(db) {
    return db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'artifact'").get().sql;
  }

  // 情形一：只跑过导出分支（artifact 已是新 CHECK，没有 weekly_*），user_version 停在 17
  const exportOnlyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-mid17-export-'));
  const exportOnly = openDatabase({ file: path.join(exportOnlyDir, 'cc.db') });
  exportOnly.db.exec('DROP TABLE weekly_archive; DROP TABLE weekly_report; PRAGMA user_version = 17;');
  const exportOnlyResult = migrate(exportOnly.db);
  assert.equal(exportOnlyResult.from, 17);
  assert.equal(Number(exportOnly.db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION);
  assert.ok(hasTable(exportOnly.db, 'weekly_report'), '导出分支升到 17 的库要补齐周报表');
  assert.ok(hasTable(exportOnly.db, 'weekly_archive'));
  assert.ok(artifactKinds(exportOnly.db).includes('anki_apkg'), 'artifact 已重建过就不应再被重建');
  exportOnly.db.close();

  // 情形二：只跑过周报分支（有 weekly_*，artifact 还是旧 CHECK），user_version 也是 17
  const weeklyOnlyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-mid17-weekly-'));
  const weeklyOnly = openDatabase({ file: path.join(weeklyOnlyDir, 'cc.db') });
  weeklyOnly.db.exec('CREATE TABLE artifact_keep AS SELECT * FROM artifact;');
  weeklyOnly.db.exec(`${ARTIFACT_V16_DDL} PRAGMA user_version = 17;`);
  assert.ok(!artifactKinds(weeklyOnly.db).includes('anki_apkg'), '先确认还原成旧 CHECK');
  const weeklyOnlyResult = migrate(weeklyOnly.db);
  assert.equal(weeklyOnlyResult.from, 17);
  assert.equal(Number(weeklyOnly.db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION);
  assert.ok(artifactKinds(weeklyOnly.db).includes('anki_apkg'), '周报分支升到 17 的库要补齐导出的新 kind');
  assert.ok(hasTable(weeklyOnly.db, 'weekly_report'), '已有的周报表不能被重建掉');
  const course = weeklyOnly.db
    .prepare(
      'INSERT INTO course (fingerprint, platform, title, url, total_duration_ms, created_at, last_seen_at, rev) VALUES (?, ?, ?, ?, ?, ?, ?, 1)'
    )
    .run('fp-mid17', 'bilibili', '中期版本课程', 'https://example.com/m', 1000, 1, 1);
  weeklyOnly.db
    .prepare(
      "INSERT INTO artifact (course_id, kind, path, base_rev, bytes, sha256, generated_at, state) VALUES (?, 'anki_apkg', '/tmp/m.apkg', ?, 1, 'm', 1, 'ready')"
    )
    .run(Number(course.lastInsertRowid), '2:1:apkg-v1:concise');
  assert.equal(weeklyOnly.db.prepare("SELECT COUNT(*) AS n FROM artifact WHERE kind = 'anki_apkg'").get().n, 1);
  weeklyOnly.db.close();
});
