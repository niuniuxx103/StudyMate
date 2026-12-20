/**
 * 笔记深度（P1）回归：
 * - 迁移 18 只加 kp_note / kp_relation，旧库不改写、可重复执行、knowledge_point 列不变；
 * - kp_note 唯一键覆盖写、kp_relation 按起点整体替换、删知识点级联清理；
 * - 讲解按 4 个一批、source_hash 命中时二次导出 0 次调用；
 * - 证据校验：编造的编号、越界的关联、没有证据的易错一律作废并走兜底；
 * - 详细版 docx 有「讲解 / 例子 / 易错 / 关联 / 证据」，且不泄漏内部编号。
 *
 * 运行：node --test services/core/test/kp-note-depth.test.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { migrate, openDatabase, rollbackV19, rollbackV20, SCHEMA_VERSION } from '../src/db.mjs';
import { createStore } from '../src/store.mjs';
import { createNotes, validateNote, fallbackNote, NOTE_BATCH } from '../src/note.mjs';

const libraryRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'study-kp-note-'));
process.env.CC_LIBRARY_DIR = libraryRoot;
const { createPack } = await import('../src/pack.mjs');
const { createExport } = await import('../src/export.mjs');
const JSZip = (await import('jszip')).default;
const { DatabaseSync } = await import('node:sqlite');

function tmpDir(prefix = 'cc-kp-note-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

const LONG_EXPLANATION =
  '这里先说明为什么要把状态定义在“以 i 结尾”上：只有固定结尾，转移才不会漏解，也才能把前面的最优结果直接接过来。' +
  '推导时从边界开始逐项比较取与不取两种选择，保证每一步都基于已经算出的子问题，因此整段推导可以回溯到给定的证据。';

function seedCourse(store, { kpCount = 5 } = {}) {
  const course = store.upsertCourse({
    fingerprint: `fp-kp-note-${Math.random().toString(36).slice(2)}`,
    platform: 'bilibili',
    title: '动态规划入门',
    url: 'https://www.bilibili.com/video/BV1kpnote',
    totalDurationMs: 3_600_000
  });
  const kps = [];
  for (let i = 0; i < kpCount; i += 1) {
    const startMs = 60_000 + i * 30_000;
    store.addTranscriptSegments(course.id, null, [
      {
        startMs,
        endMs: startMs + 8_000,
        text: `第 ${i + 1} 段：dp[i] 表示以 i 结尾的最优解，转移时比较取与不取两种情况。`,
        source: 'official_sub'
      },
      {
        startMs: startMs + 8_000,
        endMs: startMs + 16_000,
        text: `注意边界要单独初始化，否则会越界。`,
        source: 'official_sub'
      }
    ]);
    kps.push(
      store.addKnowledgePoint({
        courseId: course.id,
        seq: i + 1,
        title: `状态转移 ${i + 1}`,
        summary: '把前一步的最优解接到当前状态上，避免重复枚举。',
        points: ['dp[i] 表示以 i 结尾的最优解', '转移时比较取与不取', '边界单独初始化'],
        spans: [[startMs, startMs + 16_000]],
        tags: ['动态规划'],
        contentHash: `kp-note-${i + 1}`
      })
    );
  }
  return { course, kps };
}

/** 与 pack.evidenceOf 同形的证据包 */
function evidenceFor(store, courseId, kp) {
  const segments = store
    .allTranscript(courseId)
    .filter((s) => s.endMs >= kp.startMs - 1500 && s.startMs <= kp.endMs + 1500)
    .map((s) => ({
      id: `t:${s.id}`,
      kind: 't',
      startMs: s.startMs,
      endMs: s.endMs,
      time: '00:01:00',
      text: s.text
    }));
  return {
    items: segments,
    segments,
    boards: [],
    valid: new Set(segments.map((item) => item.id))
  };
}

