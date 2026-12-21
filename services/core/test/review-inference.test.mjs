/**
 * 线索合成台（v35 牌堆规则）：
 * 10 张普卡（8 基卡 + 2 干扰）、严格分级合成（普→银→金→炫彩）、
 * 干扰卡产断链卡、体力归零当轮结束、重开复位与历史数据兼容。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.mjs';
import { createStore } from '../src/store.mjs';
import { createReview } from '../src/review.mjs';

function seed(db, id, title, notesAt) {
  const ts = notesAt;
  db.prepare(
    `INSERT INTO course (id, fingerprint, platform, title, url, created_at, last_seen_at)
     VALUES (?, ?, 'bilibili', ?, ?, ?, ?)`
  ).run(id, `fp-${id}`, title, `https://example.com/${id}`, ts, ts);
  db.prepare(
    `INSERT INTO artifact (course_id, kind, path, base_rev, bytes, sha256, generated_at, state)
     VALUES (?, 'notes', ?, 0, 1024, 'sha', ?, 'ready')`
  ).run(id, `C:/courses/${id}/artifacts/notes.docx`, notesAt);
  const insert = db.prepare(
    `INSERT INTO knowledge_point
       (course_id, seq, title, summary, points_json, start_ms, end_ms, content_hash, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  for (let i = 1; i <= 5; i += 1) {
    insert.run(
      id,
      i,
      `知识点 ${i}`,
      `第 ${i} 个知识点的摘要`,
      JSON.stringify([`要点 ${i}-A`, `要点 ${i}-B`]),
      i * 1000,
      i * 1000 + 900,
      `hash-${id}-${i}`,
      ts,
      ts
    );
  }
}

function fresh() {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const review = createReview({ store, pack: null, llm: null });
  return { db, review };
}

async function startInference(review, db) {
  const cutoff = Math.floor(new Date('2026-12-05T00:00:00').getTime() / 1000);
  db.prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('review.enroll_after', ?, ?)").run(
    String(cutoff),
    cutoff
  );
  seed(db, 19, '算法讲解063 双向广搜', cutoff - 100);
  review.bootstrap({ today: '2026-12-05' });
  review.bootstrap({ today: '2026-12-06' });
  const started = review.startRound({ courseId: 19, today: '2026-12-06' });
  const task = started.round.tasks.find((item) => item.kind === 'inference');
  const data = await review.taskGet({ taskId: task.id });
  return { task, data };
}

function recipesOf(db, taskId, roundIndex) {
  return db
    .prepare('SELECT * FROM review_infer_recipe WHERE task_id = ? AND round_index = ? ORDER BY id ASC')
    .all(taskId, roundIndex);
}

function nodesOf(db, taskId, roundIndex) {
  return db
    .prepare('SELECT * FROM review_infer_node WHERE task_id = ? AND round_index = ? ORDER BY id ASC')
    .all(taskId, roundIndex);
}

function recipeNamed(list, key) {
  const found = list.find((item) => item.recipe_key === key);
  assert.ok(found, `缺少配方 ${key}`);
  return found;
}

/** 按 4 银 → 2 金 → 1 炫彩 的顺序推完一轮。 */
function finishCurrentRound(review, db, taskId, roundIndex) {
  let last = null;
  for (const key of ['r1', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7']) {
    const recipe = recipeNamed(recipesOf(db, taskId, roundIndex), key);
    last = review.inferCombine({ taskId, a: recipe.in_a, b: recipe.in_b });
    assert.equal(last.result, 'ok', `${key} 应该成立：${last.message}`);
  }
  return last;
}

async function finishInference(review, db, taskId) {
  let last = null;
  for (let guard = 0; guard < 12; guard += 1) {
    const data = await review.taskGet({ taskId });
    const board = data.infer;
    if (!board || board.roundDone) return last;
    last = finishCurrentRound(review, db, taskId, board.roundIndex);
    if (last.taskCompleted) return last;
  }
  throw new Error('推理台没有在预期步数内完成');
}

test('默认即合成台：新任务直接下发台面，不再有模式开关', async () => {
  const { db, review } = fresh();
  const { data } = await startInference(review, db);
  assert.equal(data.inferMode, 'synthesis');
  assert.ok(data.infer && Array.isArray(data.infer.nodes), '要返回台面');
  assert.equal(data.clues, undefined, '合成模式不再下发经典线索');
  assert.equal(typeof review.inferenceMode, 'undefined', '开关接口已移除');
  db.close();
});

test('老版本玩法开关行启动即清理，避免死键留在库里', () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  db.prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('review.inference.mode', 'synthesis', 1)").run();
  createReview({ store, pack: null, llm: null });
  const row = db.prepare("SELECT value FROM setting WHERE key = 'review.inference.mode'").get();
  assert.equal(row, undefined, '遗留配置行应被删除');
  db.close();
});

