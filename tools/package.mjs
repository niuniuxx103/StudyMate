/**
 * P5 打包：桌面端（Electron）+ 本地服务（core，自带 Node 运行时）+ 浏览器扩展。
 *
 * 为什么要自带 Node：
 *   core 用 node:sqlite，Electron 32 内置 Node 20 不支持；安装包内放 node.exe
 *   并在启动时优先用它，避免要求用户自己装 Node >= 22.5。
 *
 * 产物：
 *   release/out/StudyMate-<版本>-setup.exe    NSIS 安装包（--dir 时跳过）
 *   release/out/win-unpacked/                免安装目录（可直接运行）
 *   release/StudyMate-extension-<版本>.zip    Edge 加载用的扩展包
 *
 * 用法：
 *   node tools/package.mjs           # 安装包 + 免安装目录 + 扩展 zip
 *   node tools/package.mjs --dir     # 只出免安装目录（最快，用于启动实测）
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const RELEASE = path.join(ROOT, 'release');
const STAGE = path.join(RELEASE, 'stage');
const APP = path.join(STAGE, 'app');
const OUT = path.join(RELEASE, 'out');
const DIR_ONLY = process.argv.includes('--dir');
const NO_ASR = process.argv.includes('--no-asr');

/** 打包步骤留痕：崩溃时 stdout 可能丢掉，这里直接落盘 */
const STEP_LOG = path.join(ROOT, 'work', 'tmp', 'pkg-steps.log');
function step(name) {
  try {
    fs.appendFileSync(STEP_LOG, `${new Date().toISOString()} ${name}\n`);
  } catch {
    /* 只用于排障，失败不影响打包 */
  }
}

function run(cmd, args, cwd = ROOT, extraEnv = {}) {
  console.log(`\n[package] ${cmd} ${args.join(' ')}`);
  const res = spawnSync(cmd, args, {
    cwd,
    stdio: 'inherit',
    shell: process.platform === 'win32',
    env: { ...process.env, ...extraEnv }
  });
  if (res.status !== 0) throw new Error(`${cmd} ${args.join(' ')} 失败（exit ${res.status}）`);
}

function capture(cmd, args) {
  const res = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  if (res.status !== 0) throw new Error(`${cmd} ${args.join(' ')} 失败：${res.stderr || res.stdout}`);
  return String(res.stdout || '').trim();
}

/**
 * 递归拷贝目录。
 *
 * 不用 fs.cpSync：本机 Node 22.23.2 对 node_modules/sharp 这类树会直接
 * 触发 fail-fast（0xC0000409），进程无输出退出。逐项 copyFileSync 稳定。
 */
function copyDir(from, to) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) copyDir(src, dst);
    else if (entry.isFile()) fs.copyFileSync(src, dst);
  }
}

/** 文件或目录的字节数；路径不存在算 0 */
function sizeOf(target) {
  let stat;
  try {
    stat = fs.statSync(target);
  } catch {
    return 0;
  }
  if (stat.isFile()) return stat.size;
  let total = 0;
  for (const entry of fs.readdirSync(target)) total += sizeOf(path.join(target, entry));
  return total;
}

const mb = (bytes) => (bytes / 1024 / 1024).toFixed(1);

/**
 * 打包前清理旧产物。
 *
 * electron-builder 只覆盖同名文件、不会清空 out/win-unpacked：上一轮带 ASR 的
 * resources/asr 会原样留着，于是 --no-asr 打出来的安装包依然是 276 MB。
 * 这里无条件删掉 win-unpacked；--no-asr 时再删掉 stage/asr 与旧安装包，
 * 避免 out/ 里残留一个带 ASR 的 setup.exe 被当成本轮产物。
 */