function fakeLlm({ invalidEvidence = false, explain = LONG_EXPLANATION } = {}) {
  const calls = [];
  const llm = {
    model: 'deepseek-chat',
    keyInfo: () => ({ ready: true }),
    jsonChat: async ({ messages }) => {
      const payload = JSON.parse(messages[1].content);
      calls.push({ count: payload.knowledgePoints.length, system: messages[0].content, payload });
      const items = payload.knowledgePoints.map((kp) => ({
        kpId: kp.id,
        explanation: explain,
        example: { kind: 'code', text: 'dp[i] = Math.max(dp[i - 1], nums[i]);' },
        pitfalls: [{ text: '边界没有初始化会越界', evidence: kp.evidence[0].id }],
        links: (kp.neighbors || []).slice(0, 1).map((row) => ({
          toKpId: row.id,
          kind: 'prerequisite',
          reason: '先定义状态才能写转移方程'
        })),
        evidence: invalidEvidence ? ['t:999999'] : kp.evidence.slice(0, 2).map((row) => row.id)
      }));
      return {
        content: JSON.stringify({ items }),
        model: 'deepseek-chat',
        usage: { promptTokens: 1200, cachedTokens: 0, completionTokens: 300 },
        costCny: 0.01,
        priceVersion: 'test',
        estimated: false,
        requestId: `req-${calls.length}`
      };
    }
  };
  return { llm, calls };
}

test('迁移 20：只加 kp_note / kp_relation，旧库不改写，重复执行幂等', () => {
  const dir = tmpDir('cc-migrate-note-');
  const file = path.join(dir, 'cc.db');
  const opened = openDatabase({ file });
  const store = createStore({ db: opened.db });
  const { course, kps } = seedCourse(store, { kpCount: 2 });
  const kpColumnsBefore = opened.db
    .prepare('PRAGMA table_info(knowledge_point)')
    .all()
    .map((row) => row.name);
  const kpRowsBefore = Number(opened.db.prepare('SELECT COUNT(*) AS n FROM knowledge_point').get().n);
  // 退回 v16（模拟合并前的旧库）：新表还不存在
  opened.db.exec('DROP TABLE kp_relation; DROP TABLE kp_note; PRAGMA user_version = 16;');
  opened.db.close();

  const reopened = openDatabase({ file });
  assert.equal(reopened.migration.from, 16);
  assert.equal(reopened.migration.to, SCHEMA_VERSION);
  assert.equal(SCHEMA_VERSION, 24, '笔记深度为 20，之后 21 分型/新题型、22 复习产物 kind、23 代码语言缓存、24 合成台牌堆规则');
  assert.ok(reopened.migration.applied.includes('kp-note-depth'));
  const tables = reopened.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => row.name);
  assert.ok(tables.includes('kp_note'));
  assert.ok(tables.includes('kp_relation'));
  assert.deepEqual(
    reopened.db
      .prepare('PRAGMA table_info(knowledge_point)')
      .all()
      .map((row) => row.name),
    kpColumnsBefore,
    '旧表结构不得改动'
  );
  assert.equal(
    Number(reopened.db.prepare('SELECT COUNT(*) AS n FROM knowledge_point').get().n),
    kpRowsBefore,
    '旧数据不得改写'
  );

  // 幂等：第二次打开不再执行任何迁移
  const second = openDatabase({ file });
  assert.equal(second.migration.applied.length, 0);
  assert.equal(Number(second.db.prepare('PRAGMA user_version').get().user_version), SCHEMA_VERSION);
  second.db.close();
});