test('台面只下发节点/边，不下发配方与真假', async () => {
  const { db, review } = fresh();
  const { task, data } = await startInference(review, db);
  assert.equal(data.inferMode, 'synthesis');
  assert.equal(data.clues, undefined, '合成模式不再下发经典线索');
  const board = data.infer;
  assert.ok(board && Array.isArray(board.nodes), '要返回台面');
  assert.equal(board.nodes.length, 10, '本轮台面固定 10 张');
  assert.equal(board.total, 7, '一轮固定 7 条配方');
  assert.ok(board.stamina === board.staminaMax, '初始体力满格');
  for (const node of board.nodes) {
    assert.equal('is_valid' in node, false);
    assert.equal('valid' in node, false);
    assert.equal('reason' in node, false, '节点不能带答案理由');
  }
  assert.equal('recipes' in board, false, '配方绝不下发');
  assert.equal(recipesOf(db, task.id, 0).length, 7);
  assert.deepEqual(
    board.levels,
    { silver: { done: 0, total: 4 }, gold: { done: 0, total: 2 }, rainbow: { done: 0, total: 1 } },
    '结算进度按三档初始化'
  );
  db.close();
});

test('牌堆构成：8 张基卡 + 2 张干扰，基卡只在本轮知识点内成对', async () => {
  const { db, review } = fresh();
  const { task, data } = await startInference(review, db);
  const board = data.infer;
  const given = board.nodes.filter((node) => node.state !== 'derived');
  const base = given.filter((node) => node.kind !== 'distractor');
  const distractors = given.filter((node) => node.kind === 'distractor');
  assert.equal(given.length, 10, '每轮固定 10 张普卡');
  assert.equal(base.length, 8, '8 张正确链基卡');
  assert.equal(distractors.length, 2, '2 张干扰卡');
  assert.equal(board.deckTotal, 10);
  assert.equal(board.handSize, 6);
  assert.equal(board.deckSeed, `${task.id}:0`, '按 taskId + 轮次做确定性种子');
  for (const node of base) assert.equal(node.depth, 0, '开局全部普卡');
  for (const node of given) assert.equal(node.rarity, null, '稀有度不再由发牌产生');
  for (const node of distractors) assert.equal(node.broken, false);

  const recipes = recipesOf(db, task.id, 0);
  const distractorKeys = new Set(distractors.map((node) => node.key));
  for (const recipe of recipes) {
    assert.equal(distractorKeys.has(recipe.in_a), false, '干扰卡不参与任何配方');
    assert.equal(distractorKeys.has(recipe.in_b), false, '干扰卡不参与任何配方');
    assert.equal(Number(recipe.optional), 0, '不再有可选支线');
    assert.equal(recipe.require_key, null, '不再有前置 require');
  }
  db.close();
});

test('必然可解：按 4 银 → 2 金 → 1 炫彩 七步走完，任务完成、结论镜像', async () => {
  const { db, review } = fresh();
  const { task } = await startInference(review, db);
  const taskId = task.id;
  const recipes = recipesOf(db, taskId, 0);
  const levels = new Map();
  for (const recipe of recipes) {
    const levelA = levels.get(recipe.in_a) ?? 0;
    const levelB = levels.get(recipe.in_b) ?? 0;
    assert.equal(levelA, levelB, `${recipe.recipe_key} 必须同级合成`);
    levels.set(recipe.recipe_key, levelA + 1);
  }
  const byLevel = [1, 2, 3].map(
    (level) => [...levels.entries()].filter(([, value]) => value === level).length
  );
  assert.deepEqual(byLevel, [4, 2, 1], '配方严格 4 / 2 / 1 分层');

  const first = finishCurrentRound(review, db, taskId, 0);
  assert.equal(first.stamina, 5, '满体力时正确合成不溢出');
  const rainbow = recipesOf(db, taskId, 0).find((row) => row.recipe_key === 'r7');
  const finalNode = db
    .prepare('SELECT node_key FROM review_infer_node WHERE task_id = ? AND round_index = 0 AND origin = ?')
    .get(taskId, 'derived');
  assert.ok(finalNode, '产出了合成卡');
  assert.ok(rainbow, '终局配方存在');

  // 把剩余轮次也推完
  for (let guard = 0; guard < 8; guard += 1) {
    const data = await review.taskGet({ taskId });
    if (data.infer?.roundDone) break;
    finishCurrentRound(review, db, taskId, data.infer.roundIndex);
  }
  const taskRow = db.prepare('SELECT status FROM review_task WHERE id = ?').get(taskId);
  assert.equal(taskRow.status, 'done', '炫彩出现并走完全部轮次后任务完成');
  const mirrored = db.prepare('SELECT COUNT(*) AS n FROM review_clue WHERE task_id = ?').get(taskId);
  assert.ok(Number(mirrored.n) >= 7, '每轮 7 条结论都要镜像');
  db.close();
});

