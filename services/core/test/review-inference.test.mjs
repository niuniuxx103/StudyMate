/** 线索合成台（M1）：模式开关隔离、六种判定、体力回血、提示/原文、完成镜像与计分。 */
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

function recipeNamed(list, key) {
  const found = list.find((item) => item.recipe_key === key);
  assert.ok(found, `缺少配方 ${key}`);
  return found;
}

/** 按配方表顺序把当前任务所有轮次推完（含支线），返回最后一次响应。 */
async function finishInference(review, db, taskId) {
  let last = null;
  for (let guard = 0; guard < 12; guard += 1) {
    const data = await review.taskGet({ taskId });
    const board = data.infer;
    if (!board || board.roundDone) return last;
    const produced = new Set(
      db
        .prepare("SELECT node_key FROM review_infer_node WHERE task_id = ? AND round_index = ? AND origin = 'derived'")
        .all(taskId, board.roundIndex)
        .map((row) => String(row.node_key))
    );
    for (const recipe of recipesOf(db, taskId, board.roundIndex)) {
      if (produced.has(String(recipe.recipe_key))) continue;
      last = review.inferCombine({ taskId, a: recipe.in_a, b: recipe.in_b });
      assert.equal(last.result, 'ok', `${recipe.recipe_key} 应该成立：${last.message}`);
      if (last.taskCompleted) return last;
    }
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

test('打开 synthesis：台面只下发节点/边，不下发配方与真假', async () => {
  const { db, review } = fresh();
  const { task, data } = await startInference(review, db);
  assert.equal(data.inferMode, 'synthesis');
  assert.equal(data.clues, undefined, '合成模式不再下发经典线索');
  const board = data.infer;
  assert.ok(board && Array.isArray(board.nodes), '要返回台面');
  assert.ok(board.nodes.length >= 5, '台面至少有 5 张卡');
  assert.ok(board.total >= 2, '本轮至少两条配方');
  assert.ok(board.stamina === board.staminaMax, '初始推演力满格');
  for (const node of board.nodes) {
    assert.equal('is_valid' in node, false);
    assert.equal('valid' in node, false);
    assert.equal('reason' in node, false, '节点不能带答案理由');
  }
  assert.equal('recipes' in board, false, '配方绝不下发');
  assert.ok(recipesOf(db, task.id, 0).length >= 2);
  db.close();
});

test('卡面元数据：五型属性、时间锚点、合成深度与终局标记', async () => {
  const { db, review } = fresh();
  const { task, data } = await startInference(review, db);
  const forms = new Set(['memory', 'concept', 'derivation', 'practice', 'code']);
  for (const node of data.infer.nodes) {
    assert.ok(forms.has(node.form), `属性必须落在课程五型里：${node.form}`);
    assert.equal(typeof node.title, 'string');
    assert.equal(node.depth, 0, '给定卡初始深度为 0（普卡）');
    assert.equal(node.final, false);
    assert.ok(node.at === null || typeof node.at === 'number', '时间锚点要么为空要么是秒');
    assert.equal('valid' in node, false);
    assert.equal('reason' in node, false, '卡面元数据不能夹带答案');
  }

  const r0 = recipeNamed(recipesOf(db, task.id, 0), 'r0');
  const first = review.inferCombine({ taskId: task.id, a: r0.in_a, b: r0.in_b });
  assert.equal(first.result, 'ok');
  const silver = first.nodes.find((node) => node.key === r0.recipe_key);
  assert.equal(silver.depth, 1, '一次合成 = 银卡深度');
  assert.equal(silver.final, false);

  const rm = recipeNamed(recipesOf(db, task.id, 0), 'rm');
  const second = review.inferCombine({ taskId: task.id, a: rm.in_a, b: rm.in_b });
  assert.equal(second.result, 'ok');
  const finalNode = second.nodes.find((node) => node.key === rm.recipe_key);
  assert.equal(finalNode.depth, 2, 'require 前置链也计入深度');
  assert.equal(finalNode.final, true, '终局配方产出要标记 final（炫彩）');
  assert.equal('recipes' in second, false, '仍然不下发配方');
  db.close();
});

test('六种判定：blocked/self/dup 免费，invalid/foreign 扣体力', async () => {
  const { db, review } = fresh();
  const { task, data } = await startInference(review, db);
  const taskId = task.id;
  const recipes = recipesOf(db, taskId, 0);
  const r0 = recipeNamed(recipes, 'r0');
  const rm = recipeNamed(recipes, 'rm');
  const nodes = data.infer.nodes;
  const distractor = nodes.find((node) => node.kind === 'distractor');
  assert.ok(distractor, '本地兜底也要给干扰项');

  // blocked：输入还在台面，但前置结论没产出
  const blocked = review.inferCombine({ taskId, a: rm.in_a, b: rm.in_b });
  assert.equal(blocked.result, 'blocked');
  assert.equal(blocked.stamina, 5, '结构性错误不扣体力');
  assert.ok(blocked.message.includes('还缺'), blocked.message);

  // self：同一张卡不能自我证明
  const self = review.inferCombine({ taskId, a: r0.in_a, b: r0.in_a });
  assert.equal(self.result, 'self');
  assert.equal(self.stamina, 5);

  // invalid：两条依据之间没有推导
  const invalid = review.inferCombine({ taskId, a: r0.in_a, b: 'c1b' });
  assert.equal(invalid.result, 'invalid');
  assert.equal(invalid.stamina, 4, '判断性错误扣 1 点');
  assert.ok(invalid.message.includes('知识点') || invalid.message.includes('推导'), invalid.message);

  // foreign：干扰项来自别的知识点
  const foreign = review.inferCombine({ taskId, a: distractor.key, b: r0.in_a });
  assert.equal(foreign.result, 'foreign');
  assert.equal(foreign.stamina, 3);
  assert.ok(foreign.message.includes('不在本节') || foreign.message.includes('不是本节'), foreign.message);

  // ok：成立组合产出新线索、两条边、体力回满
  const ok = review.inferCombine({ taskId, a: r0.in_a, b: r0.in_b });
  assert.equal(ok.result, 'ok');
  assert.equal(ok.stamina, 4, '体力 +1（上限 5，此前 3）');
  assert.equal(ok.discovered, 1);
  assert.ok(ok.nodes.some((node) => node.key === r0.recipe_key && node.state === 'derived'));
  assert.equal(ok.edges.filter((edge) => edge.to === r0.recipe_key).length, 2);

  // dup：同一对再合成一次
  const dup = review.inferCombine({ taskId, a: r0.in_a, b: r0.in_b });
  assert.equal(dup.result, 'dup');
  assert.equal(dup.stamina, 4, '重复合成免费');
  assert.equal(dup.wrongCount, 2, '只有 invalid/foreign 计入错误');

  const attempts = db.prepare('SELECT result FROM review_infer_attempt WHERE task_id = ? ORDER BY id').all(taskId);
  assert.deepEqual(
    attempts.map((row) => row.result),
    ['blocked', 'self', 'invalid', 'foreign', 'ok', 'dup']
  );
  db.close();
});

test('体力归零自动回血，任何情况下不死路', async () => {
  const { db, review } = fresh();
  const { task } = await startInference(review, db);
  const taskId = task.id;
  let last = null;
  for (let guard = 0; guard < 8; guard += 1) {
    last = review.inferCombine({ taskId, a: 'c0a', b: 'c1b' });
    if (last.refilled) break;
  }
  assert.ok(last?.refilled, '体力耗尽要触发回血');
  assert.equal(last.stamina, 2, '回血到 2 点');
  assert.equal(last.hintsUsed, 1, '回血记一次提示用量');
  assert.ok(last.result === 'invalid');
  db.close();
});

test('提示与回看原文可用；提示扣体力且高等级有冷却', async () => {
  const { db, review } = fresh();
  const { task } = await startInference(review, db);
  const taskId = task.id;
  const level3 = review.inferHint({ taskId, level: 3 });
  assert.equal(level3.ok, true);
  assert.ok(level3.hint && level3.hint.length > 6, level3.hint);
  assert.equal(level3.stamina, 2, '三级提示扣 3 点');
  assert.equal(level3.hintsUsed, 1);

  // 同一时间再要三级提示会被冷却挡住
  const cooled = review.inferHint({ taskId, level: 3 });
  assert.equal(cooled.ok, false);
  assert.ok(cooled.message.includes('冷却'), cooled.message);

  const hint = review.inferHint({ taskId, level: 1 });
  assert.equal(hint.ok, true);
  assert.equal(hint.stamina, 1);
  assert.equal(hint.hintsUsed, 2);

  const source = review.inferSource({ taskId });
  assert.equal(source.ok, true);
  assert.ok(source.context.length > 0, '回看原文要有材料');
  db.close();
});

test('走完两轮：任务完成、结论链镜像回 review_clue、任务与轮次都有分', async () => {
  const { db, review } = fresh();
  const { task, data } = await startInference(review, db);
  const taskId = task.id;
  assert.ok(data.infer.roundTotal >= 2);

  // 第一轮：r0 → r1 → 支线 r2 → 主干 rm（把支线也做完，分数才满）
  for (const key of ['r0', 'r1', 'r2', 'rm']) {
    const recipe = recipeNamed(recipesOf(db, taskId, 0), key);
    const res = review.inferCombine({ taskId, a: recipe.in_a, b: recipe.in_b });
    assert.equal(res.result, 'ok', `${key} 应该成立：${res.message}`);
  }
  const afterRound0 = await review.taskGet({ taskId });
  assert.equal(afterRound0.infer.roundIndex, 1, '本轮完成后推进到下一轮');
  assert.ok(afterRound0.infer.nodes.length >= 5, '下一轮台面已按需生成');

  // 第二轮同样顺序
  for (const key of ['r0', 'r1', 'rm']) {
    const recipe = recipeNamed(recipesOf(db, taskId, 1), key);
    const res = review.inferCombine({ taskId, a: recipe.in_a, b: recipe.in_b });
    assert.equal(res.result, 'ok', `第二轮 ${key} 应该成立：${res.message}`);
    if (key === 'rm') {
      assert.equal(res.taskCompleted, true, '最后一轮主干完成即结束任务');
      assert.ok(res.completion, '要返回完成任务的结果');
    }
  }

  const taskRow = db.prepare('SELECT status, score FROM review_task WHERE id = ?').get(taskId);
  assert.equal(taskRow.status, 'done');
  assert.equal(taskRow.score, 100, '无错误无提示时满分');

  const mirrored = db
    .prepare('SELECT text, chain_index, is_valid FROM review_clue WHERE task_id = ? ORDER BY chain_index')
    .all(taskId);
  assert.equal(mirrored.length, 7, '两轮共 7 条结论都要镜像（第一轮含支线）');
  assert.ok(mirrored.every((row) => Number(row.is_valid) === 1 && row.chain_index != null));
  assert.equal(mirrored[0].chain_index, 1);

  // 把本轮其余任务也完成，轮次结算分数要包含推理得分
  const siblings = db
    .prepare("SELECT id FROM review_task WHERE round_id = ? AND kind <> 'inference'")
    .all(task.roundId);
  for (const row of siblings) review.taskComplete({ taskId: row.id, today: '2026-12-06' });
  const round = db.prepare('SELECT status, score FROM review_round WHERE id = ?').get(task.roundId);
  assert.equal(round.status, 'completed');
  assert.equal(round.score, 100, '练习无作答时只取推理得分');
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

  // B：升级前已经点过经典线索的老任务，再进入直接生成合成台，不再粘滞 classic
  const b = fresh();
  const startedB = await startInference(b.review, b.db);
  const taskId = startedB.task.id;
  // 造出「老任务」形态：有 review_clue、没有 review_infer_*，状态为进行中
  b.db.prepare('DELETE FROM review_infer_attempt WHERE task_id = ?').run(taskId);
  b.db.prepare('DELETE FROM review_infer_edge WHERE task_id = ?').run(taskId);
  b.db.prepare('DELETE FROM review_infer_recipe WHERE task_id = ?').run(taskId);
  b.db.prepare('DELETE FROM review_infer_node WHERE task_id = ?').run(taskId);
  b.db.prepare('DELETE FROM review_infer_progress WHERE task_id = ?').run(taskId);
  b.db
    .prepare(
      `INSERT INTO review_clue (task_id, course_id, kp_id, seq, chain_index, text, is_valid, reason, source_model, created_at, round_index)
       VALUES (?, 19, NULL, 8001, 0, '经典流程点过的线索', 1, '旧理由', 'local', ?, 0)`
    )
    .run(taskId, Math.floor(Date.now() / 1000));
  b.db.prepare("UPDATE review_task SET status = 'in_progress' WHERE id = ?").run(taskId);
  const upgraded = await b.review.taskGet({ taskId });
  assert.equal(upgraded.inferMode, 'synthesis', '老任务进入即升级到合成台');
  assert.ok(upgraded.infer?.nodes?.length, '要现场生成台面');
  assert.equal(upgraded.clues, undefined, '不再下发经典气泡');
  b.db.close();
});

test('已完成任务再提交合成直接返回 alreadyDone，不重复扣分', async () => {
  const { db, review } = fresh();
  const { task } = await startInference(review, db);
  const taskId = task.id;
  db.prepare("UPDATE review_task SET status = 'done' WHERE id = ?").run(taskId);
  const res = review.inferCombine({ taskId, a: 'c0a', b: 'c0b' });
  assert.equal(res.ok, true);
  assert.equal(res.alreadyDone, true);
  db.close();
});

test('手牌稀有度：给定卡 1 银、金封顶 1 张、手牌不出炫彩，深度与判分不受影响', async () => {
  const { db, review } = fresh();
  const { task, data } = await startInference(review, db);
  const board = data.infer;
  const given = board.nodes.filter((node) => node.state !== 'derived');
  assert.ok(given.length >= 6, '首批手牌至少 6 张');
  assert.equal(given.filter((node) => node.rarity === 'silver').length, 1, '默认固定 1 张银');
  assert.ok(given.filter((node) => node.rarity === 'gold').length <= 1, '单轮金卡封顶 1 张');
  assert.equal(given.filter((node) => node.rarity === 'rainbow').length, 0, '炫彩只留给终局产出');
  for (const node of given) assert.equal(node.depth, 0, '展示稀有度不能改深度');

  const r0 = recipeNamed(recipesOf(db, task.id, 0), 'r0');
  const res = review.inferCombine({ taskId: task.id, a: r0.in_a, b: r0.in_b });
  assert.equal(res.result, 'ok');
  const derived = res.nodes.find((node) => node.key === r0.recipe_key);
  assert.equal(derived.rarity, null, '合成卡不下发展示稀有度，仍按深度推导');
  assert.equal(derived.depth, 1);
  assert.equal(res.score, 25, '分数只按已产出配方比例计算，与稀有度无关');

  // 同一局重复读取，分布必须完全一致（不能刷新一次换一批）
  const again = await review.taskGet({ taskId: task.id });
  const rarityMap = (list) =>
    Object.fromEntries(list.filter((node) => node.state !== 'derived').map((node) => [node.key, node.rarity || '-']));
  assert.deepEqual(rarityMap(again.infer.nodes), rarityMap(board.nodes), '稀有度按 task + 轮次确定性下发');
  db.close();
});

test('稀有度比例可调：setting 覆盖后银/金分布随之变化', async () => {
  const { db, review } = fresh();
  db.prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('review.rarity.tuning', ?, 1)").run(
    JSON.stringify({ silverPerHand: 0, goldRate: 1, goldPerRoundMax: 2, rainbowPerGame: 0 })
  );
  const { data } = await startInference(review, db);
  const given = data.infer.nodes.filter((node) => node.state !== 'derived');
  assert.equal(given.filter((node) => node.rarity === 'silver').length, 0, '银卡名额可关掉');
  assert.ok(given.filter((node) => node.rarity === 'gold').length >= 1, '金卡概率拉满后至少 1 张');
  assert.ok(given.filter((node) => node.rarity === 'gold').length <= 2, '金卡仍受单轮上限约束');
  db.close();
});

test('卡面文本硬上限：超长节点截断并带省略号，不撑破卡面', async () => {
  const { db, review } = fresh();
  const { task } = await startInference(review, db);
  const long = '双向广搜'.repeat(60);
  db.prepare('UPDATE review_infer_node SET text = ? WHERE task_id = ? AND node_key = ?').run(long, task.id, 'c0a');
  const again = await review.taskGet({ taskId: task.id });
  const node = again.infer.nodes.find((item) => item.key === 'c0a');
  assert.ok(node.text.length <= 120, `文本要压到 120 字内：${node.text.length}`);
  assert.ok(node.text.endsWith('…'), '截断要留标记');
  db.close();
});

test('补到手并打过的卡重进仍在手牌：attemptedKeys 回传', async () => {
  const { db, review } = fresh();
  const { task } = await startInference(review, db);
  const taskId = task.id;
  const given = db
    .prepare("SELECT node_key, slot FROM review_infer_node WHERE task_id = ? AND round_index = 0 AND origin = 'given' ORDER BY slot")
    .all(taskId);
  const late = given.slice(6, 8).map((row) => String(row.node_key));
  assert.equal(late.length, 2, '需要至少 8 张给定卡才能测补牌');
  review.inferCombine({ taskId, a: late[0], b: late[1] });
  const again = await review.taskGet({ taskId });
  for (const key of late) assert.ok(again.infer.attemptedKeys.includes(key), `${key} 应标记为已打过`);
  db.close();
});