test('kp_note 覆盖写 / kp_relation 整体替换 / 删知识点级联清理', () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const { course, kps } = seedCourse(store, { kpCount: 2 });
  const kp = kps[0];
  const evidence = [
    { kind: 't', ref: 't:1', startMs: 60_000, endMs: 68_000, quote: 'dp[i] 表示以 i 结尾的最优解', confidence: 1 }
  ];
  store.upsertKpNote({
    courseId: course.id,
    kpId: kp.id,
    template: 'detailed',
    promptVersion: 'kp-note-v1',
    explanation: LONG_EXPLANATION,
    exampleText: 'dp[i] = 1',
    exampleKind: 'code',
    pitfalls: [{ text: '边界没初始化', evidence: 't:1' }],
    links: [{ toKpId: kps[1].id, kind: 'prerequisite', reason: '先定义状态', title: kps[1].title, range: '00:01:30' }],
    evidence,
    sourceHash: 'hash-1',
    state: 'ready',
    model: 'deepseek-chat',
    promptTokens: 100,
    completionTokens: 50,
    costCny: 0.02
  });
  const first = store.getKpNote(kp.id, 'detailed');
  assert.equal(first.state, 'ready');
  assert.equal(first.pitfalls[0].text, '边界没初始化');
  assert.equal(first.links[0].title, kps[1].title);
  assert.equal(store.listKpNotes(course.id, 'detailed').length, 1);

  // 同一 (kp_id, template) 覆盖，不新增行
  store.upsertKpNote({ courseId: course.id, kpId: kp.id, template: 'detailed', promptVersion: 'kp-note-v1', explanation: '短讲解', sourceHash: 'hash-2', state: 'partial' });
  assert.equal(store.listKpNotes(course.id, 'detailed').length, 1);
  assert.equal(store.getKpNote(kp.id, 'detailed').sourceHash, 'hash-2');
  const stats = store.kpNoteStats(course.id);
  assert.equal(stats.detailed.total, 1);
  assert.equal(stats.detailed.partial, 1);

  store.replaceKpRelations({
    courseId: course.id,
    fromKpId: kp.id,
    links: [{ toKpId: kps[1].id, kind: 'contrast', reason: '两种情况容易混' }]
  });
  store.replaceKpRelations({ courseId: course.id, fromKpId: kp.id, links: [] });
  assert.equal(store.listKpRelations(course.id).length, 0, '按起点整体替换，不残留旧边');

  db.prepare('DELETE FROM knowledge_point WHERE id = ?').run(kp.id);
  assert.equal(store.getKpNote(kp.id, 'detailed'), null, '删知识点要级联清理讲解');
});

test('讲解批次：4 个一批、source_hash 命中 0 调用、证据造假走兜底', async () => {
  assert.equal(NOTE_BATCH, 4);
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const { course, kps } = seedCourse(store, { kpCount: 5 });
  const { llm, calls } = fakeLlm();
  const notes = createNotes({ store, llm, log: () => {} });
  const batches = [kps.slice(0, 4), kps.slice(4)];

  const evidenceByKp = new Map(kps.map((kp) => [kp.id, evidenceFor(store, course.id, kp)]));
  const neighborsByKp = new Map(
    kps.map((kp) => [
      kp.id,
      kps.filter((row) => row.id !== kp.id).slice(0, 2).map((row) => ({ id: row.id, title: row.title, summary: row.summary, range: '00:01:00' }))
    ])
  );

  const firstPass = [];
  for (const batch of batches) {
    const result = await notes.ensureGroup({ course, kps: batch, evidenceByKp, neighborsByKp, template: 'detailed' });
    firstPass.push(result);
  }
  assert.equal(calls.length, 2, '5 个知识点应分 2 批（4+1）');
  assert.deepEqual(calls.map((call) => call.count), [4, 1]);
  const stored = store.listKpNotes(course.id, 'detailed');
  assert.equal(stored.length, 5);
  assert.ok(stored.every((row) => row.state === 'ready'), '讲解 >=80 字且证据合法应为 ready');
  assert.ok(stored.every((row) => row.evidence.every((item) => /^t:\d+$/.test(item.ref))));
  assert.equal(store.listKpRelations(course.id).length > 0, true, '关联要落 kp_relation');

  // 二次导出：hash 未变 → 一次模型都不调用
  calls.length = 0;
  const second = await notes.ensureGroup({ course, kps: kps.slice(0, 4), evidenceByKp, neighborsByKp, template: 'detailed' });
  assert.equal(calls.length, 0, '第二次导出必须 0 调用');
  assert.equal(second.stats.calls, 0);
  assert.equal(second.stats.cached, 4);

  // 知识点更新后 hash 变化 → 重新生成
  db.prepare('UPDATE knowledge_point SET updated_at = updated_at + 10 WHERE id = ?').run(kps[0].id);
  const refreshedKps = store.listKnowledgePoints(course.id);
  const changed = refreshedKps.find((row) => row.id === kps[0].id);
  await notes.ensureGroup({
    course,
    kps: [changed],
    evidenceByKp: new Map([[changed.id, evidenceFor(store, course.id, changed)]]),
    neighborsByKp,
    template: 'detailed'
  });
  assert.equal(calls.length, 1, '知识点更新后要重算这一条');

  // 证据校验：模型编造的 t:999999 必须被拒绝
  const task = { kp: kps[0], evidence: evidenceByKp.get(kps[0].id), neighbors: neighborsByKp.get(kps[0].id) || [] };
  const forged = validateNote(
    { explanation: LONG_EXPLANATION, evidence: ['t:999999'], pitfalls: [{ text: '越界', evidence: 't:999999' }] },
    task
  );
  assert.equal(forged.ok, false);
  assert.ok(forged.errors.includes('evidence_invalid'));
  const fallback = fallbackNote({ ...task, reason: 'test' });
  assert.equal(fallback.state, 'partial');
  assert.ok(fallback.note.evidence.length > 0);
  assert.ok(fallback.note.evidence.every((item) => task.evidence.valid.has(item.ref)));

  // 代码例子的围栏语言标记必须保留，供专项练习识别 Python/C/Java。
  const fenced = validateNote(
    {
      explanation: LONG_EXPLANATION,
      evidence: [task.evidence.items[0].id],
      example: { kind: 'code', text: '```python\nprint(1)\n```' }
    },
    task
  );
  assert.equal(fenced.note.exampleText, '```python\nprint(1)\n```');

  // 关联只能来自相邻知识点
  const badLink = validateNote(
    {
      explanation: LONG_EXPLANATION,
      evidence: [task.evidence.items[0].id],
      links: [{ toKpId: 999999, kind: 'prerequisite', reason: '先定义状态' }]
    },
    task
  );
  assert.equal(badLink.note.links.length, 0);
});