test('严格分级：普+银、不同知识点普卡、金+银都不成立，只有同级配对才成功', async () => {
  const { db, review } = fresh();
  const { task } = await startInference(review, db);
  const taskId = task.id;
  const r1 = recipeNamed(recipesOf(db, taskId, 0), 'r1');
  const r2 = recipeNamed(recipesOf(db, taskId, 0), 'r2');
  const r5 = recipeNamed(recipesOf(db, taskId, 0), 'r5');

  // 先合出第一张银
  const silver = review.inferCombine({ taskId, a: r1.in_a, b: r1.in_b });
  assert.equal(silver.result, 'ok');
  assert.equal(silver.stamina, 5, '满体力时合成成功不溢出');
  assert.equal(silver.staminaDelta, 0);

  // 银 + 普：不同级，不成立且扣 1
  const mixed = review.inferCombine({ taskId, a: r1.recipe_key, b: r2.in_a });
  assert.equal(mixed.result, 'invalid');
  assert.equal(mixed.stamina, 4, '判断性错误扣 1 点');
  assert.ok(mixed.message.includes('同一级'), mixed.message);

  // 跨知识点两张普卡：也不成立
  const cross = review.inferCombine({ taskId, a: r1.in_a, b: r2.in_a });
  assert.equal(cross.result, 'invalid');
  assert.equal(cross.stamina, 3);

  // 第二张银 + 第一张银：同级，成立；此前扣了 2 点，这次成功回复 1 点
  const silver2 = review.inferCombine({ taskId, a: r2.in_a, b: r2.in_b });
  assert.equal(silver2.result, 'ok');
  assert.equal(silver2.stamina, 4, '未满体力时合成成功回复 1 点');
  assert.equal(silver2.staminaDelta, 1);
  const gold = review.inferCombine({ taskId, a: r1.recipe_key, b: r2.recipe_key });
  assert.equal(gold.result, 'ok', gold.message);
  assert.equal(gold.stamina, 5, '合成成功继续回复 1 点，直到体力上限');
  assert.equal(gold.staminaDelta, 1);

  // 金 + 银：不同级
  const wrongTier = review.inferCombine({ taskId, a: r5.recipe_key, b: r1.recipe_key });
  assert.equal(wrongTier.result, 'invalid');
  assert.equal(wrongTier.stamina, 4);

  // 同一对再合一次：dup 免费
  const dup = review.inferCombine({ taskId, a: r1.in_a, b: r1.in_b });
  assert.equal(dup.result, 'dup');
  assert.equal(dup.stamina, 4, '重复合成免费');
  db.close();
});

test('合成成功回复 1 点体力，满体力不溢出，体力变化会落库', async () => {
  const { db, review } = fresh();
  const { task } = await startInference(review, db);
  const taskId = task.id;
  const r1 = recipeNamed(recipesOf(db, taskId, 0), 'r1');
  const r2 = recipeNamed(recipesOf(db, taskId, 0), 'r2');

  // 满体力时直接合成：保持 5，不产生 +1 溢出
  const full = review.inferCombine({ taskId, a: r1.in_a, b: r1.in_b });
  assert.equal(full.result, 'ok');
  assert.equal(full.stamina, 5);
  assert.equal(full.staminaDelta, 0, '满体力时不回复也不显示 +1');

  // 错一次掉到 4，再合成成功回到 5
  const wrong = review.inferCombine({ taskId, a: r1.recipe_key, b: r2.in_a });
  assert.equal(wrong.result, 'invalid');
  assert.equal(wrong.stamina, 4);
  assert.equal(wrong.staminaDelta, -1);

  const recover = review.inferCombine({ taskId, a: r2.in_a, b: r2.in_b });
  assert.equal(recover.result, 'ok');
  assert.equal(recover.stamina, 5, '合成成功回复 1 点体力');
  assert.equal(recover.staminaDelta, 1);

  const persisted = db.prepare('SELECT stamina FROM review_infer_progress WHERE task_id = ?').get(taskId);
  assert.equal(Number(persisted.stamina), 5, '回复后的体力要落库');
  db.close();
});