function cleanOutputs(root = ROOT, noAsr = NO_ASR) {
  const release = path.join(root, 'release');
  const unpacked = path.join(release, 'out', 'win-unpacked');
  // Windows 上残留进程可能占住文件，多试几次
  fs.rmSync(unpacked, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
  console.log(`[package] 清理旧产物 → ${path.relative(root, unpacked)}`);

  if (!noAsr) return;
  fs.rmSync(path.join(release, 'stage', 'asr'), { recursive: true, force: true });
  const out = path.join(release, 'out');
  if (!fs.existsSync(out)) return;
  for (const name of fs.readdirSync(out)) {
    if (!/^StudyMate-.*-setup\.exe(\.blockmap)?$/i.test(name)) continue;
    fs.rmSync(path.join(out, name), { force: true });
    console.log(`[package] 清理旧安装包 → ${name}`);
  }
}

/**
 * --no-asr 断言：产物里只要还有 resources/asr 就以非零码退出。
 * 宁可打包失败，也不要再静默产出一个带 249MB 模型的安装包。
 */
function assertNoAsr(root = ROOT) {
  const asr = path.join(root, 'release', 'out', 'win-unpacked', 'resources', 'asr');
  if (!fs.existsSync(asr)) {
    console.log('[package] 断言通过：win-unpacked 不含 resources/asr');
    return;
  }
  throw new Error(
    `--no-asr 断言失败：${path.relative(root, asr)} 仍然存在（${mb(sizeOf(asr))} MB）。` +
      '说明打包前的清理没生效（旧 win-unpacked 或 release/stage/asr 残留），产物会带上 ASR 模型。'
  );
}

/** 体积核对：ASR 是否带包，用数字说话 */
function reportSizes(root = ROOT) {
  const out = path.join(root, 'release', 'out');
  const asr = path.join(out, 'win-unpacked', 'resources', 'asr');
  console.log('\n[package] 体积核对：');
  console.log(`  win-unpacked 合计 ${mb(sizeOf(path.join(out, 'win-unpacked')))} MB`);
  console.log(`  resources/asr ${fs.existsSync(asr) ? `${mb(sizeOf(asr))} MB` : '不存在'}`);
  if (!fs.existsSync(out)) return;
  for (const name of fs.readdirSync(out)) {
    if (/^StudyMate-.*-setup\.exe$/i.test(name)) {
      console.log(`  ${name} ${mb(fs.statSync(path.join(out, name)).size)} MB`);
    }
  }
}

function pickNodeRuntime() {
  const exe = process.env.CC_NODE_EXE || process.execPath;
  if (!fs.existsSync(exe)) throw new Error(`找不到 Node 运行时：${exe}`);
  const version = capture(exe, ['-p', 'process.versions.node']);
  const [major, minor] = version.split('.').map(Number);
  if (major < 22 || (major === 22 && minor < 5)) {
    throw new Error(`Node ${version} 太旧，node:sqlite 需要 >= 22.5；用 CC_NODE_EXE 指定新版本`);
  }
  return { exe, version };
}

function stageNode(runtime) {
  const dir = path.join(STAGE, 'node');
  fs.mkdirSync(dir, { recursive: true });
  const target = path.join(dir, process.platform === 'win32' ? 'node.exe' : 'node');
  fs.copyFileSync(runtime.exe, target);
  if (process.platform !== 'win32') fs.chmodSync(target, 0o755);
  // 骨架校验：自带运行时必须能加载 node:sqlite，否则安装后必然启动失败
  capture(target, ['-e', "require('node:sqlite');console.log('sqlite-ok')"]);
  console.log(`[package] 自带 Node ${runtime.version} → ${path.relative(ROOT, target)}`);
  return target;
}

async function stageCore() {
  const outfile = path.join(STAGE, 'core', 'index.cjs');
  fs.mkdirSync(path.dirname(outfile), { recursive: true });
  step('core: esbuild start');
  const { build } = await import('esbuild');
  await build({
    entryPoints: [path.join(ROOT, 'services', 'core', 'src', 'index.mjs')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    outfile,
    // ws 的可选 native 加速模块，运行时缺失会自动降级
    // sharp 是 core 专用的原生图像库，不参与 Electron 原生模块重编；随 core 一起拷贝
    external: ['bufferutil', 'utf-8-validate', 'sharp'],
    legalComments: 'none',
    logLevel: 'warning'
  });
  step('core: esbuild done');
  const size = fs.statSync(outfile).size;
  // sharp 及其原生依赖保持 external，按 Node 的解析顺序放到 core/node_modules：
  // 这样运行时用 resources/node/node.exe 加载，不会碰 Electron 的 ABI。
  const depsDir = path.join(STAGE, 'core', 'node_modules');
  fs.mkdirSync(depsDir, { recursive: true });
  const sharpSrc = path.join(ROOT, 'node_modules', 'sharp');
  if (!fs.existsSync(sharpSrc)) throw new Error('缺少 sharp 依赖：先在仓库根目录执行 npm install');
  for (const name of ['sharp', '@img', 'detect-libc', 'semver']) {
    const from = path.join(ROOT, 'node_modules', name);
    step(`core: copy ${name}`);
    if (fs.existsSync(from)) copyDir(from, path.join(depsDir, name));
  }
  step('core: copies done');
  console.log(`[package] core 预打包 → ${path.relative(ROOT, outfile)} (${(size / 1024 / 1024).toFixed(1)} MB)`);
}

/** 递归找文件（大小写不敏感），与 core 里 resolveAsrModel 的查找深度保持一致 */
function findFile(dir, name, depth = 6) {
  if (depth < 0) return null;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && entry.name.toLowerCase() === name.toLowerCase()) return full;
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const hit = findFile(path.join(dir, entry.name), name, depth - 1);
    if (hit) return hit;
  }
  return null;
}