test('详细版笔记：讲解/例子/易错/关联/证据齐全，二次导出 0 调用，不泄漏内部编号', async () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const { course, kps } = seedCourse(store, { kpCount: 5 });
  const { llm, calls } = fakeLlm();
  const pack = createPack({ store, llm, log: () => {} });
  const events = [];
  const packWithEvents = createPack({
    store,
    llm,
    log: () => {},
    emit: (method, params) => events.push({ method, params })
  });

  const first = await packWithEvents.build({ courseId: course.id, kinds: ['notes'], force: true, template: 'detailed' });
  assert.equal(first.ok, true, first.error);
  assert.equal(first.noteStats.calls, 2, '5 个知识点按 4+1 两批调用');
  assert.equal(calls.length, 2);
  assert.ok(events.some((event) => event.method === 'evt.p4.pack.progress' && event.params.done > 0), '要有进度事件');

  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(fs.readFileSync(first.files.notes.path));
  const document = await zip.file('word/document.xml').async('string');
  const text = document.replace(/<[^>]+>/g, '');
  for (const label of ['讲解', '例子', '易错', '关联', '证据']) {
    assert.ok(text.includes(label), `详细版应包含「${label}」段`);
  }
  for (const raw of ['[t:', '[b:', '知识点 #', '要素覆盖']) {
    assert.equal(document.includes(raw), false, `document 不应包含 ${raw}`);
  }
  assert.match(text, /00:01:00/);

  // 二次强制导出：kp_note 命中缓存，模型 0 调用
  calls.length = 0;
  const second = await packWithEvents.build({ courseId: course.id, kinds: ['notes'], force: true, template: 'detailed' });
  assert.equal(second.ok, true, second.error);
  assert.equal(calls.length, 0, '二次导出必须 0 调用');
  assert.equal(second.noteStats.calls, 0);
  assert.equal(second.noteStats.cached, 5);

  // 状态里能看到讲解进度，但不因写入讲解让产物立刻变 stale
  const status = pack.status(course.id, 'detailed');
  assert.equal(status.items.notes.stale, false);
  assert.equal(status.note.detailed.ready, 5);
  assert.ok(status.note.estimate.batches >= 2);
});