test('干扰卡合成产出断链卡：不扣体力，断链卡免费弃置，断链卡不能再合成', async () => {
  const { db, review } = fresh();
  const { task } = await startInference(review, db);
  const taskId = task.id;
  const r1 = recipeNamed(recipesOf(db, taskId, 0), 'r1');
  const distractor = nodesOf(db, taskId, 0).find((row) => row.kind === 'distractor');
  assert.ok(distractor, '牌堆里必须有干扰卡');

  const broken = review.inferCombine({ taskId, a: distractor.node_key, b: r1.in_a });
  assert.equal(broken.result, 'broken');
  assert.equal(broken.staminaDelta, 0);
  assert.equal(broken.stamina, 5, '断链不扣体力');
  assert.equal(broken.brokenKey, distractor.node_key);
  const brokenNode = broken.nodes.find((node) => node.key === distractor.node_key);
  assert.equal(brokenNode.broken, true, '干扰卡变成断链卡');

  // 断链卡再参与合成：免费 blocked，不产出新卡
  const blocked = review.inferCombine({ taskId, a: distractor.node_key, b: r1.in_b });
  assert.equal(blocked.result, 'blocked');
  assert.equal(blocked.stamina, 5);

  // 免费弃置：卡消失、体力不变
  const discarded = review.inferDiscard({ taskId, key: distractor.node_key });
  assert.equal(discarded.ok, true);
  assert.equal(discarded.discarded, true);
  assert.equal(discarded.stamina, 5, '弃置不耗体力');
  assert.equal(
    discarded.nodes.some((node) => node.key === distractor.node_key),
    false,
    '弃置后卡不在台面'
  );

  // 普通卡不能弃置
  const refuse = review.inferDiscard({ taskId, key: r1.in_a });
  assert.equal(refuse.ok, false);
  assert.ok(refuse.message.includes('断链'), refuse.message);
  db.close();
});

test('体力归零：当轮立即结束、不回血，后续合成被挡在结算里', async () => {
  const { db, review } = fresh();
  const { task } = await startInference(review, db);
  const taskId = task.id;
  const r1 = recipeNamed(recipesOf(db, taskId, 0), 'r1');
  const r2 = recipeNamed(recipesOf(db, taskId, 0), 'r2');
  let last = null;
  for (let i = 0; i < 5; i += 1) {
    last = review.inferCombine({ taskId, a: r1.in_a, b: r2.in_a });
    assert.equal(last.result, 'invalid');
  }
  assert.equal(last.stamina, 0, '扣到 0 就停在 0');
  assert.equal(last.ended, true, '体力归零当轮结束');
  assert.equal(last.settlement?.silver?.total, 4, '结算要给三档进度');
  assert.equal(last.settlement?.rainbow?.done, 0);
  assert.equal(last.staminaDelta, -1);

  const again = review.inferCombine({ taskId, a: r1.in_a, b: r1.in_b });
  assert.equal(again.ok, true);
  assert.equal(again.result, 'blocked');
  assert.equal(again.ended, true);
  assert.equal(again.stamina, 0, '不会回血到 2');
  assert.equal(
    again.nodes.some((node) => node.state === 'derived'),
    false,
    '结束后不再产生新卡'
  );

  const reopened = await review.taskGet({ taskId });
  assert.equal(reopened.infer.ended, true, '重进仍停在结算');
  assert.equal(reopened.infer.stamina, 0);
  db.close();
});

