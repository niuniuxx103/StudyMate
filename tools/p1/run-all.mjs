/**
 * P1 自测总入口：node tools/p1/run-all.mjs
 * 顺序执行场景判定、截图管线、数据库、WS 端到端四组测试，任一失败则退出码非 0。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

const suites = [
  { name: '场景判定与授权', script: 'test-scene.mjs' },
  { name: '课件截帧与满屏判定', script: 'test-slides.mjs' },
  { name: 'SQLite 与续传状态机', script: 'test-db.mjs' },
  { name: 'WS 端到端', script: 'test-e2e.mjs' }
];

const summary = [];
for (const suite of suites) {
  const file = path.join(__dirname, suite.script);
  if (!fs.existsSync(file)) {
    summary.push({ ...suite, ok: false, code: -1, error: '脚本不存在' });
    continue;
  }
  console.log(`\n===== ${suite.name} (${suite.script}) =====`);
  const started = Date.now();
  const res = spawnSync(process.execPath, [file], {
    cwd: ROOT,
    stdio: 'inherit',
    windowsHide: true
  });
  summary.push({ ...suite, ok: res.status === 0, code: res.status, durationMs: Date.now() - started });
}

console.log('\n===== P1 自测汇总 =====');
for (const item of summary) {
  const mark = item.ok ? '通过' : '失败';
  console.log(`${mark}  ${item.name}  (${item.durationMs ?? 0}ms${item.error ? `, ${item.error}` : ''})`);
}
const failed = summary.filter((s) => !s.ok);
if (failed.length) {
  console.error(`\n${failed.length} 组失败`);
  process.exitCode = 1;
} else {
  console.log('\n全部通过');
}