/**
 * 合并兼容：FSRS（19）与笔记深度（20）来自两条并行分支，旧库可能停在 18 或 19。
 * 两种先后顺序都必须把缺的对象补齐再推进到 SCHEMA_VERSION；回滚按库的实际版本动态判断。
 */
test('合并兼容：停在 18 / 19 的库按任一顺序都补齐对象，回滚按版本动态判断', () => {
  function hasTable(db, name) {
    return Boolean(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  }
  function versionOf(db) {
    return Number(db.prepare('PRAGMA user_version').get().user_version);
  }

  // 情形一：先跑过 FSRS 分支，库停在 19（没有 kp_note / kp_relation）
  const fsrsFirstDir = tmpDir('cc-mid19-fsrs-');
  const fsrsFirst = openDatabase({ file: path.join(fsrsFirstDir, 'cc.db') });
  fsrsFirst.db.exec('DROP TABLE kp_relation; DROP TABLE kp_note; PRAGMA user_version = 19;');
  assert.equal(hasTable(fsrsFirst.db, 'review_card'), true);
  const after19 = migrate(fsrsFirst.db);
  assert.equal(after19.from, 19);
  assert.equal(versionOf(fsrsFirst.db), SCHEMA_VERSION);
  assert.ok(after19.applied.includes('kp-note-depth'));
  assert.ok(hasTable(fsrsFirst.db, 'kp_note'), '19 → 20 要补出 kp_note');
  assert.ok(hasTable(fsrsFirst.db, 'kp_relation'));
  assert.ok(hasTable(fsrsFirst.db, 'review_card'), '已有的 FSRS 表不能被重建掉');
  // 幂等：再跑一次不再有任何迁移
  assert.deepEqual(migrate(fsrsFirst.db).applied, []);
  fsrsFirst.db.close();

  // 情形二：先跑过笔记深度分支（旧号 18），库停在 18（没有周报 / FSRS 表）
  const noteFirstDir = tmpDir('cc-mid18-note-');
  const noteFirst = openDatabase({ file: path.join(noteFirstDir, 'cc.db') });
  noteFirst.db.exec(
    'DROP TABLE weekly_archive; DROP TABLE weekly_report; DROP TABLE review_log; DROP TABLE review_card; DROP TABLE fsrs_param; PRAGMA user_version = 18;'
  );
  assert.equal(hasTable(noteFirst.db, 'kp_note'), true);
  const after18 = migrate(noteFirst.db);
  assert.equal(after18.from, 18);
  assert.equal(versionOf(noteFirst.db), SCHEMA_VERSION);
  for (const name of ['weekly_report', 'weekly_archive', 'review_card', 'review_log', 'fsrs_param']) {
    assert.ok(hasTable(noteFirst.db, name), `18 → 20 要补出 ${name}`);
  }
  assert.ok(hasTable(noteFirst.db, 'kp_note'), '已有的笔记深度表不能被重建掉');
  assert.deepEqual(migrate(noteFirst.db).applied, []);
  noteFirst.db.close();

  // 情形三：回滚按实际版本动态判断——从 20 回滚只退一级，FSRS 表保留；再回滚才拆 FSRS
  const { db } = openDatabase({ file: ':memory:' });
  assert.equal(versionOf(db), SCHEMA_VERSION);
  const rolledV20 = rollbackV20(db);
  assert.equal(rolledV20.from, SCHEMA_VERSION);
  assert.equal(versionOf(db), 19);
  assert.ok(!hasTable(db, 'kp_note') && !hasTable(db, 'kp_relation'), '回滚 20 只拆笔记深度表');
  assert.ok(hasTable(db, 'review_card') && hasTable(db, 'weekly_report'), 'FSRS 与周报不受影响');
  // 回到 20 后，rollbackV19 会先退回 19 再拆 FSRS，版本号与对象保持一致
  assert.ok(migrate(db).applied.includes('kp-note-depth'));
  assert.equal(versionOf(db), SCHEMA_VERSION);
  const rolledV19 = rollbackV19(db);
  assert.equal(rolledV19.to, 18);
  assert.equal(versionOf(db), 18);
  for (const name of ['kp_note', 'kp_relation', 'review_card', 'review_log', 'fsrs_param']) {
    assert.equal(hasTable(db, name), false, `回滚后不应留着 ${name}`);
  }
  assert.ok(hasTable(db, 'weekly_report') && hasTable(db, 'knowledge_point'), '周报与课程数据必须保留');
  db.close();
});

/** apkg 的 notes 表在 collection.anki2 里；解包到临时文件后用 SQLite 读，避免只验文件名 */
async function apkgNoteFields(file) {
  const dir = tmpDir('cc-apkg-read-');
  const zip = await JSZip.loadAsync(fs.readFileSync(file));
  const buf = await zip.file('collection.anki2').async('nodebuffer');
  const target = path.join(dir, 'collection.anki2');
  fs.writeFileSync(target, buf);
  const db = new DatabaseSync(target);
  try {
    return db
      .prepare('SELECT flds FROM notes')
      .all()
      .map((row) => row.flds.split('\u001f'));
  } finally {
    db.close();
  }
}

test('详细版导出：apkg / Markdown 都能取到 kp_note 的讲解、例子、易错与关联', async () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const { course, kps } = seedCourse(store, { kpCount: 2 });
  const { llm } = fakeLlm();
  const pack = createPack({ store, llm, log: () => {} });
  const exporter = createExport({ store, pack, log: () => {} });

  const res = await exporter.run({ courseId: course.id, formats: ['apkg', 'markdown'], force: true, template: 'detailed' });
  assert.equal(res.ok, true, res.error);
  assert.equal(res.files.apkg.cards, kps.length);
  assert.ok(res.files.markdown.path, 'Markdown 产物要有目录');

  // Markdown：讲解来自 kp_note.explanation，例子来自 kp_note.example，关联带 reason
  const kpDir = path.join(res.files.markdown.path, 'kp');
  const mdFiles = fs.readdirSync(kpDir).filter((name) => name.endsWith('.md'));
  assert.equal(mdFiles.length, kps.length);
  const md = mdFiles.map((name) => fs.readFileSync(path.join(kpDir, name), 'utf8')).join('\n');
  assert.ok(md.includes(LONG_EXPLANATION.slice(0, 24)), 'Markdown 讲解必须来自 kp_note');
  assert.ok(md.includes('## 例子'), 'Markdown 要有例子段');
  assert.ok(md.includes('dp[i] = Math.max'), 'Markdown 例子要取 kp_note.example 的原文');
  assert.ok(md.includes('边界没有初始化会越界'), 'Markdown 易错要来自 kp_note.pitfalls');
  assert.ok(md.includes('先定义状态才能写转移方程'), 'Markdown 关联要带 kp_relation 的 reason');
  assert.equal(md.includes('[t:'), false, 'Markdown 不得泄漏内部证据编号');

  // apkg：讲解 / 例子 / 易错 / 关联都进字段，且不带内部编号
  const rows = await apkgNoteFields(res.files.apkg.path);
  assert.equal(rows.length, kps.length);
  const notes = rows.map((flds) => flds.join('\n'));
  const joined = notes.join('\n');
  assert.ok(joined.includes(LONG_EXPLANATION.slice(0, 24)), 'apkg 讲解必须来自 kp_note');
  assert.ok(joined.includes('dp[i] = Math.max'), 'apkg 例子要取 kp_note.example');
  assert.ok(joined.includes('边界没有初始化会越界'), 'apkg 易错要来自 kp_note.pitfalls');
  assert.ok(joined.includes('先定义状态才能写转移方程'), 'apkg 关联要带 kp_relation 的 reason');
  assert.equal(joined.includes('[t:'), false, 'apkg 不得泄漏内部证据编号');
  db.close();
});