test('重开本轮：牌堆与体力复位，发牌种子不变，尝试记录清空', async () => {
  const { db, review } = fresh();
  const { task } = await startInference(review, db);
  const taskId = task.id;
  const r1 = recipeNamed(recipesOf(db, taskId, 0), 'r1');
  const r2 = recipeNamed(recipesOf(db, taskId, 0), 'r2');
  const beforeSlots = new Map(nodesOf(db, taskId, 0).map((row) => [row.node_key, row.slot]));

  for (let i = 0; i < 5; i += 1) review.inferCombine({ taskId, a: r1.in_a, b: r2.in_a });
  const ended = await review.taskGet({ taskId });
  assert.equal(ended.infer.ended, true);

  const restarted = await review.inferRestart({ taskId });
  assert.equal(restarted.ok, true);
  assert.equal(restarted.restarted, true);
  assert.equal(restarted.stamina, 5, '体力回满');
  assert.equal(restarted.ended, false);
  assert.equal(restarted.nodes.filter((node) => node.state !== 'derived').length, 10, '牌堆恢复 10 张');
  assert.equal(
    db.prepare('SELECT COUNT(*) AS n FROM review_infer_attempt WHERE task_id = ?').get(taskId).n,
    0,
    '尝试记录清空'
  );
  const afterSlots = new Map(nodesOf(db, taskId, 0).map((row) => [row.node_key, row.slot]));
  assert.deepEqual(afterSlots, beforeSlots, '同一 taskId + 轮次种子，重开不换牌位');
  db.close();
});

test('历史数据兼容：旧配方与已打出的高深度卡照旧渲染，不吃新规则', async () => {
  const { db, review } = fresh();
  const { task } = await startInference(review, db);
  const taskId = task.id;
  const ts = Math.floor(Date.now() / 1000);
  // 手工造一份旧格式台面：r0(depth1) → rm(depth2) → s0(depth3)，另留一条未完成配方
  db.prepare('DELETE FROM review_infer_edge WHERE task_id = ? AND round_index = 0').run(taskId);
  db.prepare('DELETE FROM review_infer_attempt WHERE task_id = ? AND round_index = 0').run(taskId);
  db.prepare('DELETE FROM review_infer_recipe WHERE task_id = ? AND round_index = 0').run(taskId);
  db.prepare('DELETE FROM review_infer_node WHERE task_id = ? AND round_index = 0').run(taskId);
  const insertNode = db.prepare(
    `INSERT INTO review_infer_node
       (task_id, round_index, node_key, kind, text, kp_id, origin, state, slot, source, created_at)
     VALUES (?, 0, ?, ?, ?, 1, ?, ?, ?, 'local', ?)`
  );
  insertNode.run(taskId, 'c0a', 'fact', '旧线索一', 'given', 'raw', 0, ts);
  insertNode.run(taskId, 'c0b', 'condition', '旧线索二', 'given', 'raw', 1, ts);
  insertNode.run(taskId, 'r0', 'derived', '旧版银结论', 'derived', 'derived', 2, ts);
  insertNode.run(taskId, 'rm', 'derived', '旧版中间结论', 'derived', 'derived', 3, ts);
  insertNode.run(taskId, 's0', 'claim', '旧版深层结论', 'derived', 'derived', 4, ts);
  const insertRecipe = db.prepare(
    `INSERT INTO review_infer_recipe
       (task_id, round_index, recipe_key, in_a, in_b, out_kind, out_text, require_key, reason, evidence, optional, source)
     VALUES (?, 0, ?, ?, ?, ?, ?, ?, '旧理由', NULL, 0, 'local')`
  );
  insertRecipe.run(taskId, 'r0', 'c0a', 'c0b', 'derived', '旧版银结论', null);
  insertRecipe.run(taskId, 'rm', 'c0a', 'c0b', 'claim', '旧版金结论', 'r0');
  insertRecipe.run(taskId, 's0', 'c0a', 'c0b', 'claim', '旧版炫彩结论', 'rm');
  insertRecipe.run(taskId, 'rx', 'c0a', 'c0b', 'claim', '旧版未完成配方', 's0');

  const data = await review.taskGet({ taskId });
  const board = data.infer;
  assert.equal(board.ok, true);
  const deep = board.nodes.find((node) => node.key === 's0');
  assert.ok(deep, '历史深层卡要照旧下发');
  assert.ok(deep.depth >= 3, `深度按历史配方推导：${deep.depth}`);
  assert.equal(deep.rarity, null, '历史卡也不凭空带稀有度');
  assert.equal(deep.broken, false);
  assert.equal(board.roundIndex, 0, '还有未完成配方时停在原轮');
  db.close();
});

