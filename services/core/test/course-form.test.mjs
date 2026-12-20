/**
 * 五型分类（多学科 form-v3）：
 * - 非代码学科不能因“参数/对象/函数/模块/调用/运行”等泛词被误判为代码型；
 * - 真实代码课程在代码材料支撑下仍判为代码型；
 * - 单证据族不能拿到高置信；
 * - 线索卡属性与课程分型保持一致，非代码课程不下发“码”标签。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../src/db.mjs';
import { createStore } from '../src/store.mjs';
import { createReview } from '../src/review.mjs';
import { COURSE_FORM_VERSION, classifyCourseForm, titleOnlyForm } from '../src/course-form.mjs';

function classifyKp({ courseTitle = '', title, summary = '', points = [], codeText = '' }) {
  return classifyCourseForm({
    title,
    courseTitle,
    transcriptText: `${summary} ${points.join(' ')}`.trim(),
    kps: [{ points, codeText }],
    hashSeed: `kp:${title}`
  });
}

test('多学科知识点：非代码学科不会误判为代码型', () => {
  const cases = [
    ['化学实验', ['酸碱中和滴定'], '实验参数：滴定管读数、指示剂变色范围；控制滴定速度；记录数据。', ['准备仪器', '滴定操作', '记录数据'], ['practice', 'concept'], 'science'],
    ['物理实验', ['测量电源电动势和内阻'], '实验参数包括电流、电压；调节滑动变阻器；记录多组数据；根据图像求电动势和内阻。', ['连接电路', '调节滑动变阻器', '记录数据'], ['practice', 'concept', 'derivation'], 'science'],
    ['数学函数', ['函数的单调性与最值'], '利用导数判断函数单调性；求极值与最值；注意定义域。', ['求导数', '判断单调性', '求最值'], ['derivation', 'concept'], 'math'],
    ['平面设计', ['版式设计：网格系统与视觉层级'], '通过模块化网格组织信息；调整字号对比；突出视觉重点。', ['建立网格', '确定层级', '调整留白'], ['concept', 'practice'], 'art_design'],
    ['教育学', ['课程评价的主要模式'], '目标评价模式强调预设目标；评价对象包括学生、教师和课程方案；CIPP 模式涵盖背景、输入、过程与成果评价。', [], ['concept', 'memory'], 'social'],
    ['会计学', ['财务报表分析：偿债能力指标'], '流动比率与资产负债率反映偿债能力；分析对象包括流动资产和负债；结合行业均值判断。', [], ['concept', 'memory'], 'social'],
    ['古诗鉴赏', ['古诗鉴赏：意象与意境'], '意象是融入情感的物象；意境由多个意象构成；通过联想体会。', ['意象', '意境', '情感'], ['memory', 'concept'], 'humanities'],
    ['中国历史', ['戊戌变法的主要经过与历史意义'], '康有为、梁启超推动变法；百日维新颁布一系列诏令；变法失败后留下重要的历史教训。', ['公车上书', '百日维新', '历史意义'], ['memory', 'concept'], 'humanities'],
    ['英语语法', ['英语语法：定语从句'], '关系代词在定语从句中作主语或宾语；介词提前时只能用 which 或 whom。', ['关系代词', '先行词', '介词提前'], ['memory', 'concept', 'practice'], 'language'],
    ['护理操作', ['静脉输液操作流程'], '核对患者信息；排气；选择血管；调节滴速；观察输液反应。', ['核对信息', '选择血管', '调节滴速'], ['practice'], 'medicine'],
    ['机械制图', ['机械制图：公差与配合'], '尺寸公差带由基本偏差和标准公差确定；配合分为间隙配合、过渡配合和过盈配合。', ['确定公差带', '判断配合类型', '计算极限尺寸'], ['practice', 'derivation', 'concept'], 'engineering'],
    ['经济学', ['市场机制：价格信号如何调节资源配置'], '价格是市场信号；供需变化影响价格；政府干预。', ['价格信号', '供需变化', '政府干预'], ['concept', 'memory'], 'social'],
    ['法学', ['民法：民事权利能力与民事行为能力'], '自然人从出生时起到死亡时止具有民事权利能力；民事行为能力分为完全、限制和无民事行为能力。', ['权利能力', '行为能力', '法律后果'], ['memory', 'concept'], 'law'],
    ['新闻传播', ['算法推荐与信息茧房'], '平台通过算法推荐信息；用户长期接触同质内容后形成信息茧房；传播学关注媒介效果与公共舆论。', ['算法推荐', '信息茧房', '媒介效果'], ['concept', 'practice', 'memory'], 'social'],
    ['地理', ['大气环流与季风形成'], '海陆热力性质差异导致气压带风带季节移动；季风环流影响降水分布；结合洋流分析气候。', ['海陆热力差异', '气压带风带', '季风环流'], ['concept', 'derivation', 'practice'], 'science'],
    ['音乐', ['乐理：音程与和弦的构成'], '音程是两个音之间的音高距离；三和弦由根音、三音、五音构成；和弦转位改变低音。', ['识别音程', '构成三和弦', '判断转位'], ['memory', 'concept', 'practice'], 'art_design'],
    ['生物隐喻用词', ['遗传信息的编码与表达'], '基因通过转录和翻译表达遗传信息；密码子决定氨基酸；中心法则描述信息流动。', ['转录', '翻译', '密码子'], ['memory', 'concept', 'practice'], 'science'],
    ['数学算法初步', ['算法初步：程序框图与循环结构'], '用顺序结构、条件结构和循环结构描述算法；通过逐步执行求值；注意循环终止条件。', ['画出程序框图', '分析循环次数', '验证结果'], ['concept', 'derivation', 'practice'], 'math'],
    ['通用泛词', ['研究对象与实验参数'], '研究对象包括学生与教师；实验参数包括电压、电流和电阻；模块化分组。', ['确定对象', '记录参数', '分析结果'], ['concept', 'practice', 'memory', 'derivation']],
    ['模块泛词', ['模块化分组'], '将研究对象分为若干模块；记录参数；分析结果。', ['确定对象', '记录参数', '分析结果'], ['concept', 'practice', 'memory', 'derivation']],
    ['接口泛词', ['接口与实现'], '理解接口规范与实现要求；分析对象关系。', ['理解规范', '分析关系'], ['concept', 'memory', 'practice']]
  ];
  for (const [subject, [title], summary, points, allowed, expectedSubject] of cases) {
    const form = classifyKp({ courseTitle: title, title, summary, points });
    assert.notEqual(form.primary, 'code', `${subject}不应判为代码型：${JSON.stringify(form.scores)}`);
    assert.equal(form.codeEvidence.allowed, false, `${subject}无代码材料时不应允许代码语境`);
    assert.ok(allowed.includes(form.primary), `${subject}应落在 ${allowed.join('/')} 内，实际 ${form.primary}`);
    if (expectedSubject) {
      assert.equal(form.subject?.id, expectedSubject, `${subject}学科应识别为 ${expectedSubject}，实际 ${form.subject?.id}`);
    }
    assert.equal(form.version, COURSE_FORM_VERSION);
  }
});

test('真实代码课程：有代码材料或明确编程语境时仍判为代码型', () => {
  const cases = [
    ['Python 编程：循环与函数', 'for i in range(10):\n    print(i)', '用循环遍历列表，函数返回结果。'],
    ['Java 面向对象：类与对象', 'public class Person { private String name; }', '类定义属性与方法，通过对象调用方法。'],
    ['SQL 查询：多表连接', 'SELECT u.name FROM users u JOIN orders o ON u.id = o.user_id', '使用 JOIN 连接两张表，按条件筛选。']
  ];
  for (const [title, codeText, summary] of cases) {
    const form = classifyKp({ courseTitle: title, title, summary, points: [], codeText });
    assert.equal(form.primary, 'code', `${title} 应为代码型：${JSON.stringify(form.scores)}`);
    assert.equal(form.codeEvidence.allowed, true);
    assert.ok(form.codeEvidence.sources.includes('kp_code') || form.codeEvidence.sources.includes('syntax'));
  }
});

test('短文本泛词不再把代码密度顶满，单证据族不会高置信', () => {
  const onlyWord = classifyKp({ title: '课堂记录', summary: '讨论研究对象。', points: [] });
  assert.notEqual(onlyWord.primary, 'code');
  assert.equal(onlyWord.codeEvidence.actual, false);
  const blank = classifyCourseForm({ title: '第 3 讲', hashSeed: 'blank-v3' });
  assert.equal(blank.primary, 'concept');
  assert.equal(blank.lowConfidence, true);
  assert.ok(blank.confidence < 0.55);
  assert.equal(blank.version, COURSE_FORM_VERSION);
});

test('标题冷启动：多学科标题各归其型，未命中仍回落概念型', () => {
  assert.equal(titleOnlyForm('函数的单调性与最值'), 'derivation');
  assert.equal(titleOnlyForm('Python 编程：循环与函数'), 'code');
  assert.equal(titleOnlyForm('静脉输液操作流程'), 'practice');
  assert.equal(titleOnlyForm('英语语法：定语从句'), 'memory');
  assert.equal(titleOnlyForm('第 3 讲'), 'concept');
});

function seedCourse(db, id, title, kps, notesAt) {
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
  kps.forEach((item, index) => {
    insert.run(
      id,
      index + 1,
      item.title,
      item.summary,
      JSON.stringify(item.points || []),
      (index + 1) * 1000,
      (index + 1) * 1000 + 900,
      `hash-${id}-${index + 1}`,
      ts,
      ts
    );
  });
}

test('线索卡集成：非代码课程的知识点卡片不下发“码”，课程分型与卡片一致', async () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const review = createReview({ store, pack: null, llm: null });
  const cutoff = Math.floor(new Date('2026-12-05T00:00:00').getTime() / 1000);
  db.prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('review.enroll_after', ?, ?)").run(
    String(cutoff),
    cutoff
  );
  seedCourse(
    db,
    88,
    '酸碱中和滴定',
    [
      {
        title: '酸碱中和滴定',
        summary: '实验参数：滴定管读数、指示剂变色范围；控制滴定速度；记录数据。',
        points: ['准备仪器', '滴定操作', '记录数据']
      },
      { title: '误差分析', summary: '滴定管未润洗会使结果偏高；读数时视线与凹液面最低处相平。', points: ['分析误差来源', '判断偏高偏低'] },
      { title: '指示剂选择', summary: '强酸强碱滴定选择酚酞或甲基橙；指示剂变色范围要落在突跃范围内。', points: ['选择指示剂', '判断突跃范围'] },
      { title: '计算浓度', summary: '根据 c(酸)V(酸)=c(碱)V(碱) 计算未知液浓度。', points: ['记录体积', '代入公式', '计算浓度'] },
      { title: '操作规范', summary: '滴定前检查活塞是否漏液；滴定过程中左手控制活塞，右手摇动锥形瓶。', points: ['检查装置', '规范操作', '观察终点'] }
    ],
    cutoff
  );
  review.bootstrap({ today: '2026-12-05' });
  review.bootstrap({ today: '2026-12-06' });
  const started = review.startRound({ courseId: 88, today: '2026-12-06' });
  assert.equal(started.ok, true, started.message);
  const task = started.round.tasks.find((item) => item.kind === 'inference');
  assert.ok(task, '应生成线索推理任务');
  const data = await review.taskGet({ taskId: task.id });
  const forms = data.infer.nodes.map((node) => node.form);
  assert.ok(forms.length > 0);
  assert.equal(forms.includes('code'), false, `化学课程卡片不应出现 code：${JSON.stringify(forms)}`);
  const course = db.prepare('SELECT form_type, form_signals_json FROM course WHERE id = 88').get();
  assert.notEqual(course.form_type, 'code');
  const signals = JSON.parse(course.form_signals_json);
  assert.equal(signals.version, COURSE_FORM_VERSION);
  assert.equal(signals.subject.id, 'science');
  db.close();
});

test('分类缓存版本失效：旧 form-v2 自动缓存会按新规则重算', () => {
  const { db } = openDatabase({ file: ':memory:' });
  const store = createStore({ db });
  const review = createReview({ store, pack: null, llm: null });
  const cutoff = Math.floor(new Date('2026-12-05T00:00:00').getTime() / 1000);
  db.prepare("INSERT OR REPLACE INTO setting (key, value, updated_at) VALUES ('review.enroll_after', ?, ?)").run(
    String(cutoff),
    cutoff
  );
  seedCourse(
    db,
    89,
    '酸碱中和滴定',
    [{ title: '酸碱中和滴定', summary: '实验参数：滴定管读数；记录数据。', points: ['准备仪器', '滴定操作', '记录数据'] }],
    cutoff
  );
  const stale = {
    primary: 'code',
    secondary: 'memory',
    autoPrimary: 'code',
    lowConfidence: false,
    confidence: 0.6,
    scores: { memory: 0, concept: 0, derivation: 0, practice: 0, code: 0.3 },
    signals: [],
    version: 'form-v2',
    inputHash: null
  };
  db.prepare(
    "UPDATE course SET form_type = 'code', form_confidence = 0.6, form_signals_json = ?, form_source = 'auto' WHERE id = 89"
  ).run(JSON.stringify(stale));
  review.bootstrap({ today: '2026-12-05' });
  review.bootstrap({ today: '2026-12-06' });
  const started = review.startRound({ courseId: 89, today: '2026-12-06' });
  assert.equal(started.ok, true, started.message);
  const row = db.prepare('SELECT form_type, form_signals_json FROM course WHERE id = 89').get();
  const signals = JSON.parse(row.form_signals_json);
  assert.equal(signals.version, COURSE_FORM_VERSION);
  assert.notEqual(row.form_type, 'code');
  db.close();
});