/**
 * ASR 随包分发：只带运行必需的四个文件。
 *
 * 源目录优先级：CC_ASR_SRC → %APPDATA%/StudyMate/asr（首次运行时下载的位置）。
 * 输出布局必须和 core 的 resolveAsrModel 对得上：
 *   asr/bin/sherpa-onnx-offline.exe + onnxruntime.dll
 *   asr/model/model.int8.onnx + tokens.txt
 */
function stageAsr() {
  if (NO_ASR) {
    // stage 目录同样不清空，残留的 stage/asr 会被 extraResources 再打进去
    fs.rmSync(path.join(STAGE, 'asr'), { recursive: true, force: true });
    console.log('[package] 跳过 ASR（--no-asr）');
    return null;
  }
  const appData = process.env.APPDATA || '';
  const candidates = [
    process.env.CC_ASR_SRC,
    appData && path.join(appData, 'StudyMate', 'asr'),
    appData && path.join(appData, 'xuewa', 'asr')
  ].filter(Boolean);
  const src = candidates.find((p) => fs.existsSync(p));
  if (!src) {
    throw new Error('找不到 ASR 模型源：用 CC_ASR_SRC 指定已下载的 asr 目录（或先在本机开启一次语音）');
  }
  const exe = findFile(src, 'sherpa-onnx-offline.exe');
  const ort = findFile(src, 'onnxruntime.dll');
  const model = findFile(src, 'model.int8.onnx');
  const tokens = findFile(src, 'tokens.txt');
  const missing = [
    ['sherpa-onnx-offline.exe', exe],
    ['onnxruntime.dll', ort],
    ['model.int8.onnx', model],
    ['tokens.txt', tokens]
  ].filter(([, hit]) => !hit);
  if (missing.length) {
    throw new Error(`ASR 源不完整（${src}）：缺少 ${missing.map(([name]) => name).join('、')}`);
  }

  const out = path.join(STAGE, 'asr');
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(out, 'model'), { recursive: true });
  fs.copyFileSync(exe, path.join(out, 'bin', 'sherpa-onnx-offline.exe'));
  fs.copyFileSync(ort, path.join(out, 'bin', 'onnxruntime.dll'));
  // sherpa 是 /MD 构建，目标机缺 VC++ 运行库会直接起不来；系统里有就一并带上
  const sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
  for (const dll of ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll', 'concrt140.dll']) {
    const from = path.join(sys32, dll);
    if (fs.existsSync(from)) fs.copyFileSync(from, path.join(out, 'bin', dll));
  }
  fs.copyFileSync(model, path.join(out, 'model', 'model.int8.onnx'));
  fs.copyFileSync(tokens, path.join(out, 'model', 'tokens.txt'));
  fs.writeFileSync(
    path.join(out, 'NOTICE.txt'),
    [
      '本目录包含离线语音识别运行时与模型，随安装包分发，仅用于本机转写。',
      '',
      '- sherpa-onnx (k2-fsa/sherpa-onnx), Apache-2.0',
      '- SenseVoice 模型 (FunAudioLLM/SenseVoice), 权重许可以其发布页为准',
      '- ONNX Runtime (Microsoft), MIT',
      '- MSVC 运行库 (Microsoft), 可再发行组件条款',
      '',
      '所有音频均在本机处理，不上传云端。'
    ].join('\n'),
    'utf8'
  );
  const size = sizeOf(out);
  console.log(`[package] ASR 已内置 → ${path.relative(ROOT, out)} (${mb(size)} MB)`);
  return out;
}