test('旧稀有度配置：读取但忽略，首次提示一次后不再重复', async () => {
  const { db, review } = fresh();
  db.prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('review.rarity.tuning', ?, 1)").run(
    JSON.stringify({ silverPerHand: 3, goldRate: 1, goldPerRoundMax: 2, rainbowPerGame: 1 })
  );
  const { task, data } = await startInference(review, db);
  const given = data.infer.nodes.filter((node) => node.state !== 'derived');
  assert.ok(given.every((node) => node.rarity === null), '开局全部普卡，不再按旧配置发银/金');
  assert.ok(data.infer.tuningNotice?.includes('停用'), '要给一次性提示');
  const again = await review.taskGet({ taskId: task.id });
  assert.equal(again.infer?.tuningNotice ?? null, null, '同一库只提示一次');
  db.close();
});

test('卡面文本硬上限：超长节点截断并带省略号，不撑破卡面', async () => {
  const { db, review } = fresh();
  const { task } = await startInference(review, db);
  const long = '双向广搜'.repeat(60);
  db.prepare('UPDATE review_infer_node SET text = ? WHERE task_id = ? AND node_key = ?').run(long, task.id, 'b1');
  const again = await review.taskGet({ taskId: task.id });
  const node = again.infer.nodes.find((item) => item.key === 'b1');
  assert.ok(node.text.length <= 120, `文本要压到 120 字内：${node.text.length}`);
  assert.ok(node.text.endsWith('…'), '截断要留标记');
  db.close();
});

test('提示与回看原文可用；提示扣体力且高等级有冷却', async () => {
  const { db, review } = fresh();
  const { task } = await startInference(review, db);
  const taskId = task.id;
  const level3 = review.inferHint({ taskId, level: 3 });
  assert.equal(level3.ok, true);
  assert.ok(level3.hint && level3.hint.length > 6, level3.hint);
  assert.ok(level3.hint.includes('放左槽') && level3.hint.includes('放右槽'), '三级提示要直接说明左右槽放哪两张');
  assert.equal(level3.stamina, 2, '三级提示扣 3 点');
  assert.equal(level3.hintsUsed, 1);

  const cooled = review.inferHint({ taskId, level: 3 });
  assert.equal(cooled.ok, false);
  assert.ok(cooled.message.includes('冷却'), cooled.message);

  const hint = review.inferHint({ taskId, level: 1 });
  assert.equal(hint.ok, true);
  assert.ok(hint.hint.includes('本轮还差') && hint.hint.includes('同级'), '一级提示要说明剩余次数与下一对等级');
  assert.equal(hint.stamina, 1);
  assert.equal(hint.hintsUsed, 2);

  const source = review.inferSource({ taskId });
  assert.equal(source.ok, true);
  assert.ok(source.context.length > 0, '回看原文要有材料');
  db.close();
});

test('非最后一轮完成时回传 completedBoard：含炫彩 7/7，下一轮仍按需生成', async () => {
  const { db, review } = fresh();
  const { task } = await startInference(review, db);
  const taskId = task.id;
  const first = await review.taskGet({ taskId });
  assert.ok(first.infer.roundTotal >= 2, '测试用例应覆盖非最后一轮');
  const last = finishCurrentRound(review, db, taskId, 0);
  assert.equal(last.ok, true);
  assert.equal(last.roundAdvanced, true, '第一轮完成后推进到下一轮');
  assert.equal(last.taskCompleted, false);
  assert.ok(last.completedBoard, '要回传刚收束的这一轮完整台面');
  assert.equal(last.completedBoard.roundIndex, 0);
  assert.equal(last.completedBoard.requiredDone, 7, '完成台面应是 7/7，而不是合成前的 6/7');
  assert.equal(last.completedBoard.chain.filter((item) => item.roundIndex === 0).length, 7);
  assert.equal(last.completedBoard.total, 7);
  assert.ok(last.completedBoard.nodes.some((node) => node.key === 'r7' && node.depth >= 3), '炫彩结论卡要在完成台面里');
  assert.equal(last.roundIndex, 1, '对外推进到下一轮索引');
  const next = await review.taskGet({ taskId });
  assert.equal(next.infer.roundIndex, 1);
  assert.equal(next.infer.nodes.length, 10, '点下一轮时才生成下一轮 10 张牌');
  db.close();
});

