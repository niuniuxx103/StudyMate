// 抽取证据层：按镜头需要，把录屏裁成 60fps 的 JPEG 序列（1280 宽）+ 一张 1920 海报帧
// v4 起全片 60fps，证据层同步 60fps；裁切项用于把真实窗口/桌宠从桌面录屏里取出来单独合成
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';

const run = promisify(execFile);
const ROOT = '/workspace/StudyMate-qgohtb52';
const ATT = path.join(ROOT, '.attachments');
const OUT = path.join(ROOT, 'film/assets/ev');

// id, 源文件, in, out, 说明
const CLIPS = [
  ['hook_math',   'file_5rhtb_gund59m1-1e9a6485/file_5rhtb_gund59m1_03_04_6s.mp4', 0.2, 4.2, '手写推导（钩子闪回）'],
  ['hook_list',   'file_2a4l4r62dzq54h-b4ba86d9/file_2a4l4r62dzq54h_01_01_0s.mp4', 0.0, 3.2, '课程列表'],
  ['cap_list',    'file_bfp3eqjqyldgnm-c5a8fd43/file_bfp3eqjqyldgnm_01_02_7s.mp4', 0.4, 4.4, '课程列表滚动'],
  ['cap_progress','file_fyydg9cszpgz12-a106dc2e/file_fyydg9cszpgz12_G5a2-生成中-1080p60.mp4', 0.3, 4.6, '生成中'],
  ['doc_gen',     'file_jlm8.9pa4ldl7.-70a10af8/file_jlm8.9pa4ldl7._G5a-生成资料.mkv', 1.0, 6.2, '生成资料'],
  ['ppt_open',    'file_eczaeg5hhx6284-c895daa2/file_eczaeg5hhx6284_G5b-PPT-1080p60.mp4', 0.0, 4.1, 'WPS 打开 PPTX'],
  ['kp_table',    'file_a7iwt-9.fbnn2h-6ce0d8b7/file_a7iwt-9.fbnn2h_G4b-知识点表-1080p60.mp4', 0.4, 5.6, '知识点表'],
  ['local_files', 'file_a7iwt-9.fbnn2h-6ce0d8b7/file_a7iwt-9.fbnn2h_G4b-知识点表-1080p60.mp4', 9.6, 14.4, '本机课程目录'],
  ['lib_app',     'file_n44ix_f9g8fukt-da18b85e/file_n44ix_f9g8fukt_G4-课程库-应用-1080p60.mp4', 2.0, 8.0, '课程库'],
  ['review_cal',  'file_3539fmdhu6k.59-3e5edbaf/file_3539fmdhu6k.59_G6-记得住.mkv', 2.0, 9.0, '复习打卡'],
  ['loop_cal',    'file_y.0ci7rdf73sa2-e6be2433/file_y.0ci7rdf73sa2_G3-闭环.mkv', 14.0, 19.0, '闭环打卡'],
  ['offline',     'file_5osa_jegpk19ax-ab8a971f/file_5osa_jegpk19ax_G7b-断网.mkv', 1.0, 6.6, '断网仍可用'],
  ['jump_click',  'file_sfr-tq9hamhpwq-beafb39f/file_sfr-tq9hamhpwq_N1-点时间码.mp4', 0.4, 5.6, '点时间码'],
  ['player538',   'file_nxfg9tl.4fgygm-ce7ac335/file_nxfg9tl.4fgygm_N2-播放器停在538.mp4', 0.4, 5.2, '播放器停在 05:38'],
  ['widget',      'file_hart1yhkfz7_.k-9fa298a3/file_hart1yhkfz7_.k_G2-唤起与重开.mkv', 2.0, 7.6, '悬浮窗'],
  ['drag',        'file_ksxt.y.542t-xd-e768f51c/file_ksxt.y.542t-xd_P3-拖进度条.mkv', 4.0, 9.0, '拖进度条'],
  ['sysinfo',     'file_q2t7_dvj4xch7f-995de960/file_q2t7_dvj4xch7f_G7c-系统信息.mkv', 1.0, 6.0, '系统信息'],
  ['limit',       'file_p_pd7r_8mm81cx-3c6c7152/file_p_pd7r_8mm81cx_N3-课程资料未覆盖.mp4', 14.0, 19.0, '资料未覆盖时'],
  ['settings',    'file_um-1j8w7pgcb8k-bc37af19/file_um-1j8w7pgcb8k_G7a-设置诊断.mkv', 2.0, 5.6, '设置与诊断'],
];