function stageApp() {
  const desktop = path.join(ROOT, 'apps', 'desktop');
  run('npx', ['electron-vite', 'build'], desktop);

  fs.rmSync(APP, { recursive: true, force: true });
  copyDir(path.join(desktop, 'out'), path.join(APP, 'out'));
  copyDir(path.join(desktop, 'resources'), path.join(APP, 'resources'));

  const pkg = JSON.parse(fs.readFileSync(path.join(desktop, 'package.json'), 'utf8'));
  // 逃生舱：桌面端依赖已由 electron-vite 全部打进 out/，这里放一个空壳依赖，
  // 让 electron-builder 走 node_modules 遍历兜底。原因：本机 HKLM cmd AutoRun 会输出
  // "Active code page: 65001"，污染 npm ls 的 JSON，electron-builder 解析失败后才会尝试遍历；
  // 没有依赖时遍历结果为空，最终仍抛错。空壳依赖不参与运行，仅满足收集器。
  const stubDir = path.join(APP, 'node_modules', 'cc-staged-shell');
  fs.mkdirSync(stubDir, { recursive: true });
  fs.writeFileSync(
    path.join(stubDir, 'package.json'),
    JSON.stringify({ name: 'cc-staged-shell', version: '0.0.0', main: 'index.js' }, null, 2)
  );
  fs.writeFileSync(path.join(stubDir, 'index.js'), 'module.exports = {};\n');

  fs.writeFileSync(
    path.join(APP, 'package.json'),
    JSON.stringify(
      {
        name: 'course-companion',
        productName: 'StudyMate',
        version: pkg.version,
        description: '墨墨 —— 网课智能伴学桌面端',
        author: 'xuewa',
        main: 'out/main/index.js',
        dependencies: { 'cc-staged-shell': '0.0.0' }
      },
      null,
      2
    )
  );
  console.log('[package] 桌面端产物已就绪（依赖已全部打进 out/，无需 node_modules）');
}

function zipExtension() {
  const src = path.join(ROOT, 'apps', 'extension');
  const manifest = JSON.parse(fs.readFileSync(path.join(src, 'manifest.json'), 'utf8'));
  const zip = path.join(RELEASE, `StudyMate-extension-${manifest.version}.zip`);
  fs.mkdirSync(RELEASE, { recursive: true });
  if (fs.existsSync(zip)) fs.rmSync(zip);
  // Compress-Archive 需要 manifest.json 位于压缩包根目录
  run('powershell', [
    '-NoProfile',
    '-Command',
    `Compress-Archive -Path "${path.join(src, '*')}" -DestinationPath "${zip}" -Force`
  ]);
  console.log(`[package] 扩展包 → ${path.relative(ROOT, zip)}`);
}

async function main() {
  fs.mkdirSync(STAGE, { recursive: true });
  step('start');
  // 必须在 electron-builder 之前：它只覆盖同名文件，旧 win-unpacked 里的 ASR 会留到新包里
  cleanOutputs();
  step('outputs cleaned');
  const runtime = pickNodeRuntime();
  step(`node runtime ${runtime.version}`);
  await stageCore();
  step('core staged');
  stageNode(runtime);
  step('node staged');
  stageAsr();
  step('asr staged');
  stageApp();
  step('app staged');
  zipExtension();
  step('extension zipped');

  const args = ['electron-builder', '--win', '--x64', '--config', 'tools/electron-builder.yml'];
  if (DIR_ONLY) args.push('--dir');
  run('npx', args, ROOT, {
    // 国内网络下优先走镜像，避免 Electron 二进制下载卡住
    ELECTRON_MIRROR: process.env.ELECTRON_MIRROR || 'https://npmmirror.com/mirrors/electron/',
    ELECTRON_BUILDER_BINARIES_MIRROR:
      process.env.ELECTRON_BUILDER_BINARIES_MIRROR || 'https://npmmirror.com/mirrors/electron-builder-binaries/'
  });
  step('electron-builder done');

  // 兜底断言：--no-asr 却仍带 ASR，直接失败，不再静默产出 276MB 安装包
  if (NO_ASR) assertNoAsr();
  reportSizes();

  const outDir = OUT;
  console.log(`\n[package] 完成，产物目录：${outDir}`);
  for (const name of fs.readdirSync(outDir)) {
    if (name === 'win-unpacked' || name.endsWith('.exe') || name.endsWith('.zip')) {
      console.log(`  - ${name}`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    console.error(`\n[package] 失败：${err.message}`);
    process.exit(1);
  });
}

// 供桩目录自检（清理 + 断言）复用，正常打包不会走到这里
export { cleanOutputs, assertNoAsr, reportSizes, sizeOf };