test('提示扣体力到 0 同样当轮结束，后续合成就被结算拦住', async () => {
  const { db, review } = fresh();
  const { task } = await startInference(review, db);
  const taskId = task.id;
  review.inferHint({ taskId, level: 3 }); // 5 → 2
  review.inferHint({ taskId, level: 1 }); // 2 → 1
  const last = review.inferHint({ taskId, level: 1 }); // 1 → 0
  assert.equal(last.ok, true);
  assert.equal(last.stamina, 0, '体力扣到 0');
  assert.equal(last.ended, true, '提示扣到 0 也要结束本轮');

  const r1 = recipeNamed(recipesOf(db, taskId, 0), 'r1');
  const combined = review.inferCombine({ taskId, a: r1.in_a, b: r1.in_b });
  assert.equal(combined.ok, true);
  assert.equal(combined.result, 'blocked');
  assert.equal(combined.ended, true, '结束后不能再合成');
  assert.equal(combined.nodes.some((node) => node.state === 'derived'), false);
  const reopened = await review.taskGet({ taskId });
  assert.equal(reopened.infer.ended, true, '重进仍是结束态');
  db.close();
});

test('已完成任务再提交合成直接返回 alreadyDone，不重复扣分', async () => {
  const { db, review } = fresh();
  const { task } = await startInference(review, db);
  const taskId = task.id;
  db.prepare("UPDATE review_task SET status = 'done' WHERE id = ?").run(taskId);
  const res = review.inferCombine({ taskId, a: 'b1', b: 'b2' });
  assert.equal(res.ok, true);
  assert.equal(res.alreadyDone, true);
  db.close();
});

test('老经典任务进入即升级合成台；已完成合成任务保持台面', async () => {
  // A：合成任务完成后镜像写入了 review_clue，重进仍按台面返回
  const a = fresh();
  const startedA = await startInference(a.review, a.db);
  await finishInference(a.review, a.db, startedA.task.id);
  const again = await a.review.taskGet({ taskId: startedA.task.id });
  assert.equal(again.inferMode, 'synthesis', '完成后仍走合成台');
  assert.ok(again.infer, '要返回台面');
  assert.equal(again.clues, undefined);
  a.db.close();

  // B：升级前已经点过经典线索的老任务，再进入直接生成合成台
  const b = fresh();
  const startedB = await startInference(b.review, b.db);
  const taskId = startedB.task.id;
  b.db.prepare('DELETE FROM review_infer_attempt WHERE task_id = ?').run(taskId);
  b.db.prepare('DELETE FROM review_infer_edge WHERE task_id = ?').run(taskId);
  b.db.prepare('DELETE FROM review_infer_recipe WHERE task_id = ?').run(taskId);
  b.db.prepare('DELETE FROM review_infer_node WHERE task_id = ?').run(taskId);
  b.db.prepare('DELETE FROM review_infer_progress WHERE task_id = ?').run(taskId);
  b.db.prepare("UPDATE review_task SET status = 'in_progress' WHERE id = ?").run(taskId);
  const upgraded = await b.review.taskGet({ taskId });
  assert.equal(upgraded.inferMode, 'synthesis', '老任务进入即升级到合成台');
  assert.equal(upgraded.infer?.nodes?.length, 10, '现场生成 10 张牌堆');
  assert.equal(upgraded.clues, undefined, '不再下发经典气泡');
  b.db.close();
});

test('补到手并打过的卡重进仍在手牌：attemptedKeys 回传，且不含已消耗卡', async () => {
  const { db, review } = fresh();
  const { task } = await startInference(review, db);
  const taskId = task.id;
  const given = nodesOf(db, taskId, 0).filter((row) => row.origin === 'given');
  assert.equal(given.length, 10);
  const later = given.slice(8, 10).map((row) => String(row.node_key));
  review.inferCombine({ taskId, a: later[0], b: later[1] });
  const again = await review.taskGet({ taskId });
  for (const key of later) assert.ok(again.infer.attemptedKeys.includes(key), `${key} 应标记为已打过`);

  const r1 = recipeNamed(recipesOf(db, taskId, 0), 'r1');
  review.inferCombine({ taskId, a: r1.in_a, b: r1.in_b });
  const after = await review.taskGet({ taskId });
  assert.equal(after.infer.attemptedKeys.includes(r1.in_a), false, '已消耗的卡不再回手牌');
  db.close();
});