// v4 新素材：只取需要的局部，按 1.6–1.8 倍上采样存盘，避免浏览器二次放大发糊
// 桌面录屏的底色不是纯黑（约 9,21,17 → 4,10,8），合成时用 screen 会留下淡方块，
// 所以先按实测底色扣掉黑位（black），再交给页面做屏幕混合。
// id, 源文件, in, out, 说明, 裁切(w:h:x:y), 输出宽, 黑位(r:g:b)
const CROPS = [
  ['win_v4',      'file_zvfo_729y8o8el-60b21a06/file_zvfo_729y8o8el_同砚-悬浮窗演示-录制版-1080p60.mp4',
    44.2, 49.4, '悬浮窗 · 笔记与时间锚点（真实窗口）', '380:470:620:325', 646, null],
  ['pet_v4',      'file_z-9tteuqf4iol6-fadf16db/file_z-9tteuqf4iol6_同砚-桌宠形象展示-1080p60.mp4',
    0.0, 7.0, '桌宠本体 · 抱电脑待机', '380:470:1110:420', 608, '7:16:12'],
  ['pet_skins',   'file_z-9tteuqf4iol6-fadf16db/file_z-9tteuqf4iol6_同砚-桌宠形象展示-1080p60.mp4',
    12.6, 16.4, '桌宠形象墙 · 六款可换', '1800:320:60:460', 1800, '5:11:9'],
  ['pet_sphere',  'file_z-9tteuqf4iol6-fadf16db/file_z-9tteuqf4iol6_同砚-桌宠形象展示-1080p60.mp4',
    20.4, 23.4, '桌宠材质特写 · 玻璃球体', '520:520:1030:390', 520, '7:16:12'],
];

await fs.mkdir(OUT, { recursive: true });
const index = {};

for (const [id, src, tIn, tOut, note] of CLIPS) {
  const dir = path.join(OUT, id);
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(ATT, src);
  // 帧序列
  await run('ffmpeg', ['-v', 'error', '-ss', String(tIn), '-to', String(tOut), '-i', file,
    '-vf', 'fps=60,scale=1280:-2', '-q:v', '4', '-start_number', '1', path.join(dir, '%04d.jpg')]);
  // 海报帧（全分辨率）
  await run('ffmpeg', ['-v', 'error', '-ss', String(tIn + (tOut - tIn) * 0.5), '-i', file,
    '-frames:v', '1', '-q:v', '2', path.join(dir, 'poster.jpg')]);
  const files = (await fs.readdir(dir)).filter(f => /^\d{4}\.jpg$/.test(f)).sort();
  index[id] = { frames: files.length, note };
  console.log(`${id.padEnd(13)} ${String(files.length).padStart(4)} 帧  ${note}`);
}

for (const [id, src, tIn, tOut, note, crop, w, black] of CROPS) {
  const dir = path.join(OUT, id);
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(ATT, src);
  const key = black
    ? (() => { const [r, g, b] = black.split(':');
        return `,lutrgb=r='max(0,val-${r})':g='max(0,val-${g})':b='max(0,val-${b})'`; })()
    : '';
  await run('ffmpeg', ['-v', 'error', '-ss', String(tIn), '-to', String(tOut), '-i', file,
    '-vf', `fps=60,crop=${crop},scale=${w}:-2:flags=lanczos,unsharp=5:5:0.35:5:5:0${key}`,
    '-q:v', '3', '-start_number', '1', path.join(dir, '%04d.jpg')]);
  await run('ffmpeg', ['-v', 'error', '-ss', String(tIn + (tOut - tIn) * 0.5), '-i', file,
    '-vf', `crop=${crop},scale=${w}:-2:flags=lanczos${key}`, '-frames:v', '1', '-q:v', '2', path.join(dir, 'poster.jpg')]);
  const files = (await fs.readdir(dir)).filter(f => /^\d{4}\.jpg$/.test(f)).sort();
  index[id] = { frames: files.length, note };
  console.log(`${id.padEnd(13)} ${String(files.length).padStart(4)} 帧  ${note}`);
}

await fs.writeFile(path.join(OUT, 'index.json'), JSON.stringify(index, null, 1));
console.log('\n完成：', Object.keys(index).length, '段证据');
